import { expect, test } from 'vitest';
import { buildCompleteRelayState } from '@orchardworks/agent-relay-core/testing';
import { isSessionRead, isTeam, routineDailyCap } from '@orchardworks/agent-remote-protocol';
import { SqliteRelayStore } from '../src/storage.js';
import { createHostedRelay, encodeValidatedHostedSnapshot } from '@orchardworks/agent-relay-core';
import { SQL_SNAPSHOT_FORMAT } from '../src/storage-codec.js';
import { sqliteStorage } from './sqlite-storage.js';

const auth = { origin: 'https://relay.example', issuer: 'https://gateway.example', secret: 'workers-fixture-secret-01234567890123456789' };
const bot = 'b_' + '6'.repeat(32);

/**
 * What the Worker of Controller 0.3.56 stored: a bot's work routine with a triage run and a run with follow-on work, its self-review and a
 * routine the person made, none with a daily ≈$ cap, a carried summary or the end of the turn it woke; and read positions with no unread mark.
 */
function previousState() {
  const state: any = structuredClone(buildCompleteRelayState(auth));
  const broker = state.tenants[0].broker;
  const member = { id: 'seat', hostId: 'mapped-host', providerId: 'fixture', nativeSessionId: 'bot-session', role: 'leader', name: 'seat', responsibility: '', creation: 'ready', activity: 'idle', summary: '', updatedAt: 1 };
  const work = { id: 'work', name: 'work', schedule: { kind: 'quiet', minutes: 40 }, by: 'system', work: true, anchor: 1, dueAt: 2_400_001, runCount: 2,
    usage: [{ day: '2026-12-12', usd: 3.2, tokens: 3_200_000, runs: 2 }],
    runs: [
      { n: 1, trigger: 'schedule', dueAt: 600_000, state: 'done', outcome: 'triage', usd: 0.0021, tokens: 21_000, chain: 'c_0123456789abcdef' },
      { n: 2, trigger: 'schedule', dueAt: 1_200_000, state: 'done', outcome: 'woke', usd: 0.0166, tokens: 20_000, chain: 'c_fedcba9876543210',
        followOn: { turns: 3, tokens: 3_159_000, usd: 3.1813 } },
    ] };
  const review = { id: 'review', name: 'review', schedule: { kind: 'quiet', minutes: 120 }, by: 'system', review: true, maxRunsPerDay: 2, anchor: 1, runCount: 0, runs: [] };
  const digest = { id: 'digest', name: 'digest', prompt: 'Summarise what changed on the board.', schedule: { kind: 'quiet', minutes: 60 }, by: 'person', anchor: 1, runCount: 1,
    runs: [{ n: 1, trigger: 'schedule', dueAt: 3_600_001, state: 'done', usd: 0.4, tokens: 40_000, chain: 'c_00112233445566aa' }] };
  broker.teams = [{ id: 'inbox', operationId: 'inbox', revision: 1, title: 'Inbox', status: 'active', createdAt: 1, updatedAt: 1, messages: [], members: [member],
    source: { hostId: 'mapped-host', providerId: 'fixture', nativeSessionId: 'bot-session', title: 'Bot' }, inbox: { botId: bot, board: { next: 1, items: [] }, routines: [work, review, digest] } }];
  state.bots = [{ subject: 'owner', botId: bot, chief: { kind: 'person' }, createdAt: 1, updatedAt: 1 }];
  state.sessionReadAccounts = [{ subject: 'owner', since: 1_000 }];
  state.sessionReads = [
    { subject: 'owner', hostId: 'mapped-host', providerId: 'fixture', nativeSessionId: 'bot-session', readAt: 5_000 },
    { subject: 'owner', hostId: 'mapped-host', providerId: 'fixture', nativeSessionId: 'other-session', readAt: 6_000 },
  ];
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

const routinesOf = (state: any) => (state.tenants[0].broker.teams ?? []).find((team: any) => team.id === 'inbox').inbox.routines;

test('loads the routines and read positions the Worker of 0.3.56 stored, then keeps daily caps, carried summaries and unread marks across restarts', async () => {
  const storage = storePreviousState();
  const store = new SqliteRelayStore(storage, auth);
  const loaded = routinesOf(store.initial);
  expect(loaded.map((routine: any) => [routine.id, routineDailyCap(routine), routine.carry])).toEqual([['work', 5, undefined], ['review', 1, undefined], ['digest', 5, undefined]]);
  expect(loaded[0].runs.map((run: any) => [run.outcome, run.followOn?.usd, run.wokenTurnEndedAt])).toEqual([['triage', undefined, undefined], ['woke', 3.1813, undefined]]);
  expect((store.initial.sessionReads ?? []).map(({ subject: _, ...read }) => isSessionRead(read) && read.markedUnread)).toEqual([undefined, undefined]);

  const next: any = structuredClone(store.initial);
  const [work, , digest] = routinesOf(next);
  work.runs[1].wokenTurnEndedAt = 1_260_000;
  Object.assign(digest, { maxUsdPerDay: 0.5, carry: { run: 1, at: 3_700_000, summary: 'Two items moved to done.' } });
  next.sessionReads[1].markedUnread = true;
  await store.commit(next);

  const restarted = new SqliteRelayStore(storage, auth);
  await restarted.commit(restarted.initial);
  expect(new SqliteRelayStore(storage, auth).initial).toEqual(restarted.initial);
  const kept = routinesOf(restarted.initial);
  expect(kept[0].runs[1].wokenTurnEndedAt).toBe(1_260_000);
  expect([routineDailyCap(kept[2]), kept[2].carry]).toEqual([0.5, { run: 1, at: 3_700_000, summary: 'Two items moved to done.' }]);
  expect(restarted.initial.sessionReads?.map(read => [read.nativeSessionId, read.readAt, read.markedUnread])).toEqual([['bot-session', 5_000, undefined], ['other-session', 6_000, true]]);

  const relay = createHostedRelay({ ...auth, storage: restarted, successionEnrollment: true, scheduler: { schedule: async () => {}, cancel: async () => {} } });
  try { expect((await relay.fetch(new Request(auth.origin + '/auth/login')))?.status).toBe(303); } finally { await relay.close(); }
  const served = new SqliteRelayStore(storage, auth);
  expect((served.initial.tenants[0]!.broker.teams ?? []).every(team => isTeam(team))).toBe(true);
  expect(served.initial.sessionReads?.[1]?.markedUnread).toBe(true);
  expect(routinesOf(served.initial)[2].maxUsdPerDay).toBe(0.5);
});
