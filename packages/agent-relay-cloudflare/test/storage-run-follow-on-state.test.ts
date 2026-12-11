import { expect, test } from 'vitest';
import { buildCompleteRelayState } from '@orchardworks/agent-relay-core/testing';
import { isTeam } from '@orchardworks/agent-remote-protocol';
import { SqliteRelayStore } from '../src/storage.js';
import { createHostedRelay, encodeValidatedHostedSnapshot } from '@orchardworks/agent-relay-core';
import { SQL_SNAPSHOT_FORMAT } from '../src/storage-codec.js';
import { sqliteStorage } from './sqlite-storage.js';

const auth = { origin: 'https://relay.example', issuer: 'https://gateway.example', secret: 'workers-fixture-secret-01234567890123456789' };
const bot = 'b_' + '5'.repeat(32);

/** What the Worker before a run's own cost stored: a work routine whose runs carry their whole chain's cost and no follow-on work. */
function previousState() {
  const state: any = structuredClone(buildCompleteRelayState(auth));
  const broker = state.tenants[0].broker;
  const member = { id: 'seat', hostId: 'mapped-host', providerId: 'fixture', nativeSessionId: 'bot-session', role: 'leader', name: 'seat', responsibility: '', creation: 'ready', activity: 'idle', summary: '', updatedAt: 1 };
  const routine = { id: 'work', name: 'work', schedule: { kind: 'quiet', minutes: 40 }, by: 'system', work: true, anchor: 1, dueAt: 2_400_001, runCount: 2,
    usage: [{ day: '2026-12-02', usd: 17.98, tokens: 16_799_511, runs: 2 }],
    runs: [
      { n: 1, trigger: 'schedule', dueAt: 600_000, state: 'done', outcome: 'triage', usd: 0.0021, tokens: 21_000, chain: 'c_0123456789abcdef' },
      { n: 2, trigger: 'schedule', dueAt: 1_200_000, state: 'done', outcome: 'woke', usd: 17.98, tokens: 16_778_511, chain: 'c_fedcba9876543210' },
    ] };
  broker.teams = [{ id: 'inbox', operationId: 'inbox', revision: 1, title: 'Inbox', status: 'active', createdAt: 1, updatedAt: 1, messages: [], members: [member],
    source: { hostId: 'mapped-host', providerId: 'fixture', nativeSessionId: 'bot-session', title: 'Bot' }, inbox: { botId: bot, board: { next: 1, items: [] }, routines: [routine] } }];
  state.bots = [{ subject: 'owner', botId: bot, chief: { kind: 'person' }, createdAt: 1, updatedAt: 1 }];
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

const runsOf = (store: SqliteRelayStore) => ((store.initial.tenants[0]!.broker.teams ?? []).find(team => team.id === 'inbox') as any).inbox.routines[0].runs;

test('loads the runs the Worker before a run\'s own cost stored, then keeps a run\'s follow-on work apart across restarts', async () => {
  const storage = storePreviousState();
  const store = new SqliteRelayStore(storage, auth);
  expect(runsOf(store).map((run: any) => [run.n, run.usd, run.followOn])).toEqual([[1, 0.0021, undefined], [2, 17.98, undefined]]);

  const next: any = structuredClone(store.initial);
  const run = next.tenants[0].broker.teams.find((team: any) => team.id === 'inbox').inbox.routines[0].runs[1];
  Object.assign(run, { usd: 0.0166, tokens: 20_000, followOn: { turns: 20, tokens: 16_758_511, usd: 17.9634 } });
  await store.commit(next);

  const restarted = new SqliteRelayStore(storage, auth);
  await restarted.commit(restarted.initial);
  expect(new SqliteRelayStore(storage, auth).initial).toEqual(restarted.initial);
  expect(runsOf(restarted)[1]).toMatchObject({ usd: 0.0166, tokens: 20_000, followOn: { turns: 20, tokens: 16_758_511, usd: 17.9634 } });
  expect(runsOf(restarted)[0]).not.toHaveProperty('followOn');

  const relay = createHostedRelay({ ...auth, storage: restarted, successionEnrollment: true, scheduler: { schedule: async () => {}, cancel: async () => {} } });
  try { expect((await relay.fetch(new Request(auth.origin + '/auth/login')))?.status).toBe(303); } finally { await relay.close(); }
  const served = new SqliteRelayStore(storage, auth);
  expect((served.initial.tenants[0]!.broker.teams ?? []).every(team => isTeam(team))).toBe(true);
  expect(runsOf(served)[1].followOn).toEqual({ turns: 20, tokens: 16_758_511, usd: 17.9634 });
});
