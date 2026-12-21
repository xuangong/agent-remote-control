import { describe, expect, it } from 'vitest';
import { handoffInbox } from './inbox-handoff.js';
import { isTeam, type Board, type BoardArchivedItem } from '@orchardworks/agent-remote-protocol';
import { buildCompleteRelayState } from './complete-relay-state.js';
import { joinBoardArchives, splitBoardArchives, type StoredBoardArchives } from './board-archive-storage.js';
import { createRelayState, validateRelayState, type HostedRelayState, type RelayStateStore } from './state.js';
import type { SavedTeam } from './team-delivery.js';

// The bots' board archives at the store boundary (bot-board.md K6). The state is a complete Relay state with one bot inbox added.
const auth = { origin: 'https://relay.example', issuer: 'https://gateway.example', secret: 'board-archive-test-secret-0123456789' };
const botId = 'b_' + '1'.repeat(32), NOW = 1_000_000;
const item = (key: number, status: 'open' | 'done' | 'cancelled', title = `Item ${key}`) => ({ key, title, status, assignee: 'self', links: [], version: 1, changedAt: {}, updatedBy: botId, updatedAt: NOW,
  ...(status === 'open' ? {} : { closedAt: NOW }) });
const gone = (key: number): BoardArchivedItem => ({ key, title: `Archived ${key}`, status: key % 2 ? 'done' : 'cancelled', result: `Result ${key}`, closedAt: NOW - key });
function inbox(board: Board): SavedTeam {
  return { id: 'inbox-1', operationId: 'op', revision: 1, title: 'Chief', status: 'active', source: { hostId: 'mapped-host', providerId: 'fixture', nativeSessionId: 's', title: 'Chief' },
    members: [{ id: 'm', role: 'requester', hostId: 'mapped-host', providerId: 'fixture', name: 'Chief', responsibility: 'Main session.', creation: 'reserved', activity: 'unknown', summary: '', updatedAt: NOW }],
    messages: [], inbox: { botId, board }, createdAt: NOW, updatedAt: NOW } as unknown as SavedTeam;
}
/** A complete state whose bot has a board of items 3 and 4 and, unless `archive` is empty, the items 1 and 2 archived. */
function stateWith(archive: BoardArchivedItem[] = [gone(1), gone(2)]): HostedRelayState {
  const state = structuredClone(buildCompleteRelayState(auth)) as HostedRelayState;
  const broker = state.tenants[0]!.broker;
  broker.teams = [...broker.teams ?? [], inbox({ next: 5, items: [item(3, 'open'), item(4, 'done')], ...(archive.length ? { archive } : {}) } as Board)];
  return validateRelayState(state, auth);
}
const boardOf = (state: unknown) => (state as HostedRelayState).tenants[0]!.broker.teams!.find(team => team.inbox?.botId === botId)!.inbox!.board!;

describe('the board archives at the store boundary', () => {
  it('writes every Team without its archive, as a Relay without archives reads it, and the archives apart by account and bot', () => {
    const state = stateWith(), { state: stored, archives } = splitBoardArchives(state);
    expect(Object.keys(boardOf(stored)).sort()).toEqual(['items', 'next']);
    expect(isTeam(stored.tenants[0]!.broker.teams!.find(team => team.inbox)!)).toBe(true);
    expect(archives).toEqual({ version: 1, accounts: [{ namespace: state.tenants[0]!.namespace, archives: [{ botId, items: [gone(1), gone(2)] }] }] });
    // The same committed state gives the same objects, so the record cache does not encode them again.
    expect(splitBoardArchives(state).state.tenants[0]).toBe(stored.tenants[0]);
    // A state without archives is written as it is.
    const plain = stateWith([]);
    expect(splitBoardArchives(plain).state).toBe(plain);
    expect(joinBoardArchives(stored, archives)).toEqual(state);
  });

  it('attaches the archive only once across a split and a retired plan snapshot', () => {
    const { state, archives } = splitBoardArchives(stateWith());
    const stored = structuredClone(state), teams = stored.tenants[0]!.broker.teams!;
    const old = teams.find(team => team.inbox?.botId === botId)!;
    old.status = 'archiving';
    teams.push({ ...inbox({ next: 1, items: [] }), id: 'current' });
    const load = () => splitBoardArchives(joinBoardArchives(stored, archives) as HostedRelayState);
    expect(load().archives).toEqual(archives);
    old.status = 'archived';
    const restored = joinBoardArchives(stored, archives) as HostedRelayState;
    expect(boardOf(restored).archive).toBeUndefined();
    expect(restored.tenants[0]!.broker.teams!.at(-1)!.inbox!.board!.archive).toEqual([gone(1), gone(2)]);
  });

  it.each([5, 6])('keeps an old archive isolated across handoff and restart when a new item matches its parent or key (%i)', key => {
    const prior = [6, 7].map(n => ({ ...gone(n), parent: 5 }));
    const state = stateWith(prior);
    const teams = state.tenants[0]!.broker.teams!;
    const old = teams.find(team => team.inbox?.botId === botId)!;
    old.status = 'archiving';
    old.inbox!.board!.next = 8;
    const current = { ...inbox({ next: key + 1, items: [item(key, 'open')] }), id: 'current' };
    teams.push(current);
    const restart = (snapshot: HostedRelayState) => {
      const parts = splitBoardArchives(snapshot);
      return joinBoardArchives(parts.state, parts.archives) as HostedRelayState;
    };
    const loaded = restart(state);
    const seats = loaded.tenants[0]!.broker.teams!;
    handoffInbox(seats.find(team => team.id === old.id)!, seats.at(-1)!, NOW);
    const reopened = restart(restart(loaded));
    expect(boardOf(reopened)).toEqual(old.inbox!.board);
    expect(reopened.tenants[0]!.broker.teams!.at(-1)!.inbox!.board).toEqual({ next: 8, items: [item(key, 'open')] });
  });

  it('reopens each board with its own archive even when both use the same key', () => {
    const state = stateWith();
    const old = inbox({ next: 2, items: [], archive: [{ ...gone(1), title: 'Previous' }] });
    old.id = 'previous';
    old.status = 'archived';
    state.tenants[0]!.broker.teams!.push(old);
    const { state: stored, archives } = splitBoardArchives(state);
    expect(archives.accounts[0]!.archives).toHaveLength(2);
    expect(joinBoardArchives(stored, archives)).toEqual(state);
  });

  it('does not repeat an archived item the stored board still holds, and refuses archives that are not archives', () => {
    const { state: stored } = splitBoardArchives(stateWith());
    const namespace = stored.tenants[0]!.namespace;
    // A crash between the archive's write and the state's leaves item 4 both on the board and in the archive.
    const joined = joinBoardArchives(stored, { version: 1, accounts: [{ namespace, archives: [{ botId, items: [gone(1), { ...gone(4), status: 'done' }] }] }] });
    expect(boardOf(joined).archive).toEqual([gone(1)]);
    expect(boardOf(joined).items.map(entry => entry.key)).toEqual([3, 4]);
    // The archive of a bot the state no longer has is not loaded.
    expect(joinBoardArchives(stored, { version: 1, accounts: [{ namespace, archives: [{ botId: 'b_' + '2'.repeat(32), items: [gone(1)] }] }] })).toEqual(stored);
    expect(() => joinBoardArchives(stored, { version: 1, accounts: [{ namespace, archives: [{ botId, items: [{ ...gone(1), status: 'open' }] }] }] })).toThrow('Invalid stored board archives.');
  });

  it('keeps the archives across a Relay without archives that loads and rewrites the state, and loads them back with its change', async () => {
    let stateFile: unknown, archiveFile: StoredBoardArchives | undefined;
    // The store of this build: the state and, beside it, the archives.
    const current = (): RelayStateStore => ({ initial: stateFile, boardArchives: { initial: archiveFile }, async commit(state, archives) { if (archives) archiveFile = structuredClone(archives); stateFile = structuredClone(state); } });
    // The store of a Relay without archives: it reads and writes the state alone.
    const earlier = (): RelayStateStore => ({ initial: stateFile, async commit(state) { stateFile = structuredClone(state); } });
    stateFile = splitBoardArchives(stateWith()).state;
    archiveFile = splitBoardArchives(stateWith()).archives;

    const before = createRelayState(auth, current(), () => {}, () => {});
    expect(boardOf(before.read()).archive).toEqual([gone(1), gone(2)]);
    await before.mutate(draft => { boardOf(draft).archive!.push(gone(5)); });
    expect(boardOf(stateFile).archive).toBeUndefined();
    expect(archiveFile!.accounts[0]!.archives[0]!.items.map(entry => entry.key)).toEqual([1, 2, 5]);
    const archived = structuredClone(archiveFile);

    const rolledBack = createRelayState(auth, earlier(), () => {}, () => {});
    expect(boardOf(rolledBack.read()).archive).toBeUndefined();
    await rolledBack.mutate(draft => { boardOf(draft).items[0]!.title = 'Changed by the earlier Relay'; });
    expect(archiveFile).toEqual(archived);

    const after = createRelayState(auth, current(), () => {}, () => {});
    expect(boardOf(after.read()).archive!.map(entry => entry.key)).toEqual([1, 2, 5]);
    expect(boardOf(after.read()).items[0]!.title).toBe('Changed by the earlier Relay');
  });
});
