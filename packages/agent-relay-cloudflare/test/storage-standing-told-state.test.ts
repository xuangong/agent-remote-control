import { expect, test } from 'vitest';
import { buildCompleteRelayState } from '@orchardworks/agent-relay-core/testing';
import { SqliteRelayStore } from '../src/storage.js';
import { createHostedRelay, encodeValidatedHostedSnapshot } from '@orchardworks/agent-relay-core';
import { SQL_SNAPSHOT_FORMAT } from '../src/storage-codec.js';
import { sqliteStorage } from './sqlite-storage.js';

const auth = { origin: 'https://relay.example', issuer: 'https://gateway.example', secret: 'workers-fixture-secret-01234567890123456789' };
const chief = 'b_' + '1'.repeat(32), temporary = 'b_' + '9'.repeat(32);

/**
 * What the Worker before the standing update note stored: an inbox with the hash of its whole standing text and no `told`.
 */
function previousState(extra: Record<string, unknown> = {}) {
  const state: any = structuredClone(buildCompleteRelayState(auth));
  const broker = state.tenants[0].broker;
  const member = (id: string, role: string, native: string) => ({ id, hostId: 'mapped-host', providerId: 'fixture', nativeSessionId: native, role, name: id, responsibility: '', creation: 'ready', activity: 'idle', summary: '', updatedAt: 1 });
  const source = { hostId: 'mapped-host', providerId: 'fixture', nativeSessionId: 'chief-session', title: 'Chief' };
  broker.teams = [
    { id: 'inbox', operationId: 'inbox', revision: 1, title: 'Chief inbox', status: 'active', createdAt: 1, updatedAt: 1, source, messages: [], members: [member('seat', 'requester', 'chief-session')],
      inbox: { botId: chief, instructions: 'a'.repeat(64), ...(extra.inbox as object ?? {}) } },
    { id: 'sub', operationId: 'sub', revision: 1, title: 'sub', status: 'active', createdAt: 1, updatedAt: 1, source, messages: [],
      members: [member('sub-w', 'leader', 'sub-session'), member('sub-o', 'requester', 'chief-session')], task: { title: 'sub', brief: 'Do it.', state: 'working', createdAt: 1, updatedAt: 1 } },
  ];
  state.bots = [{ subject: 'owner', botId: chief, chief: { kind: 'person' }, createdAt: 1, updatedAt: 1 }];
  return state;
}

function storePreviousState(extra: Record<string, unknown> = {}) {
  const { db, storage } = sqliteStorage();
  new SqliteRelayStore(storage, auth);
  const snapshot = encodeValidatedHostedSnapshot(previousState(extra), SQL_SNAPSHOT_FORMAT);
  for (const { manifest, chunks } of snapshot.records.values()) {
    db.prepare('INSERT INTO relay_snapshot_manifests (kind, identity, format, byte_length, chunk_count, digest) VALUES (?, ?, ?, ?, ?, ?)').run(manifest.kind, manifest.identity, manifest.format, manifest.byte_length, manifest.chunk_count, manifest.digest);
    for (const chunk of chunks) db.prepare('INSERT INTO relay_snapshot_chunks (kind, identity, ordinal, bytes) VALUES (?, ?, ?, ?)').run(chunk.kind, chunk.identity, chunk.ordinal, chunk.bytes);
  }
  db.exec('UPDATE relay_metadata SET version = ' + SQL_SNAPSHOT_FORMAT);
  return { db, storage };
}



test('loads an inbox stored before the standing update note (no told), and commits and reloads one with it', async () => {
  const { storage } = storePreviousState();
  const store = new SqliteRelayStore(storage, auth);
  const inbox = (state: any) => state.tenants[0].broker.teams.find((team: any) => team.id === 'inbox').inbox;
  expect(inbox(store.initial).instructions).toBe('a'.repeat(64));
  expect(inbox(store.initial).told).toBeUndefined();
  await store.commit(store.initial);
  const state = structuredClone(store.initial) as any;
  const told = { memory: { f00000001: '0123abcd' }, about: { timezone: '89abcdef' }, skills: { 'release-notes': '00112233' } };
  inbox(state).told = told;
  await store.commit(state);
  expect(inbox(new SqliteRelayStore(storage, auth).initial).told).toEqual(told);
});
