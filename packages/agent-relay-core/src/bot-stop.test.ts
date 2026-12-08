import { describe, expect, it } from 'vitest';
import { parseTaskInputs, type WindowGroup } from '@orchardworks/agent-remote-protocol';
import { TeamBroker } from './teams.js';
import { committed, detached } from './drafts.js';
import type { SavedTeam } from './team-delivery.js';
import { staffLine } from './bot-stop.js';

// Stop everything (coordination gaps design 1), through the broker's real Teams. Chief leads Tracker; Scribe stands apart. The Hosts are stubs.
const ids = { chief: 'b_' + '1'.repeat(32), tracker: 'b_' + '2'.repeat(32), scribe: 'b_' + '3'.repeat(32) };
const group = () => ({ window: { id: 'g', title: 'g', revision: 1, views: ['chief', 'tracker', 'scribe'].map(id => ({ id, placement: 'primary', binding: { hostId: 'mac', providerId: 'claude', nativeSessionId: id, title: id } })) },
  bots: { rank: 'm', members: { chief: { botId: ids.chief, name: 'Chief' }, tracker: { botId: ids.tracker, name: 'Tracker', chief: ids.chief }, scribe: { botId: ids.scribe, name: 'Scribe' } } } }) as unknown as WindowGroup;

async function fixture() {
  let state: SavedTeam[] = [], now = 1_000_000, workers = 0;
  const broker = new TeamBroker({
    resolveSession: (hostId, providerId, nativeSessionId) => ({ controllerId: hostId, providerId, nativeSessionId }),
    read: () => state, now: () => ++now, assertHost: () => {},
    change: async update => { let result: unknown; state = committed.produce(state, draft => { result = structuredClone(detached(update(draft))); }); return result as never; },
    createSeat: async (_, seat) => ({ ...seat.member, creation: 'ready', activity: 'idle', cwd: '/repo', ...(seat.member.nativeSessionId ? {} : { nativeSessionId: `worker-${++workers}` }) }),
    tasks: { capable: () => true, assertHost: () => {} },
    assistants: { groups: () => [group()], capable: () => true },
  });
  const as = (id: string) => ({ providerId: 'claude', nativeSessionId: id });
  const call = (action: Record<string, unknown>) => broker.hostCall('mac', action as never) as Promise<any>;
  const inbox = (id: string) => state.find(team => team.inbox?.botId === id)!;
  const subs = (owner: string) => state.filter(team => team.task && team.members[1]!.nativeSessionId === owner);
  /** Everything queued so far was taken by its session, and the sessions named are in a turn. */
  const busy = (...sessions: string[]) => { state = committed.produce(state, draft => { for (const team of draft) { for (const message of team.messages) if (message.status === 'queued') { message.status = 'accepted'; message.acceptance = 'started'; }
    for (const member of team.members) if (sessions.includes(member.nativeSessionId ?? '')) member.activity = 'busy'; if (team.task && sessions.includes(team.members[0]!.nativeSessionId ?? '')) team.task.state = 'working'; } }); };
  /** Chief's inbox exists: a first message reached it. */
  const open = () => call({ action: 'bot_message', owner: as('scribe'), operationId: 'open', to: 'Chief', text: 'Hello.', priority: 'urgent' });
  return { broker, as, call, inbox, subs, busy, open, state: () => state };
}

describe('stop everything', () => {
  it('stops the bot\'s turn, its sub-sessions\' turns and all their background work, withdraws what bots queued, and keeps the person\'s words', async () => {
    const f = await fixture(); await f.open();
    await f.call({ action: 'create_sub_session', owner: f.as('chief'), operationId: 's1', name: 'Build', prompt: 'Build it.' });
    await f.call({ action: 'create_sub_session', owner: f.as('chief'), operationId: 's2', name: 'Test', prompt: 'Test it.' });
    f.busy('chief', 'worker-1', 'worker-2');
    await f.call({ action: 'bot_message', owner: f.as('scribe'), operationId: 'm1', to: 'Chief', text: 'Notes ready.', priority: 'urgent' });
    await f.call({ action: 'send_to_sub_session', owner: f.as('chief'), sub_session_id: 'Build', message: 'Also lint.', title: 'Lint' }).catch(() => undefined);
    const result = await f.broker.chainAction({ action: 'stop_all', botId: ids.chief, reason: 'Wrong branch.' }) as { bots: Array<Record<string, unknown>> };
    expect(result.bots).toEqual([expect.objectContaining({ botId: ids.chief, turns: 1, subSessions: 2, seats: 3, messages: expect.any(Number) })]);
    expect(f.inbox(ids.chief).members[0]!.stopAll).toEqual({ at: expect.any(Number), turn: true });
    for (const sub of f.subs('chief')) {
      expect(sub.members[0]!.stopAll).toMatchObject({ turn: true });
      expect(sub.task!.state).not.toBe('ended');
      expect(sub.messages.filter(message => message.status === 'queued' && message.to === sub.members[0]!.id)).toEqual([]);
    }
    expect(f.inbox(ids.chief).messages.filter(message => message.status === 'queued' && message.text.startsWith('[Message from'))).toEqual([]);
    // The bot reads what was stopped with its next input; the line starts no turn.
    const line = f.inbox(ids.chief).messages.find(message => message.text.startsWith('[Stopped'))!;
    expect(line.ack).toBe(true);
    expect(parseTaskInputs(line.text)).toEqual([{ kind: 'stopped', by: 'the person', body: expect.stringMatching(/^1 turn, 2 sub-sessions.* · Wrong branch\.$/) }]);
    expect(f.inbox(ids.chief).inbox!.stops).toEqual([expect.objectContaining({ by: 'the person', reason: 'Wrong branch.', requested: expect.objectContaining({ turns: 1, subSessions: 2, seats: 3 }), confirmed: { seats: 0, turns: 0, tasks: 0 } })]);
    // Another bot is untouched.
    expect(f.inbox(ids.scribe)?.members[0]!.stopAll).toBeUndefined();
  });

  it('counts what each Host confirms on the bot\'s record', async () => {
    const f = await fixture(); await f.open();
    await f.call({ action: 'create_sub_session', owner: f.as('chief'), operationId: 's1', name: 'Build', prompt: 'Build it.' });
    f.busy('chief', 'worker-1');
    await f.broker.chainAction({ action: 'stop_all', botId: ids.chief });
    const main = f.inbox(ids.chief), sub = f.subs('chief')[0]!;
    await f.call({ action: 'stop_report', teamId: main.id, memberId: main.members[0]!.id, at: main.members[0]!.stopAll!.at, turn: true, tasks: 1 });
    await f.call({ action: 'stop_report', teamId: sub.id, memberId: sub.members[0]!.id, at: sub.members[0]!.stopAll!.at, turn: true, tasks: 2 });
    // A report of an older stop counts nothing.
    expect(await f.call({ action: 'stop_report', teamId: sub.id, memberId: sub.members[0]!.id, at: 1, turn: true, tasks: 9 })).toEqual({ counted: false });
    expect(f.inbox(ids.chief).inbox!.stops!.at(-1)!.confirmed).toEqual({ seats: 2, turns: 2, tasks: 3 });
  });

  it('covers the staff below the bot with staff, each with its own record', async () => {
    const f = await fixture();
    await f.call({ action: 'bot_message', owner: f.as('chief'), operationId: 'h1', to: 'Tracker', text: 'Hi.', priority: 'urgent' });
    await f.call({ action: 'bot_message', owner: f.as('tracker'), operationId: 'h2', to: 'Scribe', text: 'Hi.', priority: 'urgent' });
    const result = await f.broker.chainAction({ action: 'stop_all', botId: ids.chief, staff: true }) as { bots: Array<{ botId: string }> };
    expect(result.bots.map(bot => bot.botId)).toEqual([ids.chief, ids.tracker]);
    expect(f.inbox(ids.tracker).inbox!.stops).toHaveLength(1);
    expect(f.inbox(ids.scribe).inbox!.stops).toBeUndefined();
  });

  it('lets a bot stop itself without cancelling the turn it asks in, and a bot below it, but no bot outside its chief line', async () => {
    const f = await fixture(); await f.open();
    await f.call({ action: 'create_sub_session', owner: f.as('chief'), operationId: 's1', name: 'Build', prompt: 'Build it.' });
    f.busy('chief', 'worker-1');
    const own = await f.call({ action: 'stop_all', owner: f.as('chief') });
    expect(own.bots[0]).toMatchObject({ turns: 0, subSessions: 1 });
    expect(f.inbox(ids.chief).members[0]!.stopAll).toMatchObject({ turn: false });
    expect(f.subs('chief')[0]!.members[0]!.stopAll).toMatchObject({ turn: true });
    await f.call({ action: 'bot_message', owner: f.as('chief'), operationId: 'h1', to: 'Tracker', text: 'Hi.', priority: 'urgent' });
    expect((await f.call({ action: 'stop_all', owner: f.as('chief'), bot: 'Tracker' })).bots[0]).toMatchObject({ botId: ids.tracker });
    expect(f.inbox(ids.tracker).members[0]!.stopAll).toMatchObject({ turn: true });
    await expect(f.call({ action: 'stop_all', owner: f.as('chief'), bot: 'Scribe' })).rejects.toThrow(/chief line/);
    await expect(f.call({ action: 'stop_all', owner: f.as('tracker'), bot: 'Chief' })).rejects.toThrow(/chief line/);
    await expect(f.call({ action: 'stop_all', owner: { providerId: 'claude', nativeSessionId: 'worker-1' } })).rejects.toThrow();
  });

  it('fails the bot\'s routine runs that wait or run, and pauses its sub-sessions\' goals', async () => {
    const f = await fixture();
    await f.call({ action: 'create_sub_session', owner: f.as('chief'), operationId: 's1', name: 'Build', prompt: 'Build it.' });
    await f.call({ action: 'sub_session_goal', owner: f.as('chief'), subSessionId: 'Build', op: 'set', goal: { objective: 'All tests pass.' } });
    expect(f.subs('chief')[0]!.task!.goal).toMatchObject({ status: 'active' });
    await f.call({ action: 'set_routine', owner: f.as('chief'), name: 'Check', schedule: { kind: 'every', minutes: 30 }, prompt: 'Check.' });
    await f.broker.chainAction({ action: 'routine_test', botId: ids.chief, name: 'Check' });
    expect(f.inbox(ids.chief).inbox!.routines!.find(routine => routine.name === 'Check')!.runs.at(-1)!.state).toMatch(/waiting|running/);
    const result = await f.broker.chainAction({ action: 'stop_all', botId: ids.chief }) as { bots: Array<{ runs: number }> };
    expect(result.bots[0]!.runs).toBe(1);
    expect(f.inbox(ids.chief).inbox!.routines!.find(routine => routine.name === 'Check')!.runs.at(-1)).toMatchObject({ state: 'failed', reason: 'stopped' });
    expect(f.inbox(ids.chief).inbox!.routines!.find(routine => routine.name === 'Check')!.paused).toBeUndefined();
    expect(f.subs('chief')[0]!.task!.goal).toMatchObject({ status: 'paused', want: 'paused' });
  });
});

describe('the line of bots one stop covers', () => {
  it('is the bot, then its staff depth first, at most the limit, without loops', () => {
    const directory = [{ key: 'a' }, { key: 'b', chief: 'a' }, { key: 'c', chief: 'b' }, { key: 'd', chief: 'a' }, { key: 'e' }];
    expect(staffLine(directory, 'a', true, 50)).toEqual(['a', 'b', 'c', 'd']);
    expect(staffLine(directory, 'a', false, 50)).toEqual(['a']);
    expect(staffLine(directory, 'a', true, 2)).toEqual(['a', 'b']);
  });
});
