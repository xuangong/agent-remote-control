import { expect, test } from 'vitest';
import { buildCompleteRelayState } from '@orchardworks/agent-relay-core/testing';
import { isTeam } from '@orchardworks/agent-remote-protocol';
import { SqliteRelayStore } from '../src/storage.js';
import { createHostedRelay, encodeValidatedHostedSnapshot } from '@orchardworks/agent-relay-core';
import { SQL_SNAPSHOT_FORMAT } from '../src/storage-codec.js';
import { sqliteStorage } from './sqlite-storage.js';

const auth = { origin: 'https://relay.example', issuer: 'https://gateway.example', secret: 'workers-fixture-secret-01234567890123456789' };
const chief = 'b_' + '1'.repeat(32), recruit = 'b_' + '2'.repeat(32);

/**
 * What the Worker before the recruited-bot seat rule stored: a chief's inbox (requester seat), the inbox of a bot the chief
 * recruited with `create_bot` (its seat is the leader that created its main session) and a sub-session of the chief.
 */
function previousState() {
  const state: any = structuredClone(buildCompleteRelayState(auth));
  const broker = state.tenants[0].broker;
  const member = (id: string, role: string, native: string) => ({ id, hostId: 'mapped-host', providerId: 'fixture', nativeSessionId: native, role, name: id, responsibility: '', creation: 'ready', activity: 'idle', summary: '', updatedAt: 1 });
  const source = { hostId: 'mapped-host', providerId: 'fixture', nativeSessionId: 'chief-session', title: 'Chief' };
  broker.teams = [
    { id: 'chief-inbox', operationId: 'chief-inbox', revision: 1, title: 'Chief inbox', status: 'active', createdAt: 1, updatedAt: 1, source, messages: [],
      members: [member('chief-seat', 'requester', 'chief-session')], inbox: { botId: chief, board: { next: 1, items: [] } } },
    { id: 'recruit-inbox', operationId: 'recruit-inbox', revision: 1, title: "Recruit's inbox", status: 'active', createdAt: 1, updatedAt: 1, source, messages: [],
      members: [member('recruit-seat', 'leader', 'recruit-session')], inbox: { botId: recruit, board: { next: 1, items: [] } } },
    { id: 'sub', operationId: 'sub', revision: 1, title: 'sub', status: 'active', createdAt: 1, updatedAt: 1, source, messages: [],
      members: [member('sub-w', 'leader', 'sub-session'), member('sub-o', 'requester', 'chief-session')],
      task: { title: 'sub', brief: 'Do it.', state: 'working', createdAt: 1, updatedAt: 1 } },
  ];
  state.bots = [{ subject: 'owner', botId: chief, chief: { kind: 'person' }, createdAt: 1, updatedAt: 1 },
    { subject: 'owner', botId: recruit, name: 'Recruit', chief: { kind: 'bot', botId: chief }, createdAt: 1, updatedAt: 1 }];
  return state;
}

function storePreviousState() {
  const { db, storage } = sqliteStorage();
  new SqliteRelayStore(storage, auth);
  const snapshot = encodeValidatedHostedSnapshot(previousState(), SQL_SNAPSHOT_FORMAT);
  for (const { manifest, chunks } of snapshot.records.values()) {
    db.prepare('INSERT INTO relay_snapshot_manifests (kind, identity, format, byte_length, chunk_count, digest) VALUES (?, ?, ?, ?, ?, ?)').run(manifest.kind, manifest.identity, manifest.format, manifest.byte_length, manifest.chunk_count, manifest.digest);
    for (const chunk of chunks) db.prepare('INSERT INTO relay_snapshot_chunks (kind, identity, ordinal, bytes) VALUES (?, ?, ?, ?)').run(chunk.kind, chunk.identity, chunk.ordinal, chunk.bytes);
  }
  db.exec('UPDATE relay_metadata SET version = ' + SQL_SNAPSHOT_FORMAT);
  return { db, storage };
}

test('loads the state the Worker before the recruited-bot seat rule stored: both inboxes and the sub-session are kept, and it commits and serves again', async () => {
  const { storage } = storePreviousState();
  const store = new SqliteRelayStore(storage, auth);
  const teams = store.initial.tenants[0]!.broker.teams ?? [];
  expect(teams.map(team => team.id).sort()).toEqual(['chief-inbox', 'recruit-inbox', 'sub']);
  expect(teams.find(team => team.id === 'recruit-inbox')!.members[0]).toMatchObject({ role: 'leader', nativeSessionId: 'recruit-session' });
  expect(store.initial.bots!.map(bot => bot.botId).sort()).toEqual([chief, recruit]);

  await store.commit(store.initial);
  const restarted = new SqliteRelayStore(storage, auth);
  expect(restarted.initial).toEqual(store.initial);

  const relay = createHostedRelay({ ...auth, storage: restarted, successionEnrollment: true, scheduler: { schedule: async () => {}, cancel: async () => {} } });
  try { expect((await relay.fetch(new Request(auth.origin + '/auth/login')))?.status).toBe(303); } finally { await relay.close(); }
  const served = new SqliteRelayStore(storage, auth);
  expect((served.initial.tenants[0]!.broker.teams ?? []).every(team => isTeam(team))).toBe(true);
  expect((served.initial.tenants[0]!.broker.teams ?? []).map(team => team.id).sort()).toEqual(['chief-inbox', 'recruit-inbox', 'sub']);
});
