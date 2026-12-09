import { expect, test } from 'vitest';
import { buildCompleteRelayState } from '@orchardworks/agent-relay-core/testing';
import { isTeam } from '@orchardworks/agent-remote-protocol';
import { SqliteRelayStore } from '../src/storage.js';
import { createHostedRelay, encodeValidatedHostedSnapshot } from '@orchardworks/agent-relay-core';
import { SQL_SNAPSHOT_FORMAT } from '../src/storage-codec.js';
import { sqliteStorage } from './sqlite-storage.js';

const auth = { origin: 'https://relay.example', issuer: 'https://gateway.example', secret: 'workers-fixture-secret-01234567890123456789' };
const chief = 'b_' + '3'.repeat(32), staff = 'b_' + '4'.repeat(32);

/** What the Worker before live missions stored: a chief and its staff bot with a mission, no guidance, no mission versions, no steered input. */
function previousState() {
  const state: any = structuredClone(buildCompleteRelayState(auth));
  const broker = state.tenants[0].broker;
  const member = (id: string, role: string, native: string) => ({ id, hostId: 'mapped-host', providerId: 'fixture', nativeSessionId: native, role, name: id, responsibility: '', creation: 'ready', activity: 'idle', summary: '', updatedAt: 1 });
  const source = { hostId: 'mapped-host', providerId: 'fixture', nativeSessionId: 'chief-session', title: 'Chief' };
  broker.teams = [
    { id: 'chief-inbox', operationId: 'chief-inbox', revision: 1, title: 'Chief inbox', status: 'active', createdAt: 1, updatedAt: 1, source, messages: [],
      members: [member('chief-seat', 'requester', 'chief-session')], inbox: { botId: chief, board: { next: 1, items: [] } } },
    { id: 'staff-inbox', operationId: 'staff-inbox', revision: 1, title: "Staff's inbox", status: 'active', createdAt: 1, updatedAt: 1, source,
      messages: [{ id: 'm1', from: 'staff-seat', to: 'staff-seat', text: 'Start the tests.', createdAt: 1, status: 'accepted' }],
      members: [member('staff-seat', 'leader', 'staff-session')], inbox: { botId: staff, board: { next: 1, items: [] } } },
  ];
  state.bots = [{ subject: 'owner', botId: chief, chief: { kind: 'person' }, createdAt: 1, updatedAt: 1 },
    { subject: 'owner', botId: staff, name: 'Tester', mission: 'Test the releases.', chief: { kind: 'bot', botId: chief }, createdAt: 1, updatedAt: 1 }];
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
  return storage;
}

test('loads the state the Worker before live missions stored, then keeps a chief-set guidance, its mission versions and steered input across restarts', async () => {
  const storage = storePreviousState();
  const store = new SqliteRelayStore(storage, auth);
  const teams = store.initial.tenants[0]!.broker.teams ?? [];
  expect(teams.map(team => team.id).sort()).toEqual(['chief-inbox', 'staff-inbox']);
  expect(store.initial.bots!.find(bot => bot.botId === staff)).toMatchObject({ mission: 'Test the releases.' });

  const next: any = structuredClone(store.initial);
  const staffBot = next.bots.find((bot: any) => bot.botId === staff);
  staffBot.guidance = 'Run the scoped tests first; report failures with the log line.';
  const inbox = next.tenants[0].broker.teams.find((team: any) => team.id === 'staff-inbox');
  inbox.inbox.missions = [
    { at: 2, by: 'Chief', byBot: chief, why: 'The tester stalled on setup.', mission: 'Test the releases.', guidance: staffBot.guidance },
    { at: 3, by: 'Owner', mission: 'Test the releases on the Mac.' },
  ];
  inbox.messages.push({ id: 'm2', from: 'staff-seat', to: 'staff-seat', text: 'Your mission changed.', createdAt: 3, status: 'queued', steer: true });
  await store.commit(next);

  const restarted = new SqliteRelayStore(storage, auth);
  await restarted.commit(restarted.initial);
  expect(new SqliteRelayStore(storage, auth).initial).toEqual(restarted.initial);
  const kept = (restarted.initial.tenants[0]!.broker.teams ?? []).find(team => team.id === 'staff-inbox') as any;
  expect(kept.inbox.missions).toHaveLength(2);
  expect(kept.inbox.missions[0]).toMatchObject({ byBot: chief, why: 'The tester stalled on setup.' });
  expect(kept.messages.at(-1)).toMatchObject({ steer: true });
  expect(restarted.initial.bots!.find(bot => bot.botId === staff)).toMatchObject({ guidance: staffBot.guidance });

  const relay = createHostedRelay({ ...auth, storage: restarted, successionEnrollment: true, scheduler: { schedule: async () => {}, cancel: async () => {} } });
  try { expect((await relay.fetch(new Request(auth.origin + '/auth/login')))?.status).toBe(303); } finally { await relay.close(); }
  const served = new SqliteRelayStore(storage, auth);
  expect((served.initial.tenants[0]!.broker.teams ?? []).every(team => isTeam(team))).toBe(true);
  expect(served.initial.bots!.find(bot => bot.botId === staff)).toMatchObject({ guidance: staffBot.guidance });
});
