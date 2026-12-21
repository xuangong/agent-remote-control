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

test('loads a work routine written before the heartbeat, and keeps its beat, tally, outcomes, a triage sub-session and the time of a message across a reload', async () => {
  const { storage } = storePreviousState();
  const store = new SqliteRelayStore(storage, auth);
  const state = structuredClone(store.initial) as any;
  const broker = state.tenants[0].broker, inbox = broker.teams.find((team: any) => team.inbox);
  // The routine and exchange as the Worker stored them: no beat, no tally, no outcomes, no time on a message.
  inbox.inbox.routines = [{ id: 'work', name: 'work', schedule: { kind: 'quiet', minutes: 5 }, by: 'system', work: true, anchor: 1, dueAt: 5, runCount: 1, runs: [{ n: 1, trigger: 'schedule', dueAt: 1, state: 'done', usd: 0.5 }] }];
  inbox.inbox.recent = [{ id: 'm0123456789ab', from: temporary, hop: 1, operationId: 'op-1' }];
  await store.commit(state);
  const old = new SqliteRelayStore(storage, auth).initial as any;
  expect(old.tenants[0].broker.teams.find((team: any) => team.inbox).inbox).toMatchObject({ routines: [{ work: true, runs: [{ usd: 0.5 }] }], recent: [{ hop: 1 }] });
  // The same state as this version writes it.
  const next = structuredClone(old), box = next.tenants[0].broker.teams.find((team: any) => team.inbox).inbox;
  box.routines[0].beat = { watch: '0123456789abcdef', step: 2, checkedAt: 7, wokeAt: 6 };
  box.routines[0].usage = [{ day: '2026-12-02', usd: 0.0187, tokens: 41_000, runs: 2 }];
  box.routines[0].runs.push({ n: 2, trigger: 'schedule', dueAt: 8, state: 'done', outcome: 'triage', signal: 'item 1 "Release notes" working, no update for 10 min', reason: 'item 1 stalled', usd: 0.002 });
  box.recent[0].at = 9;
  next.tenants[0].broker.teams.find((team: any) => team.task).task.triage = true;
  await new SqliteRelayStore(storage, auth).commit(next);
  const again = new SqliteRelayStore(storage, auth).initial as any, kept = again.tenants[0].broker;
  expect(kept.teams.find((team: any) => team.inbox).inbox).toMatchObject({ routines: [{ beat: { step: 2, wokeAt: 6 }, usage: [{ day: '2026-12-02', runs: 2 }], runs: [{ n: 1 }, { outcome: 'triage', signal: expect.stringContaining('item 1') }] }], recent: [{ at: 9 }] });
  expect(kept.teams.find((team: any) => team.task).task.triage).toBe(true);
});

test('loads unattended settings and runs written before the background model, and keeps the provider choices, a bot override and a run\'s model source across a reload', async () => {
  const { storage } = storePreviousState();
  const store = new SqliteRelayStore(storage, auth);
  const state = structuredClone(store.initial) as any;
  const broker = state.tenants[0].broker, inbox = broker.teams.find((team: any) => team.inbox);
  // The settings and the run as the Worker stored them: no provider choices, no bot model, no model source.
  broker.unattended = { settings: { reflection: false, bots: { [chief]: { paused: true } } }, ledger: {}, limits: {} };
  inbox.inbox.routines = [{ id: 'review', name: 'review', schedule: { kind: 'quiet', minutes: 10 }, by: 'system', review: true, maxRunsPerDay: 3, anchor: 1, runCount: 1, runs: [{ n: 1, trigger: 'schedule', dueAt: 1, state: 'done', model: 'claude-haiku-4-5' }] }];
  await store.commit(state);
  const old = new SqliteRelayStore(storage, auth).initial as any;
  expect(old.tenants[0].broker.unattended.settings).toEqual({ reflection: false, bots: { [chief]: { paused: true } } });
  expect(old.tenants[0].broker.teams.find((team: any) => team.inbox).inbox.routines[0].runs[0]).toEqual({ n: 1, trigger: 'schedule', dueAt: 1, state: 'done', model: 'claude-haiku-4-5' });
  // The same state as this version writes it.
  const next = structuredClone(old), settings = next.tenants[0].broker.unattended.settings, box = next.tenants[0].broker.teams.find((team: any) => team.inbox).inbox;
  settings.backgroundModels = { codex: 'gpt-5-mini', claude: 'claude-haiku-4-5' };
  settings.bots[chief].model = 'gpt-5-codex';
  box.routines[0].runs.push({ n: 2, trigger: 'schedule', dueAt: 2, state: 'running', model: 'gpt-5-codex', modelSource: 'bot', flags: ['account model not listed'] },
    { n: 3, trigger: 'test', dueAt: 3, state: 'running', modelSource: 'fallback', flags: ['no priced model'] });
  await new SqliteRelayStore(storage, auth).commit(next);
  const again = new SqliteRelayStore(storage, auth).initial as any, kept = again.tenants[0].broker;
  expect(kept.unattended.settings).toEqual({ reflection: false, backgroundModels: { codex: 'gpt-5-mini', claude: 'claude-haiku-4-5' }, bots: { [chief]: { paused: true, model: 'gpt-5-codex' } } });
  expect(kept.teams.find((team: any) => team.inbox).inbox.routines[0].runs).toMatchObject([{ n: 1 }, { modelSource: 'bot', flags: ['account model not listed'] }, { modelSource: 'fallback' }]);
});
