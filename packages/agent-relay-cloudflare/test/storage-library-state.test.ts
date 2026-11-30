import { expect, test } from 'vitest';
import { buildCompleteRelayState } from '@orchardworks/agent-relay-core/testing';
import { SqliteRelayStore } from '../src/storage.js';
import { createHostedRelay, encodeValidatedHostedSnapshot } from '@orchardworks/agent-relay-core';
import { SQL_SNAPSHOT_FORMAT } from '../src/storage-codec.js';
import { sqliteStorage } from './sqlite-storage.js';

const auth = { origin: 'https://relay.example', issuer: 'https://gateway.example', secret: 'workers-fixture-secret-01234567890123456789' };
const chief = 'b_' + '1'.repeat(32), temporary = 'b_' + '9'.repeat(32);

/**
 * What the Worker before the account library stored: broker state with no `library`.
 */
function previousState(extra: Record<string, unknown> = {}) {
  const state: any = structuredClone(buildCompleteRelayState(auth));
  const broker = state.tenants[0].broker;
  const member = (id: string, role: string, native: string) => ({ id, hostId: 'mapped-host', providerId: 'fixture', nativeSessionId: native, role, name: id, responsibility: '', creation: 'ready', activity: 'idle', summary: '', updatedAt: 1 });
  const source = { hostId: 'mapped-host', providerId: 'fixture', nativeSessionId: 'chief-session', title: 'Chief' };
  broker.teams = [
    { id: 'inbox', operationId: 'inbox', revision: 1, title: 'Chief inbox', status: 'active', createdAt: 1, updatedAt: 1, source, messages: [], members: [member('seat', 'requester', 'chief-session')],
      inbox: { botId: chief, timers: [{ name: 'Check in', intervalMs: 600_000, dueAt: 5 }] } },
    { id: 'sub', operationId: 'sub', revision: 1, title: 'sub', status: 'active', createdAt: 1, updatedAt: 1, source, messages: [],
      members: [member('sub-w', 'leader', 'sub-session'), member('sub-o', 'requester', 'chief-session')], task: { title: 'sub', brief: 'Do it.', state: 'working', createdAt: 1, updatedAt: 1 } },
  ];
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


const skill = (name: string, body: string) => ({ name, version: 2, description: 'Does a thing.', body, files: [{ path: 'refs/a.md', content: 'x' }], by: 'Chief', at: 5,
  history: [{ version: 1, description: 'Does a thing.', body: 'Older.', files: [], at: 3 }] });

test('loads the state the Worker stored before the account library: no library, and it commits and reloads with one', async () => {
  const { storage } = storePreviousState();
  const store = new SqliteRelayStore(storage, auth);
  expect(store.initial.tenants[0]!.broker.library).toBeUndefined();
  await store.commit(store.initial);
  const state = structuredClone(store.initial) as any;
  const library = { about: [{ id: 'f0a1b2c3d', text: 'Prefers short answers.', by: 'Chief', at: 4 }], skills: [skill('release-notes', 'Steps.')] };
  state.tenants[0].broker.library = library;
  await store.commit(state);
  expect(new SqliteRelayStore(storage, auth).initial.tenants[0]!.broker.library).toEqual(library);
});

test('keeps a library near its largest size (fifty skills, a megabyte) across a reload', async () => {
  const { storage } = storePreviousState();
  const store = new SqliteRelayStore(storage, auth);
  const state = structuredClone(store.initial) as any;
  const body = 'b'.repeat(20 * 1024), library = { about: [], skills: Array.from({ length: 50 }, (_, index) => skill(`skill-${index}`, body)) };
  state.tenants[0].broker.library = library;
  await store.commit(state);
  expect(new SqliteRelayStore(storage, auth).initial.tenants[0]!.broker.library).toEqual(library);
});

test('loads a library and a bot record from before Style and Personality, and keeps both fields across a reload', async () => {
  const { storage } = storePreviousState({ library: { about: [], skills: [] } });
  const store = new SqliteRelayStore(storage, auth);
  expect(store.initial.tenants[0]!.broker.library).toEqual({ about: [], skills: [] });
  const state = structuredClone(store.initial) as any;
  state.tenants[0].broker.library = { style: 'Answer briefly, in Chinese.', about: [], skills: [] };
  state.bots[0].personality = 'A dry, precise reviewer.';
  await store.commit(state);
  const reloaded = new SqliteRelayStore(storage, auth).initial as any;
  expect(reloaded.tenants[0].broker.library.style).toBe('Answer briefly, in Chinese.');
  expect(reloaded.bots[0].personality).toBe('A dry, precise reviewer.');
});

test('loads state from before self-review, and keeps a review routine, its journal, a marked fact and a review sub-session across a reload', async () => {
  const { storage } = storePreviousState();
  const store = new SqliteRelayStore(storage, auth);
  const state = structuredClone(store.initial) as any;
  const broker = state.tenants[0].broker;
  const inbox = broker.teams.find((team: any) => team.inbox);
  inbox.inbox.review = { turns: 6, at: 5 };
  inbox.inbox.reviewLog = [{ at: 5, run: 1, kind: 'memory', op: 'replace', id: 'f0a1b2c3d', before: 'Builds take 9 minutes.', after: 'Builds take 4 minutes.' }];
  inbox.inbox.routines = [{ id: 'review', name: 'review', schedule: { kind: 'quiet', minutes: 10 }, by: 'system', review: true, maxRunsPerDay: 3, anchor: 1, runCount: 0, runs: [] }];
  broker.teams.find((team: any) => team.task).task.review = true;
  broker.library = { about: [{ id: 'f0a1b2c3d', text: 'Lives in Berlin.', by: 'Chief', at: 4, via: 'review' }], skills: [] };
  state.bots[0].memory = [{ id: 'f0a1b2c4e', text: 'Uses pnpm.', via: 'review', at: 5 }];
  broker.unattended = { settings: { reflection: false }, ledger: {}, limits: {} };
  await store.commit(state);
  const reloaded = new SqliteRelayStore(storage, auth).initial as any, again = reloaded.tenants[0].broker;
  expect(again.teams.find((team: any) => team.inbox).inbox).toMatchObject({ review: { turns: 6, at: 5 }, reviewLog: [{ after: 'Builds take 4 minutes.' }], routines: [{ review: true }] });
  expect(again.teams.find((team: any) => team.task).task.review).toBe(true);
  expect(again.library.about[0].via).toBe('review');
  expect(reloaded.bots[0].memory[0].via).toBe('review');
  expect(again.unattended.settings.reflection).toBe(false);
});
