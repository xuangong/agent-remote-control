import { describe, expect, it } from 'vitest';
import type { WindowGroup } from '@orchardworks/agent-remote-protocol';
import { TeamBroker } from './teams.js';
import { committed, detached } from './drafts.js';
import { validSavedTeam, stripPrivateTeamEvidence, type SavedTeam } from './team-delivery.js';
import { BotChains, memoryChains } from './chains.js';
import { folderCovers, SUB_SESSION_APPROVAL_LIMIT } from './sub-session-approvals.js';

// A sub-session's standing approvals: the person's "this chain, this folder" choice made in a sub-session holds for that sub-session
// across the chains its turns belong to. The groups and Host are stubs; the broker, its Teams, deliveries and chains are real.
const ids = { chief: 'b_' + '1'.repeat(32) };
const group = () => ({ window: { id: 'g', title: 'g', revision: 1, views: [{ id: 'v1', placement: 'primary',
  binding: { hostId: 'mac', providerId: 'claude', nativeSessionId: 'chief', title: 'chief' } }] },
  bots: { rank: 'm', members: { v1: { botId: ids.chief, name: 'Chief' } } } }) as unknown as WindowGroup;

function fixture() {
  let state: SavedTeam[] = [], now = 1_000;
  const broker = new TeamBroker({
    resolveSession: (hostId, providerId, nativeSessionId) => ({ controllerId: hostId, providerId, nativeSessionId }),
    read: () => state, now: () => ++now, assertHost: () => {},
    change: async update => { let result: unknown; state = committed.produce(state, draft => { result = structuredClone(detached(update(draft))); }); return result as never; },
    createSeat: async (_, seat) => ({ ...seat.member, creation: 'ready', activity: 'idle', cwd: '/repo/wt', nativeSessionId: seat.member.nativeSessionId ?? 'worker' }),
    tasks: { capable: () => true, assertHost: () => {} },
    assistants: { groups: () => [group()], capable: () => true },
  });
  const as = (nativeSessionId: string) => ({ providerId: 'claude', nativeSessionId });
  const sub = () => state.find(team => team.task)!;
  /** The Host hands the worker its queued input, as its Controller does between turns. */
  const deliver = async () => {
    const team = sub(), worker = team.members[0]!;
    for (const message of team.messages.filter(item => item.to === worker.id && item.status === 'queued'))
      await broker.hostCall('mac', { action: 'claim', teamId: team.id, memberId: worker.id, messageId: message.id, expectedNativeSessionId: 'worker' });
  };
  const ask = (cwd: string, grant?: true) => broker.hostCall('mac', { action: 'chain_approval', owner: as('worker'), cause: { kind: 'framed' }, cwd, ...(grant ? { grant } : {}) });
  const start = async () => {
    const created = await broker.hostCall('mac', { action: 'create_sub_session', owner: as('chief'), cause: { kind: 'person', messageId: 'u1' }, operationId: 'op', name: 'Fix', prompt: 'Fix it.' } as never) as { sub_session_id: string };
    await deliver();
    return created.sub_session_id;
  };
  /** The bot hands the sub-session more work, on a new input of the person: a new chain. */
  const more = async (id: string, n: number) => {
    await broker.hostCall('mac', { action: 'send_to_sub_session', owner: as('chief'), cause: { kind: 'person', messageId: `u${n + 1}` }, subSessionId: id, operationId: `more-${n}`, text: `Step ${n}.`, title: `Step ${n}` } as never);
    await deliver();
  };
  const chainOf = () => broker.chains.known(state, { hostId: 'mac', ...as('worker') }, { kind: 'framed' })!.id;
  return { broker, ask, start, more, sub, chainOf, state: () => state };
}

describe('folder containment', () => {
  it.each([
    ['/a/b', '/a/b', true], ['/a/b', '/a/b/c', true], ['/a/b/', '/a/b/c/d', true], ['/a/b', '/a/bc', false], ['/a/b', '/a', false],
    ['/a/b', '/a/b/../c', false], ['/a/./b', '/a/b/c', true], ['/', '/x', true], ['C:\\work\\repo', 'C:\\work\\repo\\pkg', true], ['C:\\work\\repo', 'C:\\work\\repo2', false],
  ])('a folder %s covers %s: %s', (folder, cwd, covered) => { expect(folderCovers(folder, cwd)).toBe(covered); });

  it('lets a chain\'s approval of a folder cover its subfolders, and not a sibling that shares its prefix', async () => {
    const chains = new BotChains(memoryChains(), () => 1, () => false), start = { cause: 'person' as const, bot: ids.chief }, id = 'c_' + '1'.repeat(16);
    await chains.approve(id, start, '/repo');
    expect(await chains.covers(id, ids.chief, '/repo/packages/a')).toBe(true);
    expect(await chains.covers(id, ids.chief, '/repository')).toBe(false);
    expect(chains.list()[0]!.approvals).toEqual([{ cwd: '/repo', at: 1, applied: 1 }]);
    // A folder already covered is not added again.
    await chains.approve(id, start, '/repo/packages');
    expect(chains.list()[0]!.approvals).toHaveLength(1);
  });
});

describe('standing approvals of a sub-session', () => {
  it('holds across the chains of the sub-session\'s later turns, in that folder and below it, and counts each use', async () => {
    const f = fixture(), id = await f.start(), first = f.chainOf();
    expect(await f.ask('/repo/wt', true)).toEqual({ chain: first });
    expect(f.sub().subSessionApprovals).toEqual([{ cwd: '/repo/wt', chain: first, at: expect.any(Number), applied: 0 }]);
    await f.more(id, 1);
    expect(f.chainOf()).not.toBe(first);
    expect(await f.ask('/repo/wt')).toEqual({ allowed: true });
    expect(await f.ask('/repo/wt/packages/a')).toEqual({ allowed: true });
    expect(await f.ask('/repo/wt2')).toEqual({ allowed: false });
    expect(f.sub().subSessionApprovals![0]!.applied).toBe(2);
    // Private to the Relay: valid when saved, never in what clients see.
    expect(validSavedTeam(f.sub())).toBe(true);
    expect(stripPrivateTeamEvidence(f.sub())).not.toHaveProperty('subSessionApprovals');
  });

  it('keeps at most the limit of folders, refusing one more without effect', async () => {
    const f = fixture(), id = await f.start();
    for (let n = 0; n < SUB_SESSION_APPROVAL_LIMIT; n++) {
      // Half in another chain, so the chain's own limit is not what holds.
      if (n === SUB_SESSION_APPROVAL_LIMIT / 2) await f.more(id, n);
      expect(await f.ask(`/repo/wt${n}`, true)).toEqual({ chain: expect.any(String) });
    }
    expect(await f.ask('/repo/one-more', true)).toEqual({ refused: { code: 'chain_approval_limit', reason: expect.stringContaining('sub-session') } });
    expect(f.sub().subSessionApprovals).toHaveLength(SUB_SESSION_APPROVAL_LIMIT);
    expect(await f.ask('/repo/one-more')).toEqual({ allowed: false });
  });

  it('ends when the person revokes the approval in its chain, and when the sub-session ends', async () => {
    const f = fixture(), id = await f.start(), first = f.chainOf();
    await f.ask('/repo/wt', true);
    await f.ask('/repo/other', true);
    await f.more(id, 1);
    await f.broker.chainAction({ action: 'revoke_approval', chainId: first, cwd: '/repo/wt' });
    expect(await f.ask('/repo/wt')).toEqual({ allowed: false });
    expect(await f.ask('/repo/other')).toEqual({ allowed: true });
    await f.broker.hostCall('mac', { action: 'stop_sub_session', owner: { providerId: 'claude', nativeSessionId: 'chief' }, subSessionId: id } as never);
    expect(await f.ask('/repo/other')).toEqual({ allowed: false });
    expect(f.sub().subSessionApprovals).toBeUndefined();
  });

  it('answers nothing in a chain the person stopped', async () => {
    const f = fixture(), id = await f.start();
    await f.ask('/repo/wt', true);
    await f.more(id, 1);
    await f.broker.chainAction({ action: 'stop', chainId: f.chainOf() });
    expect(await f.ask('/repo/wt')).toEqual({ allowed: false });
    expect(f.sub().subSessionApprovals![0]!.applied).toBe(0);
  });

  it('is not recorded for a bot\'s own session', async () => {
    const f = fixture();
    await f.start();
    await f.broker.hostCall('mac', { action: 'chain_approval', owner: { providerId: 'claude', nativeSessionId: 'chief' }, cause: { kind: 'person', messageId: 'u1' }, cwd: '/repo', grant: true });
    expect(f.sub().subSessionApprovals).toBeUndefined();
  });
});
