// @vitest-environment node
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createRelayState, migrateLegacyNodeState, validateRelayState, type HostedRelayState, type RelayStateStore } from '@orchardworks/agent-relay-core';
import { buildCompleteRelayState } from '@orchardworks/agent-relay-core/testing';
import { boardArchiveFile, commitWithArchives, openBoardArchiveFile } from './board-archive-file.js';
import { openGatewayState } from './gateway-state.js';

// The board archives of a Node Relay across a rollback, on real files: this build, then a Relay without archives, then this build again.
const auth = { origin: 'https://relay.example', issuer: 'https://gateway.example', secret: 'board-archive-file-secret-0123456789' };
const botId = 'b_' + '1'.repeat(32), NOW = 1_000_000;
const directories: string[] = [];
afterEach(async () => { for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true }); });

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

/** The Relay of this build on the state file, wired as `gateway-relay.ts` wires it. */
function current(stateFile: string) {
  const state = openGatewayState(stateFile, auth.secret, 'scope'), archives = openBoardArchiveFile(stateFile, auth);
  const store: RelayStateStore = { initial: state.initial === undefined ? undefined : migrateLegacyNodeState(state.initial, auth), boardArchives: { initial: archives.initial },
    commit: (value, next) => commitWithArchives(state, archives, value, next) };
  return { relay: createRelayState(auth, store, () => {}, () => {}), close: () => { state.close(); archives.close(); } };
}
/** A Relay without archives on the same state file: it reads and rewrites the state alone. */
function earlier(stateFile: string) {
  const state = openGatewayState(stateFile, auth.secret, 'scope');
  const store: RelayStateStore = { initial: migrateLegacyNodeState(state.initial, auth), commit: value => state.commit(value) };
  return { relay: createRelayState(auth, store, () => {}, () => {}), close: () => state.close() };
}

it('keeps the archives in their own file, which a Relay without archives leaves alone when it rewrites the state, and loads them back', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'arc-board-archives-')); directories.push(directory);
  const stateFile = join(directory, 'state.json');

  const first = current(stateFile);
  await first.relay.mutate(draft => { Object.assign(draft, structuredClone(stateWithBoard())); });
  first.close();
  expect(await readFile(stateFile, 'utf8')).not.toContain('Shipped');
  const archived = await readFile(boardArchiveFile(stateFile), 'utf8');
  expect(archived).toContain('Shipped');

  const rolledBack = earlier(stateFile);
  expect(board(rolledBack.relay.read()).archive).toBeUndefined();
  await rolledBack.relay.mutate(draft => { board(draft).items[0]!.title = 'Changed by the earlier Relay'; });
  rolledBack.close();
  expect(await readFile(boardArchiveFile(stateFile), 'utf8')).toBe(archived);

  const again = current(stateFile);
  expect(board(again.relay.read()).archive).toEqual([{ key: 1, title: 'Shipped', status: 'done', result: 'Done.', closedAt: NOW }]);
  expect(board(again.relay.read()).items[0]!.title).toBe('Changed by the earlier Relay');
  // A commit that leaves the archives as they are does not write their file.
  await again.relay.mutate(draft => { board(draft).items[0]!.title = 'Changed again'; });
  expect(await readFile(boardArchiveFile(stateFile), 'utf8')).toBe(archived);
  again.close();
});
