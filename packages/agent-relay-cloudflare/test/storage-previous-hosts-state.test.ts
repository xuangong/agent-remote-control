import { expect, test } from 'vitest';
import { buildCompleteRelayState } from '@orchardworks/agent-relay-core/testing';
import { createHostBroker } from '@orchardworks/agent-relay-core';
import { SqliteRelayStore } from '../src/storage.js';
import { SQL_SNAPSHOT_FORMAT } from '../src/storage-codec.js';
import { encodeValidatedHostedSnapshot } from '@orchardworks/agent-relay-core';
import { sqliteStorage } from './sqlite-storage.js';

const auth = { origin: 'https://relay.example', issuer: 'https://gateway.example', secret: 'workers-fixture-secret-01234567890123456789' };

/** What the Worker before uninstalled Hosts stored: Hosts with no `uninstalledAt`. */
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

test('loads the state the Worker stored before uninstalled Hosts, lists its Host as not uninstalled, and commits it again', async () => {
  const storage = storePreviousState();
  const store = new SqliteRelayStore(storage, auth);
  const broker = store.initial.tenants[0]!.broker;
  expect(broker.hosts.map(host => host.id)).toEqual(['mapped-host']);
  expect(broker.hosts[0]).not.toHaveProperty('uninstalledAt');
  await store.commit(store.initial);
  expect(new SqliteRelayStore(storage, auth).initial).toEqual(store.initial);
  const relay = createHostBroker({ origin: auth.origin, initialState: broker });
  try { expect(relay.snapshot().hosts[0]).not.toHaveProperty('uninstalledAt'); } finally { await relay.close(); }
});

test('saves the uninstalled mark of a Host, loads it back after a restart, and a Relay over it keeps the Host uninstalled', async () => {
  const storage = storePreviousState();
  const store = new SqliteRelayStore(storage, auth);
  const marked: any = structuredClone(store.initial);
  marked.tenants[0].broker.hosts[0].uninstalledAt = 1_700_000_000_000;
  await store.commit(marked);
  const restarted = new SqliteRelayStore(storage, auth);
  const broker = restarted.initial.tenants[0]!.broker;
  expect(broker.hosts[0]).toMatchObject({ id: 'mapped-host', uninstalledAt: 1_700_000_000_000 });
  const relay = createHostBroker({ origin: auth.origin, initialState: broker });
  try { expect(relay.snapshot().hosts[0]).toMatchObject({ id: 'mapped-host', uninstalledAt: 1_700_000_000_000 }); } finally { await relay.close(); }
  expect(restarted.initial).toEqual(marked);
});
