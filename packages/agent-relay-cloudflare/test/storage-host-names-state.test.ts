import { expect, test } from 'vitest';
import { buildCompleteRelayState } from '@orchardworks/agent-relay-core/testing';
import { createHostBroker } from '@orchardworks/agent-relay-core';
import { SqliteRelayStore } from '../src/storage.js';
import { SQL_SNAPSHOT_FORMAT } from '../src/storage-codec.js';
import { encodeValidatedHostedSnapshot } from '@orchardworks/agent-relay-core';
import { sqliteStorage } from './sqlite-storage.js';

const auth = { origin: 'https://relay.example', issuer: 'https://gateway.example', secret: 'workers-fixture-secret-01234567890123456789' };

/** What the Worker before Host names stored: Hosts with no `customName`. */
function storePreviousState() {
  const { db, storage } = sqliteStorage();
  new SqliteRelayStore(storage, auth);
  const state: any = structuredClone(buildCompleteRelayState(auth));
  expect(state.tenants[0].broker.hosts[0]).not.toHaveProperty('uninstalledAt');
  const snapshot = encodeValidatedHostedSnapshot(state, SQL_SNAPSHOT_FORMAT);
  for (const { manifest, chunks } of snapshot.records.values()) {
    db.prepare('INSERT INTO relay_snapshot_manifests (kind, identity, format, byte_length, chunk_count, digest) VALUES (?, ?, ?, ?, ?, ?)').run(manifest.kind, manifest.identity, manifest.format, manifest.byte_length, manifest.chunk_count, manifest.digest);
    for (const chunk of chunks) db.prepare('INSERT INTO relay_snapshot_chunks (kind, identity, ordinal, bytes) VALUES (?, ?, ?, ?)').run(chunk.kind, chunk.identity, chunk.ordinal, chunk.bytes);
  }
  db.exec('UPDATE relay_metadata SET version = ' + SQL_SNAPSHOT_FORMAT);
  return storage;
}

test('loads the state the Worker stored before Host names, lists its Host under the name the machine reported, and commits it again', async () => {
  const storage = storePreviousState();
  const store = new SqliteRelayStore(storage, auth);
  const broker = store.initial.tenants[0]!.broker;
  expect(broker.hosts[0]).not.toHaveProperty('customName');
  await store.commit(store.initial);
  expect(new SqliteRelayStore(storage, auth).initial).toEqual(store.initial);
  const relay = createHostBroker({ origin: auth.origin, initialState: broker });
  try {
    expect(relay.visibleHosts()[0]).toMatchObject({ id: 'mapped-host', name: 'Host' });
    expect(relay.visibleHosts()[0]).not.toHaveProperty('nameSet');
  } finally { await relay.close(); }
});

test('saves the name a person gave a Host, loads it back after a restart, and a Relay over it lists the Host under that name', async () => {
  const storage = storePreviousState();
  const store = new SqliteRelayStore(storage, auth);
  const named: any = structuredClone(store.initial);
  named.tenants[0].broker.hosts[0].customName = 'Main Mac';
  await store.commit(named);
  const restarted = new SqliteRelayStore(storage, auth);
  const broker = restarted.initial.tenants[0]!.broker;
  expect(broker.hosts[0]).toMatchObject({ id: 'mapped-host', name: 'Host', customName: 'Main Mac' });
  const relay = createHostBroker({ origin: auth.origin, initialState: broker });
  try { expect(relay.visibleHosts()[0]).toMatchObject({ id: 'mapped-host', name: 'Main Mac', machineName: 'Host', nameSet: true }); } finally { await relay.close(); }
  expect(restarted.initial).toEqual(named);
});
