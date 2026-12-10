import { expect, test } from 'vitest';
import { buildCompleteRelayState } from '@orchardworks/agent-relay-core/testing';
import { isTeam } from '@orchardworks/agent-remote-protocol';
import { SqliteRelayStore } from '../src/storage.js';
import { createHostedRelay, encodeValidatedHostedSnapshot } from '@orchardworks/agent-relay-core';
import { SQL_SNAPSHOT_FORMAT } from '../src/storage-codec.js';
import { sqliteStorage } from './sqlite-storage.js';

const auth = { origin: 'https://relay.example', issuer: 'https://gateway.example', secret: 'workers-fixture-secret-01234567890123456789' };
const chief = 'b_' + '5'.repeat(32), staff = 'b_' + '6'.repeat(32);

/**
 * What the Worker before steer by default stored: a chief whose board hands an item to its staff bot, a work routine whose heartbeat names
 * no judged items, a busy main session without turn times, and messages without read receipts.
 */
function previousState() {
  const state: any = structuredClone(buildCompleteRelayState(auth));
  const broker = state.tenants[0].broker;
  const member = (id: string, role: string, native: string, activity: string) => ({ id, hostId: 'mapped-host', providerId: 'fixture', nativeSessionId: native, role, name: id, responsibility: '', creation: 'ready', activity, summary: '', updatedAt: 1 });
  const source = { hostId: 'mapped-host', providerId: 'fixture', nativeSessionId: 'chief-session', title: 'Chief' };
  const item = { key: 1, title: 'Run the release gate', status: 'working', assignee: staff, links: [], brief: 'Gate 0.3.47 on WebKit.', version: 1, changedAt: { status: 1 }, updatedBy: chief, updatedAt: 1 };
  const work = { id: 'work', name: 'work', schedule: { kind: 'quiet', minutes: 40 }, by: 'system', work: true, anchor: 1, dueAt: 2_400_001,
    beat: { watch: '0123456789abcdef', step: 2, checkedAt: 600_000 }, usage: [{ day: '2026-12-09', usd: 0.01, tokens: 9000, runs: 1 }], runCount: 0, runs: [] };
  broker.teams = [
    { id: 'chief-inbox', operationId: 'chief-inbox', revision: 1, title: 'Chief inbox', status: 'active', createdAt: 1, updatedAt: 1, source, messages: [],
      members: [member('chief-seat', 'requester', 'chief-session', 'busy')], inbox: { botId: chief, board: { next: 2, items: [item] }, routines: [work] } },
    { id: 'staff-inbox', operationId: 'staff-inbox', revision: 1, title: "Staff's inbox", status: 'active', createdAt: 1, updatedAt: 1, source,
      messages: [{ id: 'm1', from: 'staff-seat', to: 'staff-seat', text: 'Run the gate.', createdAt: 1, status: 'accepted' }],
      members: [member('staff-seat', 'leader', 'staff-session', 'idle')],
      inbox: { botId: staff, board: { next: 1, items: [] }, recent: [{ id: 'm0123456789ab', from: chief, hop: 1, operationId: 'm1', at: 1, item: 1, urgent: true }] } },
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

const team = (state: any, id: string) => (state.tenants[0].broker.teams ?? []).find((candidate: any) => candidate.id === id);

test('loads the state the Worker before steer by default stored, then keeps receipts, turn times, a plan-awaiting item and judged signals across restarts', async () => {
  const storage = storePreviousState();
  const store = new SqliteRelayStore(storage, auth);
  expect(team(store.initial, 'chief-inbox').inbox.board.items[0]).toMatchObject({ status: 'working', assignee: staff });
  expect(team(store.initial, 'staff-inbox').inbox.recent[0]).toMatchObject({ from: chief, item: 1, urgent: true });

  const next: any = structuredClone(store.initial);
  const chiefInbox = team(next, 'chief-inbox'), staffInbox = team(next, 'staff-inbox');
  chiefInbox.inbox.board.items[0].status = 'waiting';
  chiefInbox.inbox.board.items[0].awaitingPlan = 'working';
  chiefInbox.inbox.routines[0].beat.judged = [{ key: 1, at: 600_000, run: 1 }];
  chiefInbox.members[0].busySince = 1_000;
  chiefInbox.members[0].stepSince = 2_000;
  chiefInbox.inbox.busyNoted = 1_000;
  Object.assign(staffInbox.inbox.recent[0], { counted: true, delivered: 3_000, seen: 4_000, steered: true });
  await store.commit(next);

  const restarted = new SqliteRelayStore(storage, auth);
  await restarted.commit(restarted.initial);
  expect(new SqliteRelayStore(storage, auth).initial).toEqual(restarted.initial);
  const kept = team(restarted.initial, 'chief-inbox');
  expect(kept.inbox.board.items[0]).toMatchObject({ status: 'waiting', awaitingPlan: 'working' });
  expect(kept.inbox.routines[0].beat.judged).toEqual([{ key: 1, at: 600_000, run: 1 }]);
  expect(kept.members[0]).toMatchObject({ busySince: 1_000, stepSince: 2_000 });
  expect(kept.inbox.busyNoted).toBe(1_000);
  expect(team(restarted.initial, 'staff-inbox').inbox.recent[0]).toMatchObject({ counted: true, delivered: 3_000, seen: 4_000, steered: true });

  const relay = createHostedRelay({ ...auth, storage: restarted, successionEnrollment: true, scheduler: { schedule: async () => {}, cancel: async () => {} } });
  try { expect((await relay.fetch(new Request(auth.origin + '/auth/login')))?.status).toBe(303); } finally { await relay.close(); }
  const served = new SqliteRelayStore(storage, auth);
  expect((served.initial.tenants[0]!.broker.teams ?? []).every(candidate => isTeam(candidate))).toBe(true);
  expect(team(served.initial, 'chief-inbox').inbox.board.items[0]).toMatchObject({ awaitingPlan: 'working' });
});
