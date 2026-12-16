import { expect, it, vi } from 'vitest';
import { readInboxRecovery } from '../src/inbox-recovery.js';
import { createRelayState, validateRelayState, type HostedRelayState, type RelayStateStore } from '@orchardworks/agent-relay-core';
import { buildCompleteRelayState } from '@orchardworks/agent-relay-core/testing';
import { SqliteRelayStore } from '../src/storage.js';
import { sqliteStorage } from './sqlite-storage.js';

// The board archives of the Worker's SQLite store across a rollback: this build, then a Relay without archives, then this build again.
const auth = { origin: 'https://relay.example', issuer: 'https://gateway.example', secret: 'workers-fixture-secret-01234567890123456789' };
const botId = 'b_' + '1'.repeat(32), NOW = 1_000_000;

function stateWithBoard(): HostedRelayState {
  const state = structuredClone(buildCompleteRelayState(auth)) as any;
  const item = (key: number, status: string) => ({ key, title: `Item ${key}`, status, assignee: 'self', links: [], version: 1, changedAt: {}, updatedBy: botId, updatedAt: NOW, ...(status === 'open' ? {} : { closedAt: NOW }) });
  state.tenants[0].broker.teams = [...state.tenants[0].broker.teams ?? [], { id: 'inbox-1', operationId: 'op', revision: 1, title: 'Chief', status: 'active',
    source: { hostId: 'mapped-host', providerId: 'fixture', nativeSessionId: 's', title: 'Chief' },
    members: [{ id: 'm', role: 'requester', hostId: 'mapped-host', providerId: 'fixture', name: 'Chief', responsibility: 'Main session.', creation: 'reserved', activity: 'unknown', summary: '', updatedAt: NOW }],
    messages: [], inbox: { botId, board: { next: 4, items: [item(2, 'open'), item(3, 'done')], archive: [{ key: 1, title: 'Shipped', status: 'done', result: 'Done.', closedAt: NOW }] } },
    createdAt: NOW, updatedAt: NOW }];
  return validateRelayState(state, auth);
}
const board = (state: HostedRelayState) => state.tenants[0]!.broker.teams!.find(team => team.inbox?.botId === botId)!.inbox!.board!;

it('keeps the archives in a table of their own, in the snapshot\'s transaction, which a Relay without archives leaves alone, and loads them back', async () => {
  const { db, storage } = sqliteStorage();
  const first = createRelayState(auth, new SqliteRelayStore(storage, auth), () => {}, () => {});
  await first.mutate(draft => { Object.assign(draft, structuredClone(stateWithBoard())); });
  const rows = () => db.prepare('SELECT namespace, bot_id, items FROM relay_board_archives').all();
  expect(rows()).toEqual([{ namespace: first.read().tenants[0]!.namespace, bot_id: botId, items: JSON.stringify([{ key: 1, title: 'Shipped', status: 'done', result: 'Done.', closedAt: NOW }]) }]);
  // The snapshot itself holds no archive.
  const restarted = new SqliteRelayStore(storage, auth);
  expect(board(restarted.initial).archive).toBeUndefined();

  // A Relay without archives reads the snapshot alone and rewrites it.
  const earlierStore: RelayStateStore = { initial: restarted.initial, commit: state => restarted.commit(state) };
  const rolledBack = createRelayState(auth, earlierStore, () => {}, () => {});
  expect(board(rolledBack.read()).archive).toBeUndefined();
  await rolledBack.mutate(draft => { board(draft).items[0]!.title = 'Changed by the earlier Relay'; });
  expect(rows()).toHaveLength(1);

  const again = createRelayState(auth, new SqliteRelayStore(storage, auth), () => {}, () => {});
  expect(board(again.read()).archive).toEqual([{ key: 1, title: 'Shipped', status: 'done', result: 'Done.', closedAt: NOW }]);
  expect(board(again.read()).items[0]!.title).toBe('Changed by the earlier Relay');
  // A bot whose archive empties loses its row in the same commit.
  await again.mutate(draft => { delete board(draft).archive; });
  expect(rows()).toEqual([]);
});

it('writes nothing of the archives when the snapshot\'s transaction fails', async () => {
  const { db, storage } = sqliteStorage();
  const store = new SqliteRelayStore(storage, auth);
  const relay = createRelayState(auth, store, () => {}, () => {});
  await relay.mutate(draft => { Object.assign(draft, structuredClone(stateWithBoard())); });
  const before = db.prepare('SELECT items FROM relay_board_archives').all();
  // The next snapshot write fails inside the transaction, after the archive rows were written.
  db.exec('CREATE TRIGGER refuse BEFORE INSERT ON relay_snapshot_manifests BEGIN SELECT RAISE(ABORT, \'refused\'); END');
  await expect(relay.mutate(draft => { board(draft).archive!.push({ key: 3, title: 'Item 3', status: 'done', closedAt: NOW }); board(draft).items.pop(); })).rejects.toThrow('refused');
  expect(db.prepare('SELECT items FROM relay_board_archives').all()).toEqual(before);
});

/** Both RelayObject startup paths open this same store. Exercise the actual publication queue, including a recovery restart. */
function retire(state: HostedRelayState) {
  const original = state.tenants[0]!.broker.teams!.find(team => team.inbox?.botId === botId)!;
  original.status = 'archived';
  original.inbox = { botId };
}

it('protects an inbox before publication, retries after failure and reads the original board and SQL archive after restart', async () => {
  const { db, storage } = sqliteStorage();
  const failure = vi.fn();
  const open = () => createRelayState(auth, new SqliteRelayStore(storage, auth), failure, () => {});
  const first = open();
  await first.mutate(draft => { Object.assign(draft, structuredClone(stateWithBoard())); });
  const bookmark = vi.fn().mockRejectedValueOnce(new Error('private')).mockResolvedValue('private-bookmark');
  storage.getCurrentBookmark = bookmark;
  const failedLog = vi.spyOn(console, 'error').mockImplementation(() => {});
  const log = vi.spyOn(console, 'info').mockImplementation(() => {});
  const relay = open();
  await expect(relay.mutate(retire)).rejects.toThrow('handoff deferred');
  expect(failedLog.mock.calls).toEqual([[JSON.stringify({ event: 'inbox_recovery_refused', stage: 'bookmark' })]]);
  expect(board(relay.read()).next).toBe(4);
  await relay.mutate(draft => { board(draft).items[0]!.title = 'Edited before retry'; });
  const original = board(relay.read());
  storage.sync = vi.fn().mockRejectedValueOnce(new Error('sync failed')).mockResolvedValue(undefined);
  await expect(relay.mutate(retire)).rejects.toThrow('handoff deferred');
  expect(failure).not.toHaveBeenCalled();
  expect(board(relay.read())).toEqual(original);
  const restarted = open();
  await restarted.mutate(retire);
  expect(db.prepare('SELECT count(*) AS n FROM relay_inbox_recovery').get()).toEqual({ n: 1 });
  expect(board(open().read())).toBeUndefined();
  expect(db.prepare('SELECT * FROM relay_board_archives').all()).toEqual([]);
  const receipt = JSON.parse(log.mock.calls[0]![0]);
  expect(receipt).toEqual({ event: 'inbox_recovery_verified', digest: expect.stringMatching(/^[a-f0-9]{64}$/), groups: 1, archives: 1,
    bytes: expect.any(Number), created: expect.any(Number) });
  const saved = readInboxRecovery(storage.sql, receipt.digest);
  expect(saved.receipt.bookmark).toBe('private-bookmark');
  const group = saved.backup.groups[0]!;
  expect(group.teams).toHaveLength(1);
  expect(JSON.parse(group.archive!)).toEqual(original.archive);
  expect(group.teams[0]!.inbox!.board).toEqual(original);
  expect(JSON.stringify(saved.backup)).not.toContain('loginChallenges');
  // Reconstruct the original state on a separate SQLite database without touching other Teams.
  const recovered = structuredClone(open().read());
  const index = recovered.tenants[0]!.broker.teams!.findIndex(team => team.id === group.teams[0]!.id);
  recovered.tenants[0]!.broker.teams![index] = group.teams[0]!;
  const copy = sqliteStorage();
  const target = createRelayState(auth, new SqliteRelayStore(copy.storage, auth), failure, () => {});
  await target.mutate(draft => { Object.assign(draft, validateRelayState(recovered, auth)); });
  const reopened = createRelayState(auth, new SqliteRelayStore(copy.storage, auth), failure, () => {});
  expect(board(reopened.read())).toEqual(original);
  expect(bookmark).toHaveBeenCalledTimes(3);
  vi.restoreAllMocks();
});

it('refuses a corrupt recovery chunk and an exhausted backup budget without closing ordinary writes', async () => {
  const { db, storage } = sqliteStorage();
  storage.getCurrentBookmark = async () => 'private-bookmark';
  const failure = vi.fn();
  const relay = createRelayState(auth, new SqliteRelayStore(storage, auth), failure, () => {});
  await relay.mutate(draft => { Object.assign(draft, structuredClone(stateWithBoard())); });
  const sync = storage.sync;
  storage.sync = async () => { db.exec('UPDATE relay_inbox_recovery_chunks SET data = zeroblob(length(data))'); };
  await expect(relay.mutate(retire)).rejects.toThrow('handoff deferred');
  storage.sync = sync;
  await expect(relay.mutate(retire)).rejects.toThrow('handoff deferred');
  expect(board(relay.read()).next).toBe(4);
  db.exec('UPDATE relay_inbox_recovery SET bytes = 8388608');
  await relay.mutate(draft => { board(draft).items[0]!.title = 'Unrelated edit'; });
  await expect(relay.mutate(retire)).rejects.toThrow('handoff deferred');
  expect(failure).not.toHaveBeenCalled();
  expect(board(new SqliteRelayStore(storage, auth).initial).items[0]!.title).toBe('Unrelated edit');
  expect(db.prepare('SELECT count(*) AS n FROM relay_inbox_recovery').get()).toEqual({ n: 1 });
});
