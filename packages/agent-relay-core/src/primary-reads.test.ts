import { describe, expect, it } from 'vitest';
import type { WindowGroup } from '@orchardworks/agent-remote-protocol';
import { TeamBroker } from './teams.js';
import type { SavedTeam } from './team-delivery.js';
import { committed, detached } from './drafts.js';

// What the person's primary bot reads of every bot, read only, and what any other bot is still refused. Groups and Hosts are stubs; the
// broker, boards, routines, sub-sessions and the unattended ledger are real, and the clock is injected.
const ids = { chief: 'b_' + '1'.repeat(32), tracker: 'b_' + '2'.repeat(32), scribe: 'b_' + '3'.repeat(32), loner: 'b_' + '4'.repeat(32) };
const DAY = 24 * 60 * 60_000;
const group = () => ({ window: { id: 'g', title: 'g', revision: 1, views: [['v1', 'chief'], ['v2', 'tracker'], ['v3', 'scribe'], ['v4', 'loner']].map(([id, nativeSessionId]) => ({ id, placement: 'primary',
  binding: { hostId: 'mac', providerId: 'claude', nativeSessionId, title: nativeSessionId } })) },
  bots: { rank: 'm', members: { v1: { botId: ids.chief, name: 'Chief', primary: true }, v2: { botId: ids.tracker, name: 'Tracker' }, v3: { botId: ids.scribe, name: 'Scribe', chief: ids.tracker }, v4: { botId: ids.loner, name: 'Loner' } } } }) as unknown as WindowGroup;

function fixture() {
  let state: SavedTeam[] = [], now = 1_000_000_000_000, workers = 0;
  const broker = new TeamBroker({
    resolveSession: (hostId, providerId, nativeSessionId) => ({ controllerId: hostId, providerId, nativeSessionId }),
    read: () => state, now: () => now, assertHost: () => {},
    change: async update => { let result: unknown; state = committed.produce(state, draft => { result = structuredClone(detached(update(draft))); }); return result as never; },
    createSeat: async (_, seat) => ({ ...seat.member, creation: 'ready', activity: 'idle', cwd: '/repo', ...(seat.member.nativeSessionId ? {} : { nativeSessionId: `worker-${++workers}` }) }),
    tasks: { capable: () => true, assertHost: () => {} },
    assistants: { groups: () => [group()], capable: () => true },
  });
  const as = (nativeSessionId: string) => ({ providerId: 'claude', nativeSessionId });
  const call = (who: string, action: Record<string, unknown>) => broker.hostCall('mac', { ...action, owner: as(who) } as never) as Promise<any>;
  return { broker, call, state: () => state, advance: (ms: number) => { now += ms; } };
}
const used = (f: ReturnType<typeof fixture>, bot: string, usd: number, tokens: number) => f.broker.unattended.record(bot, { usd, tokens, flags: [] });

describe('the primary bot reads every bot\'s board', () => {
  it('reads the board of a bot that is not its staff, read only, and changes nothing', async () => {
    const f = fixture();
    await f.call('loner', { action: 'update_board', items: [{ title: 'Water the plants' }] });
    const before = JSON.stringify(f.state());
    expect(await f.call('chief', { action: 'board', bot: 'Loner' })).toMatchObject({ bot: 'Loner', readOnly: true, items: [expect.objectContaining({ title: 'Water the plants' })] });
    expect(await f.call('chief', { action: 'board', bot: ids.loner, item: 1 })).toMatchObject({ item: expect.objectContaining({ title: 'Water the plants' }), readOnly: true });
    expect(JSON.stringify(f.state())).toBe(before);
  });

  it('refuses another bot\'s work log to the primary bot, and any board outside its scope to a bot that is not primary', async () => {
    const f = fixture();
    await f.call('chief', { action: 'update_board', items: [{ title: 'Brief the person' }] });
    await expect(f.call('chief', { action: 'board', bot: 'Loner', workLog: true })).rejects.toThrow('your own work log');
    await expect(f.call('tracker', { action: 'board', bot: 'Chief' })).rejects.toThrow('your own standing staff');
    await expect(f.call('tracker', { action: 'board', bot: 'Loner' })).rejects.toThrow('your own standing staff');
    // Its own staff stays readable, as before.
    expect(await f.call('tracker', { action: 'board', bot: 'Scribe' })).toMatchObject({ bot: 'Scribe', readOnly: true });
  });
});

describe('the primary bot reads every bot\'s routines and goals', () => {
  it('lists the routines of any bot with their runs, and refuses it to a bot that is not primary', async () => {
    const f = fixture();
    await f.call('loner', { action: 'set_routine', name: 'Water', schedule: { kind: 'every', minutes: 30 } });
    const before = JSON.stringify(f.state());
    const read = await f.call('chief', { action: 'list_routines', bot: 'Loner' });
    expect(read).toMatchObject({ bot: 'Loner', readOnly: true, routines: [expect.objectContaining({ name: 'Water', dueAt: expect.any(Number) })] });
    expect(JSON.stringify(f.state())).toBe(before);
    expect((await f.call('chief', { action: 'list_routines' })).routines).toEqual([]);
    await expect(f.call('tracker', { action: 'list_routines', bot: 'Loner' })).rejects.toThrow('primary bot');
    await expect(f.call('tracker', { action: 'list_routines', bot: 'Scribe' })).rejects.toThrow('primary bot');
    expect(await f.call('tracker', { action: 'list_routines', bot: 'Tracker' })).toMatchObject({ routines: [] });
  });

  it('shows the sub-sessions of any bot with how each stands, to the primary bot only', async () => {
    const f = fixture();
    await f.call('loner', { action: 'create_sub_session', operationId: 'op', name: 'Gardener', prompt: 'Water them.' });
    const read = await f.call('chief', { action: 'get_sub_session_status', bot: 'Loner' });
    expect(read).toMatchObject({ bot: 'Loner', readOnly: true, sub_sessions: [expect.objectContaining({ name: 'Gardener' })] });
    expect((await f.call('chief', { action: 'get_sub_session_status' })).sub_sessions).toEqual([]);
    await expect(f.call('tracker', { action: 'get_sub_session_status', bot: 'Loner' })).rejects.toThrow('primary bot');
  });
});

describe('how long the person waits for a bot\'s first word', () => {
  const turn = (f: ReturnType<typeof fixture>, who: string, index: number, extra: Record<string, unknown>) =>
    f.call(who, { action: 'chain_turn', cause: { kind: 'person', messageId: `u${index}` }, tokens: 10, ...extra });

  it('keeps the waits of the turns the person started, gives the bot its median, p90 and last in seconds, and the details the same in milliseconds', async () => {
    const f = fixture();
    expect((await f.call('tracker', { action: 'read_usage' })).bots[0]).not.toHaveProperty('first_reply');
    expect(f.broker.firstReply(ids.tracker)).toBeUndefined();
    for (const [index, ms] of [2000, 3000, 9000, 4000].entries()) await turn(f, 'tracker', index, { firstReplyMs: ms });
    // A turn without a measured wait (the bot wrote nothing, or input the Relay framed started it) adds nothing.
    await turn(f, 'tracker', 9, {});
    await f.call('tracker', { action: 'chain_turn', cause: { kind: 'framed' }, tokens: 1, firstReplyMs: 60_000 });
    expect(f.broker.firstReply(ids.tracker)).toEqual({ medianMs: 3000, p90Ms: 9000, lastMs: 4000, turns: 4 });
    expect((await f.call('tracker', { action: 'read_usage' })).bots[0].first_reply).toEqual({ median_s: 3, p90_s: 9, last_s: 4, turns: 4 });
    expect(f.broker.firstReply(ids.scribe)).toBeUndefined();
  });
});

describe('read_usage', () => {
  it('gives a bot its own usage of today and of the month, in ≈$ and tokens, with the caps and the provider windows', async () => {
    const f = fixture();
    await used(f, ids.tracker, 0.5, 1000);
    await used(f, ids.scribe, 2, 9000);
    f.advance(DAY);
    await used(f, ids.tracker, 0.25, 400);
    await f.broker.unattended.patch({ budget: { perDay: 5 }, bots: { [ids.tracker]: { budget: { perMonth: 20 } } } });
    await f.broker.unattended.setLimit('mac/claude', 1_000_000_000_000 + 2 * DAY);
    const usage = await f.call('tracker', { action: 'read_usage' });
    expect(usage).toMatchObject({ bots: [{ id: ids.tracker, name: 'Tracker', today: { usd_estimate: 0.25, tokens: 400 }, month: { usd_estimate: 0.75, tokens: 1400 }, caps: { per_month_usd: 20 } }],
      account_caps: { per_day_usd: 5 }, provider_limits: [{ provider: 'mac/claude' }] });
    expect(usage.bots).toHaveLength(1);
    expect(usage.account).toBeUndefined();
  });

  it('gives the primary bot every bot\'s usage and the account total, or one bot\'s by name', async () => {
    const f = fixture();
    await used(f, ids.tracker, 0.5, 1000);
    await used(f, ids.scribe, 2, 9000);
    const all = await f.call('chief', { action: 'read_usage', bot: 'all' });
    expect(all.account).toMatchObject({ today: { usd_estimate: 2.5, tokens: 10_000 }, month: { usd_estimate: 2.5 } });
    expect(all.bots.map((bot: { name: string }) => bot.name).sort()).toEqual(['Chief', 'Loner', 'Scribe', 'Tracker']);
    expect(all.bots.find((bot: { name: string }) => bot.name === 'Scribe')).toMatchObject({ today: { usd_estimate: 2, tokens: 9000 } });
    expect(all.bots.find((bot: { name: string }) => bot.name === 'Loner')).toMatchObject({ today: { usd_estimate: 0, runs: 0 } });
    expect((await f.call('chief', { action: 'read_usage', bot: 'Scribe' })).bots).toMatchObject([{ name: 'Scribe', today: { usd_estimate: 2 } }]);
  });

  it('refuses another bot\'s usage, and all of it, to a bot that is not primary, and keeps what it reads', async () => {
    const f = fixture();
    await used(f, ids.scribe, 2, 9000);
    const before = JSON.stringify(f.state());
    await expect(f.call('tracker', { action: 'read_usage', bot: 'Scribe' })).rejects.toThrow('primary bot');
    await expect(f.call('tracker', { action: 'read_usage', bot: 'all' })).rejects.toThrow('primary bot');
    expect(await f.call('tracker', { action: 'read_usage', bot: 'Tracker' })).toMatchObject({ bots: [{ name: 'Tracker' }] });
    await f.call('chief', { action: 'read_usage', bot: 'all' });
    expect(JSON.stringify(f.state())).toBe(before);
    expect(f.broker.unattended.view().month.usd).toBe(2);
  });
});
