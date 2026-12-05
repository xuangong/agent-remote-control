import { expect, test } from 'vitest';
import { buildCompleteRelayState } from '@orchardworks/agent-relay-core/testing';
import { createHostBroker } from '@orchardworks/agent-relay-core';
import { SqliteRelayStore } from '../src/storage.js';
import { SQL_SNAPSHOT_FORMAT } from '../src/storage-codec.js';
import { encodeValidatedHostedSnapshot } from '@orchardworks/agent-relay-core';
import { sqliteStorage } from './sqlite-storage.js';

const auth = { origin: 'https://relay.example', issuer: 'https://gateway.example', secret: 'workers-fixture-secret-01234567890123456789' };

/** What the Worker before Host notes stored: Hosts with no `note`. */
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

test('loads the state the Worker stored before Host notes, lists its Host with no note, and commits it again', async () => {
  const storage = storePreviousState();
  const store = new SqliteRelayStore(storage, auth);
  const broker = store.initial.tenants[0]!.broker;
  expect(broker.hosts[0]).not.toHaveProperty('note');
  await store.commit(store.initial);
  expect(new SqliteRelayStore(storage, auth).initial).toEqual(store.initial);
  const relay = createHostBroker({ origin: auth.origin, initialState: broker });
  try { expect(relay.visibleHosts()[0]).not.toHaveProperty('note'); } finally { await relay.close(); }
});

test('saves a Host note with its history, loads it back after a restart, and a Relay over it lists the Host with the note', async () => {
  const storage = storePreviousState();
  const store = new SqliteRelayStore(storage, auth);
  const noted: any = structuredClone(store.initial);
  noted.tenants[0].broker.hosts[0].note = { edits: [
    { version: 1, at: 1000, by: { kind: 'person' }, text: 'Front-end repos under ~/work, use Claude.' },
    { version: 2, at: 2000, by: { kind: 'bot', id: 'b_' + '3'.repeat(32), name: 'Chief' }, why: 'the build failed on node 18', text: 'Front-end repos under ~/work, use Claude. Node is v18.' },
  ] };
  await store.commit(noted);
  const restarted = new SqliteRelayStore(storage, auth);
  const broker = restarted.initial.tenants[0]!.broker;
  expect(broker.hosts[0]!.note!.edits.map(edit => edit.version)).toEqual([1, 2]);
  const relay = createHostBroker({ origin: auth.origin, initialState: broker });
  try { expect(relay.visibleHosts()[0]).toMatchObject({ id: 'mapped-host', note: { version: 2, text: 'Front-end repos under ~/work, use Claude. Node is v18.', by: { kind: 'bot', name: 'Chief' } } }); } finally { await relay.close(); }
  expect(restarted.initial).toEqual(noted);
});
