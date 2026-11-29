import { expect, test } from 'vitest';
import { buildCompleteRelayState } from '@orchardworks/agent-relay-core/testing';
import { isTeam } from '@orchardworks/agent-remote-protocol';
import { SqliteRelayStore } from '../src/storage.js';
import { createHostedRelay, encodeValidatedHostedSnapshot } from '@orchardworks/agent-relay-core';
import { SQL_SNAPSHOT_FORMAT } from '../src/storage-codec.js';
import { sqliteStorage } from './sqlite-storage.js';

const auth = { origin: 'https://relay.example', issuer: 'https://gateway.example', secret: 'workers-fixture-secret-01234567890123456789' };
const chief = 'b_' + '1'.repeat(32), temporary = 'b_' + '9'.repeat(32);

/** What the Worker before sub-session goals stored: a sub-session whose task has no goal, and chains of the causes it knew. */
function previousState(extra: Record<string, unknown> = {}) {
  const state: any = structuredClone(buildCompleteRelayState(auth));
  const broker = state.tenants[0].broker;
  const member = (id: string, role: string, native: string) => ({ id, hostId: 'mapped-host', providerId: 'fixture', nativeSessionId: native, role, name: id, responsibility: '', creation: 'ready', activity: 'idle', summary: '', updatedAt: 1 });
  const source = { hostId: 'mapped-host', providerId: 'fixture', nativeSessionId: 'chief-session', title: 'Chief' };
  broker.teams = [
    { id: 'inbox', operationId: 'inbox', revision: 1, title: 'Chief inbox', status: 'active', createdAt: 1, updatedAt: 1, source, messages: [], members: [member('seat', 'requester', 'chief-session')],
      inbox: { botId: chief } },
    { id: 'sub', operationId: 'sub', revision: 1, title: 'sub', status: 'active', createdAt: 1, updatedAt: 1, source, messages: [],
      members: [member('sub-w', 'leader', 'sub-session'), member('sub-o', 'requester', 'chief-session')], task: { title: 'sub', brief: 'Do it.', state: 'working', createdAt: 1, updatedAt: 1 } },
  ];
  const chain = (id: string, cause: string) => ({ id, cause, bot: chief, bots: [chief], messages: 0, turns: 1, created: 0, depth: 0, usage: { tokens: 10 }, startedAt: 1, updatedAt: 1 });
  broker.chains = ['person', 'routine', 'bot'].map((cause, index) => chain(`c_${String(index).repeat(16)}`, cause));
  state.bots = [{ subject: 'owner', botId: chief, chief: { kind: 'person' }, createdAt: 1, updatedAt: 1 }];
  Object.assign(state.tenants[0].broker, extra);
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

test('loads the state the Worker stored before goals: a sub-session has no goal and its chains keep their causes, and it commits again', async () => {
  const { storage } = storePreviousState();
  const store = new SqliteRelayStore(storage, auth);
  const broker = store.initial.tenants[0]!.broker;
  expect((broker.teams ?? []).map(team => team.id)).toEqual(['inbox', 'sub']);
  expect(broker.teams![1]!.task).not.toHaveProperty('goal');
  expect((broker.chains ?? []).map(chain => chain.cause)).toEqual(['person', 'routine', 'bot']);
  expect((broker.teams ?? []).every(team => isTeam(team))).toBe(true);
  await store.commit(store.initial);
  expect(new SqliteRelayStore(storage, auth).initial).toEqual(store.initial);
});

test('keeps a goal of either mechanism on a sub-session, and a chain of the cause goal, across a reload', async () => {
  const { storage } = storePreviousState();
  const previous = new SqliteRelayStore(storage, auth);
  const state = structuredClone(previous.initial) as any;
  const broker = state.tenants[0].broker;
  const goal = (mechanism: string) => ({ objective: 'every test passes', mechanism, status: 'active', want: 'active', iterations: 2, tokensUsed: 3000, usdUsed: 0.4, tokenBudget: 90_000, costCapUsd: 2, lastReason: 'two tests fail',
    quietTurns: 1, blockedTurns: 0, blockedNow: 'the registry is down', startedAt: 1, updatedAt: 2 });
  broker.teams.find((team: any) => team.id === 'sub').task.goal = goal('loop');
  broker.teams.push({ ...structuredClone(broker.teams.find((team: any) => team.id === 'sub')), id: 'sub2', operationId: 'sub2' });
  broker.teams.find((team: any) => team.id === 'sub2').task.goal = goal('native');
  broker.teams.find((team: any) => team.id === 'sub2').task.goalRevision = 3;
  broker.chains.push({ id: 'c_' + '7'.repeat(16), cause: 'goal', bot: chief, bots: [chief], messages: 0, turns: 2, created: 0, depth: 0, usage: { tokens: 3000 }, startedAt: 1, updatedAt: 2 });
  await previous.commit(state);
  const reloaded = new SqliteRelayStore(storage, auth).initial.tenants[0]!.broker;
  expect(reloaded.teams!.filter(team => team.task?.goal).map(team => [team.id, team.task!.goal!.mechanism, team.task!.goalRevision])).toEqual([['sub', 'loop', undefined], ['sub2', 'native', 3]]);
  expect(reloaded.teams!.every(team => isTeam(team))).toBe(true);
  expect(reloaded.chains!.map(chain => chain.cause)).toContain('goal');
});
