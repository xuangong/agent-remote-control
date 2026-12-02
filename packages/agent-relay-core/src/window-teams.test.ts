import { expect, it } from 'vitest';
import { createWindowView, type WorkspaceWindow } from '@orchardworks/agent-remote-protocol';
import { createRelayState, emptyRelayState } from './state.js';
import { createWindowWorkspaces } from './window-workspaces.js';

/** Team invariant: a chief and the bots it recruited, at any depth, are always in the same group. */
const auth = { origin: 'https://relay.example', issuer: 'https://gateway.example', secret: 'window-teams-test-secret-0123456789' };
const view = (id: string, nativeSessionId: string) => createWindowView(id, { hostId: 'host', providerId: 'claude', nativeSessionId, title: nativeSessionId }, 'primary');
const window = (id: string, views: ReturnType<typeof view>[]): WorkspaceWindow => ({ schemaVersion: 3, id, title: id, revision: 0, selectedPrimaryViewId: views[0]?.id ?? null, selectedViewId: views[0]?.id ?? null, views });

async function fixture() {
  const state = createRelayState(auth, { initial: emptyRelayState(auth), async commit() {} }, () => {}, () => {});
  const service = createWindowWorkspaces(state, () => true, () => 1_000);
  const me = { subject: 'me' };
  const create = (id: string, names: Record<string, string>, rank: string) => service.create(me, { operationId: `create-${id}`, issuedAt: 1_000,
    window: window(id, Object.keys(names).map(viewId => view(viewId, `${id}-${viewId}`))), bots: { rank, members: Object.fromEntries(Object.entries(names).map(([viewId, name]) => [viewId, { name }])) } });
  const groups = () => service.list(me).groups;
  const viewsOf = (id: string) => groups().find(group => group.window.id === id)?.window.views.map(item => item.id).sort();
  const botId = (id: string, viewId: string) => groups().find(group => group.window.id === id)!.bots!.members[viewId]!.botId!;
  const revision = (id: string) => service.inspect(me, id).window.revision;
  const transfer = (source: string, target: string, viewId: string) => service.transfer(me, source, { operationId: `move-${source}-${target}-${viewId}`, issuedAt: 1_000,
    baseRevision: revision(source), target, targetRevision: revision(target), viewId });
  return { service, me, create, groups, viewsOf, botId, revision, transfer };
}

/** Group a holds Atlas, who recruited Scout, who recruited Probe; Atlas also has a second staff bot, Tally. Group b holds Other. */
async function team() {
  const f = await fixture();
  await f.create('a', { atlas: 'Atlas', scout: 'Scout', probe: 'Probe', tally: 'Tally', free: 'Free' }, 'm');
  await f.create('b', { other: 'Other' }, 'n');
  await f.service.setBotChief(f.me, f.botId('a', 'scout'), f.botId('a', 'atlas'));
  await f.service.setBotChief(f.me, f.botId('a', 'probe'), f.botId('a', 'scout'));
  await f.service.setBotChief(f.me, f.botId('a', 'tally'), f.botId('a', 'atlas'));
  return f;
}

it('moves a chief with its whole team, at any depth, and leaves the others where they are', async () => {
  const f = await team();
  const ids = ['atlas', 'scout', 'probe', 'tally'].map(viewId => f.botId('a', viewId));
  const outcome = await f.transfer('a', 'b', 'atlas');
  expect(outcome.result.status).toBe('committed');
  expect(f.viewsOf('b')).toEqual(['atlas', 'other', 'probe', 'scout', 'tally']);
  expect(f.viewsOf('a')).toEqual(['free']);
  expect(['atlas', 'scout', 'probe', 'tally'].map(viewId => f.botId('b', viewId))).toEqual(ids);
});

it('refuses to move one staff bot on its own, says whose team it is on, and changes nothing', async () => {
  const f = await team();
  const before = [f.revision('a'), f.revision('b')];
  const outcome = await f.transfer('a', 'b', 'scout');
  expect(outcome.result).toMatchObject({ status: 'rejected', code: 'team_member_moves_with_chief' });
  expect(outcome.result.message).toContain('Scout');
  expect(outcome.result.message).toContain('Atlas');
  expect(f.viewsOf('a')).toEqual(['atlas', 'free', 'probe', 'scout', 'tally']);
  expect([f.revision('a'), f.revision('b')]).toEqual(before);
});

it('moves a bot into its chief\'s group when it is made staff of a chief elsewhere, with its own team, and removes the group it empties', async () => {
  const f = await team();
  await f.service.setBotChief(f.me, f.botId('a', 'free'), f.botId('b', 'other'));
  expect(f.viewsOf('b')).toEqual(['free', 'other']);
  // Atlas's team follows Atlas when Atlas becomes staff of Other.
  await f.service.setBotChief(f.me, f.botId('a', 'atlas'), f.botId('b', 'other'));
  expect(f.viewsOf('b')).toEqual(['atlas', 'free', 'other', 'probe', 'scout', 'tally']);
  expect(f.viewsOf('a')).toBeUndefined();
});

it('refuses a chief that is on the bot\'s own team', async () => {
  const f = await team();
  await expect(f.service.setBotChief(f.me, f.botId('a', 'atlas'), f.botId('a', 'probe'))).rejects.toThrow('own team');
  await expect(f.service.setBotChief(f.me, f.botId('a', 'atlas'), f.botId('a', 'atlas'))).rejects.toThrow('own team');
});
