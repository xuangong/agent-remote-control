import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { TASK_BRIEF_LIMIT, parseTaskInputs, type WindowGroup } from '@orchardworks/agent-remote-protocol';
import { TeamBroker } from './teams.js';
import { ROUTINE_RUN_TIMEOUT_MS } from './routines.js';
import type { SavedTeam } from './team-delivery.js';
import { committed, detached } from './drafts.js';

// The work routine is a heartbeat the Relay answers itself: it looks at the board, the sub-sessions and the messages first, and wakes anything only on a signal.
// Hosts and groups are stubs; the broker, its timers, inboxes, routines, tasks and the unattended ledger are real.
const MIN = 60_000;
const ids = { chief: 'b_' + '1'.repeat(32), tracker: 'b_' + '2'.repeat(32) };
const group = () => ({ window: { id: 'g', title: 'g', revision: 1, views: [['v1', 'chief'], ['v2', 'tracker']].map(([id, nativeSessionId]) => ({ id, placement: 'primary',
  binding: { hostId: 'mac', providerId: 'claude', nativeSessionId, title: nativeSessionId } })) },
  bots: { rank: 'm', members: { v1: { botId: ids.chief, name: 'Chief', mission: 'Lead.' }, v2: { botId: ids.tracker, name: 'Tracker', mission: 'Track.' } } } }) as unknown as WindowGroup;

function fixture(options: { readOnly?: boolean; models?: string[] } = {}, initial: SavedTeam[] = [], startAt = 1_000_000) {
  let state: SavedTeam[] = initial, now = startAt, workers = initial.filter(team => team.task).length;
  const timers = new Map<number, { at: number; run: () => void }>(); let next = 0;
  const scheduler = { setTimeout: (run: () => void, delayMs: number) => { timers.set(++next, { at: now + delayMs, run }); return next; }, clearTimeout: (id: unknown) => { timers.delete(id as number); } };
  const fire = async () => { for (const [id, timer] of [...timers]) if (timer.at <= now) { timers.delete(id); timer.run(); } for (let i = 0; i < 6; i++) await new Promise(resolve => setTimeout(resolve, 0)); };
  const groups = [group()];
  const broker = new TeamBroker({ scheduler,
    resolveSession: (hostId, providerId, nativeSessionId) => ({ controllerId: hostId, providerId, nativeSessionId }),
    read: () => state, now: () => now, assertHost: () => {},
    change: async update => { let result: unknown; state = committed.produce(state, draft => { result = structuredClone(detached(update(draft))); }); return result as never; },
    createSeat: async (_, seat) => ({ ...seat.member, creation: 'ready', activity: 'idle', cwd: '/repo', ...(seat.member.nativeSessionId ? {} : { nativeSessionId: `worker-${++workers}` }) }),
    tasks: { capable: () => true, assertHost: () => {}, readOnly: () => options.readOnly !== false },
    assistants: { groups: () => groups, capable: () => true, models: async () => 'models' in options ? options.models : ['claude-haiku-4-5'] },
  });
  const as = (nativeSessionId: string) => ({ providerId: state.find(team => team.members[0]?.nativeSessionId === nativeSessionId)?.members[0]?.providerId ?? 'claude', nativeSessionId });
  const inbox = () => state.find(team => team.inbox?.botId === ids.chief)!;
  const work = () => inbox().inbox!.routines!.find(routine => routine.work)!;
  const triages = () => state.filter(team => team.task?.triage);
  const subs = () => state.filter(team => team.task);
  const wakes = () => inbox().messages.filter(message => message.status === 'queued').flatMap(message => parseTaskInputs(message.text) ?? []).filter(input => input.kind === 'routine' && input.name === 'work');
  /** The bot read everything queued for it. */
  const read = () => { state = committed.produce(state, draft => { for (const team of draft) if (team.inbox?.botId === ids.chief) for (const message of team.messages) { message.status = 'accepted'; message.acceptance = 'handled'; if (message.chain) team.members[0]!.chain = { id: message.chain, at: now }; } }); };
  const settleSubs = () => { state = committed.produce(state, draft => { for (const team of draft) if (team.task) for (const message of team.messages) if (message.status === 'queued') { message.status = 'accepted'; message.acceptance = 'started'; } }); };
  /** A board write; the bot has read what the Relay queued for it (its standing instructions) by the time the check comes. */
  const board = async (items: Array<Record<string, unknown>>) => { const result = await broker.hostCall('mac', { action: 'update_board', owner: as('chief'), items } as never); read(); return result; };
  // Stored items from before owner follow-up keep the ordinary stale-item checks.
  const legacyBoard = async (items: Array<Record<string, unknown>>) => {
    await board(items);
    state = committed.produce(state, draft => {
      const box = draft.find(t => t.inbox?.botId === ids.chief)!.inbox!;
      for (const item of box.board!.items) delete item.followUp;
    });
  };
  const queued = () => inbox().messages.filter(message => message.status === 'queued');
  const advance = (ms: number) => { now += ms; };
  const tick = async (ms: number) => { advance(ms); await fire(); };
  const wake = (reason: string) => broker.hostCall('mac', { action: 'wake_main', owner: as(triages().at(-1)!.members[0]!.nativeSessionId!), reason } as never) as Promise<{ woke: boolean }>;
  const endTriage = (usage?: Record<string, number | string>, tokens = 0) => { const team = triages().at(-1)!; return broker.hostCall('mac', { action: 'sub_turn_end', teamId: team.id, memberId: team.members[0]!.id, outcome: 'finished', text: 'Waiting is right.', ...(usage ? { usage, tokens } : {}) } as never); };
  // Simulate restoring an older Relay snapshot with a rejected receipt but no notification.
  const loseNotice = () => { state = committed.produce(state, draft => {
    const team = draft.find(t => t.task)!;
    team.messages = [];
    team.task!.state = 'working';
    const inbox = draft.find(t => t.inbox)!.inbox!;
    inbox.routines = inbox.routines!.filter(r => r.id !== 'delegations');
  }); };
  return { legacyBoard, loseNotice, broker, as, inbox, queued, work, triages, subs, wakes, read, settleSubs, board, advance, tick, wake, endTriage, fire, state: () => state, now: () => now, groups,
    act: (action: Record<string, unknown>) => broker.chainAction(action as never) as Promise<any> };
}
/** A board with one item that waits (never a stale-item signal) or one that works (a stale-item signal once the interval passes without an update). */
const waiting = [{ title: 'Release notes', status: 'waiting', followUp: 'hold' }];
const working = [{ title: 'Release notes', status: 'working' }];

describe('a check that finds no signal', () => {
  it('is a skipped run: nothing is queued for the bot, no sub-session starts, no run is counted for the account, and the interval grows', async () => {
    const f = fixture(); await f.board(waiting);
    expect(f.work().schedule).toEqual({ kind: 'quiet', minutes: 30 });
    await f.tick(30 * MIN);
    expect(f.work().runs).toEqual([expect.objectContaining({ n: 1, state: 'skipped', outcome: 'skipped', reason: 'no signal' })]);
    expect(f.queued()).toEqual([]);
    expect(f.subs()).toEqual([]);
    expect(f.broker.chains.list()).toEqual([]);
    expect(f.broker.unattended.usageOf(ids.chief).today).toMatchObject({ runs: 0, usd: 0, tokens: 0 });
    expect(f.work().schedule).toEqual({ kind: 'quiet', minutes: 60 });
  });
  it('backs off 30, 60, 120 while every open item waits, and stays at 120', async () => {
    const f = fixture(); await f.board(waiting);
    const gaps: number[] = [];
    for (let run = 0; run < 5; run++) { const minutes = (f.work().schedule as { minutes: number }).minutes; gaps.push(minutes); await f.tick(minutes * MIN); }
    expect(gaps).toEqual([30, 60, 120, 120, 120]);
    expect(f.work().runs).toHaveLength(5);
  });
  it('backs off 5, 10, 20, 40, 80, 120 after a wake the bot did not answer with a board change', async () => {
    const f = fixture({ readOnly: false }); await f.legacyBoard(working);
    await f.tick(5 * MIN); f.read();
    await f.broker.hostCall('mac', { action: 'chain_turn', owner: f.as('chief'), cause: { kind: 'framed' }, tokens: 10 } as never);
    const gaps: number[] = [];
    for (let run = 0; run < 7; run++) { const minutes = (f.work().schedule as { minutes: number }).minutes; gaps.push(minutes); await f.tick(minutes * MIN); }
    expect(gaps).toEqual([5, 10, 20, 40, 80, 120, 120]);
    expect(f.work().runs.map(run => run.outcome)).toEqual(['woke', ...Array(7).fill('skipped')]);
  });
  it('starts over at the floor when the board changes, a message reaches the bot, or a run wakes it', async () => {
    const f = fixture(); await f.board(waiting);
    await f.tick(30 * MIN); await f.tick(60 * MIN);
    expect(f.work().schedule).toEqual({ kind: 'quiet', minutes: 120 });
    await f.board([{ key: 1, version: 1, brief: 'Also the changelog.' }]);
    expect(f.work()).toMatchObject({ schedule: { minutes: 30 }, beat: { step: 0 }, dueAt: f.now() + 30 * MIN });
    await f.tick(30 * MIN);
    expect(f.work().schedule).toEqual({ kind: 'quiet', minutes: 60 });
    await f.broker.hostCall('mac', { action: 'bot_message', owner: f.as('tracker'), operationId: 'm1', to: 'Chief', text: 'Build is green.' });
    expect(f.work()).toMatchObject({ schedule: { minutes: 30 }, beat: { step: 0 } });
  });
  it('treats a board write that changes nothing as no change', async () => {
    const f = fixture(); await f.board(waiting);
    await f.tick(30 * MIN);
    const before = f.work().dueAt;
    await f.board([{ key: 1, version: 1 }]);
    expect(f.work().dueAt).toBe(before);
    expect(f.work().beat!.step).toBe(1);
  });
});

describe('the stale-item signal', () => {
  it('starts a triage in a read-only sub-session on the cheapest priced model, with only the board and the signal, and queues nothing for the bot', async () => {
    const f = fixture({ models: ['claude-opus-4-1', 'claude-haiku-4-5', 'mystery-model'] }); await f.legacyBoard(working);
    await f.tick(5 * MIN);
    const [team] = f.triages();
    expect(team!.members[0]).toMatchObject({ access: 'read_only', model: 'claude-haiku-4-5' });
    expect(team!.task).toMatchObject({ triage: true, state: 'working' });
    const prompt = team!.messages[0]!.text;
    expect(prompt).toContain('wake_main');
    expect(prompt).toContain("item 1 'Release notes' working, no update for 5 min");
    expect(prompt).toContain('1 · "Release notes" · working');
    expect(f.queued()).toEqual([]);
    expect(f.work().runs[0]).toMatchObject({ n: 1, state: 'running', outcome: 'triage', model: 'claude-haiku-4-5', signal: expect.stringContaining('item 1') });
    expect(f.work().schedule).toEqual({ kind: 'quiet', minutes: 10 });
  });
  it('ends silently when the triage does not call wake_main: no message and no turn reach the bot, and the run stays a triage', async () => {
    const f = fixture(); await f.legacyBoard(working);
    await f.tick(5 * MIN); await f.endTriage();
    expect(f.queued()).toEqual([]);
    expect(f.work().runs[0]).toMatchObject({ state: 'done', outcome: 'triage' });
    expect(f.triages()[0]!.task!.state).toBe('ended');
  });
  it('wakes the main session with one short message when the triage calls wake_main, once, and starts the backoff over', async () => {
    const f = fixture(); await f.legacyBoard(working);
    await f.tick(5 * MIN);
    expect(await f.wake('Nobody is on the release notes.')).toEqual({ woke: true });
    expect(await f.wake('Again.')).toEqual({ woke: false });
    const message = f.queued();
    expect(message).toHaveLength(1);
    expect(message[0]!.text.split('\n')).toHaveLength(5);
    expect(message[0]!.text).toContain('Signal: item 1 "Release notes" working');
    // The facts of the item it names, so the woken turn starts from them instead of rereading its board.
    expect(message[0]!.text).toContain('- item 1 "Release notes" · working · by you · updated 5 min ago');
    expect(message[0]!.text).toContain('Triage: Nobody is on the release notes.');
    expect(message[0]!.text).not.toContain('read your board');
    expect(message[0]!.chain).toBe(f.work().runs[0]!.chain);
    expect(f.work().runs[0]).toMatchObject({ outcome: 'woke', reason: 'Nobody is on the release notes.' });
    expect(f.work()).toMatchObject({ schedule: { minutes: 5 }, beat: { step: 0 } });
    expect(f.broker.chains.list()).toEqual([expect.objectContaining({ cause: 'routine', bot: ids.chief })]);
  });
  it('refuses a wake_main from any session that is not a triage', async () => {
    const f = fixture(); await f.legacyBoard(working);
    await expect(f.broker.hostCall('mac', { action: 'wake_main', owner: f.as('chief'), reason: 'now' } as never)).rejects.toThrow();
  });
  it('wakes the bot directly, with the short message, when the provider cannot keep a session read-only, and only on a signal', async () => {
    const f = fixture({ readOnly: false }); await f.board(waiting);
    await f.tick(30 * MIN);
    expect(f.wakes()).toEqual([]);
    expect(f.subs()).toEqual([]);
    const g = fixture({ readOnly: false }); await g.legacyBoard(working);
    await g.tick(5 * MIN);
    expect(g.subs()).toEqual([]);
    expect(g.wakes()).toEqual([expect.objectContaining({ kind: 'routine', name: 'work', detail: 'woke', quiet: true })]);
    expect(g.queued().at(-1)!.text).toContain('Signal: item 1 "Release notes" working');
    expect(g.queued().at(-1)!.text).toContain('- item 1 "Release notes" · working · by you');
    expect(g.work().runs[0]).toMatchObject({ outcome: 'woke', state: 'waiting' });
  });
});

describe('a triage whose end never arrives', () => {
  it('ends with its run: once the run fails for no result, its sub-session is no longer working', async () => {
    const f = fixture(); await f.legacyBoard(working);
    await f.tick(5 * MIN);
    expect(f.triages()[0]!.task!.state).toBe('working');
    await f.tick(ROUTINE_RUN_TIMEOUT_MS + MIN);
    expect(f.work().runs[0]).toMatchObject({ state: 'failed', reason: 'no result' });
    expect(f.triages()[0]!.task).toMatchObject({ state: 'ended', endedBy: 'chain' });
  });
  it('ends too when the board closed meanwhile and the work routine stopped checking', async () => {
    const f = fixture(); await f.legacyBoard(working);
    await f.tick(5 * MIN);
    await f.board([{ key: 1, version: 1, status: 'done', result: 'Published.' }]);
    expect(f.work().dueAt).toBeUndefined();
    await f.tick(ROUTINE_RUN_TIMEOUT_MS + MIN);
    expect(f.triages()[0]!.task!.state).toBe('ended');
  });
  it('ends when its run is no longer kept at all', async () => {
    const f = fixture(); await f.legacyBoard(working);
    await f.tick(5 * MIN);
    const saved = structuredClone(f.state());
    for (const routine of saved.find(team => team.inbox?.botId === ids.chief)!.inbox!.routines!) routine.runs = [];
    const g = fixture({}, saved);
    await g.board([{ key: 1, version: 1, brief: 'More.' }]);
    await g.tick(10 * MIN);
    expect(g.triages()[0]!.task!.state).toBe('ended');
  });
});

describe('a bot that holds the most live sub-sessions it may', () => {
  it('is still checked: the triage is the Relay\'s own session and counts for nothing against its limit, nor shows among its sub-sessions', async () => {
    const f = fixture(); await f.legacyBoard(working);
    for (let index = 0; index < 8; index++) await f.broker.hostCall('mac', { action: 'create_sub_session', owner: f.as('chief'), operationId: `s${index}`, name: `Helper ${index}`, prompt: 'Wait.' } as never);
    await expect(f.broker.hostCall('mac', { action: 'create_sub_session', owner: f.as('chief'), operationId: 's9', name: 'One more', prompt: 'Wait.' } as never)).rejects.toThrow('live sub-sessions');
    await f.tick(5 * MIN);
    expect(f.triages()).toHaveLength(1);
    expect(f.work().runs[0]).toMatchObject({ outcome: 'triage', state: 'running' });
    await expect(f.broker.hostCall('mac', { action: 'create_sub_session', owner: f.as('chief'), operationId: 's10', name: 'One more', prompt: 'Wait.' } as never)).rejects.toThrow('You already have 8 live');
  });
});

describe('an item a triage judged as needing nothing (2026-12-10: item 27 triaged seven times in three hours, runs 306-313)', () => {
  it('starts no second triage while it stays as it is, and starts one when it changes', async () => {
    const f = fixture(); await f.legacyBoard(working);
    await f.tick(5 * MIN); await f.endTriage();
    for (let check = 0; check < 4; check++) await f.tick(f.work().schedule.kind === 'quiet' ? (f.work().schedule as { minutes: number }).minutes * MIN : 5 * MIN);
    expect(f.triages()).toHaveLength(1);
    expect(f.work().runs.map(run => run.outcome)).toEqual(['triage', 'skipped', 'skipped', 'skipped', 'skipped']);
    await f.board([{ key: 1, version: 1, title: 'Release notes, again' }]);
    await f.tick(5 * MIN);
    expect(f.triages()).toHaveLength(2);
  });
  it('is judged again when its triage failed before deciding', async () => {
    const f = fixture(); await f.legacyBoard(working);
    await f.tick(5 * MIN);
    const team = f.triages().at(-1)!;
    await f.broker.hostCall('mac', { action: 'sub_turn_end', teamId: team.id, memberId: team.members[0]!.id, outcome: 'failed', text: 'The Host did not confirm.' } as never);
    expect(f.work().runs[0]).toMatchObject({ state: 'failed' });
    await f.tick(10 * MIN);
    expect(f.triages()).toHaveLength(2);
  });
});

describe('an item the bot was woken for', () => {
  it('is not a signal again while it stays as it is, and the backoff after the wake starts at the floor', async () => {
    const f = fixture({ readOnly: false }); await f.legacyBoard(working);
    await f.tick(5 * MIN);
    expect(f.work().runs[0]).toMatchObject({ outcome: 'woke' });
    f.read();
    await f.broker.hostCall('mac', { action: 'chain_turn', owner: f.as('chief'), cause: { kind: 'framed' }, tokens: 10 } as never);
    await f.tick(5 * MIN);
    expect(f.work().runs.map(run => run.outcome)).toEqual(['woke', 'skipped']);
    expect(f.work().schedule).toEqual({ kind: 'quiet', minutes: 10 });
    await f.board([{ key: 1, version: 1, status: 'open' }]);
    // The item changed and is a signal again; it comes within 30 minutes of the wake, so it waits for the window's end and wakes then (W31).
    await f.tick(5 * MIN);
    expect(f.work().runs.at(-1)).toMatchObject({ outcome: 'skipped', reason: 'held for the next wake' });
    await f.tick(20 * MIN);
    expect(f.work().runs.map(run => run.outcome)).toEqual(['woke', 'skipped', 'skipped', 'woke']);
  });
});

describe('the sub-session signal', () => {
  const finished = async (f: ReturnType<typeof fixture>) => {
    await f.board(waiting);
    await f.broker.hostCall('mac', { action: 'create_sub_session', owner: f.as('chief'), operationId: 'a', name: 'Collect logs', prompt: 'Collect them.' });
    f.settleSubs();
    const team = f.subs()[0]!;
    await f.broker.hostCall('mac', { action: 'sub_turn_end', teamId: team.id, memberId: team.members[0]!.id, outcome: 'finished', text: 'Logs saved.' });
  };
  it('starts a triage for a result the main session never took, once an interval has passed', async () => {
    const f = fixture(); await finished(f);
    await f.tick(30 * MIN);
    expect(f.triages()).toHaveLength(1);
    expect(f.work().runs[0]).toMatchObject({ outcome: 'triage', signal: expect.stringContaining('sub-session "Collect logs"') });
  });
  it('is silent once the main session took the result, and is not signalled twice', async () => {
    const f = fixture(); await finished(f);
    f.settleSubs();
    await f.tick(30 * MIN);
    expect(f.triages()).toEqual([]);
    expect(f.work().runs[0]).toMatchObject({ outcome: 'skipped' });
    const g = fixture(); await finished(g);
    await g.tick(30 * MIN); await g.endTriage();
    await g.tick(60 * MIN);
    expect(g.triages()).toHaveLength(1);
  });
});

describe('the message signal', () => {
  const asked = async (f: ReturnType<typeof fixture>) => {
    await f.board(waiting);
    await f.broker.hostCall('mac', { action: 'bot_message', owner: f.as('tracker'), operationId: 'm1', to: 'Chief', text: 'Can you review the plan?' });
    f.read();
  };
  it('starts a triage for a message another assistant sent that the bot has not answered for an interval, naming the sender', async () => {
    const f = fixture(); await asked(f);
    await f.tick(30 * MIN);
    expect(f.work().runs[0]).toMatchObject({ outcome: 'triage', signal: expect.stringContaining('message from Tracker not answered') });
  });
  it('is silent for a message the bot answered, and for a message that is still on its way to the bot', async () => {
    const f = fixture(); await asked(f);
    await f.broker.hostCall('mac', { action: 'bot_message', owner: f.as('chief'), operationId: 'r1', to: 'Tracker', replyTo: f.inbox().inbox!.recent![0]!.id, text: 'Yes.' } as never);
    await f.tick(30 * MIN);
    expect(f.triages()).toEqual([]);
    const g = fixture(); await g.board(waiting);
    await g.broker.hostCall('mac', { action: 'bot_message', owner: g.as('tracker'), operationId: 'm1', to: 'Chief', text: 'Hello?' });
    await g.tick(30 * MIN);
    expect(g.triages()).toEqual([]);
    expect(g.work().runs).toEqual([]);
  });
});

describe('a message that is settled or was signalled', () => {
  const assigned = [{ title: 'Release notes', status: 'waiting', assignee: 'Tracker' }];
  const send = (f: ReturnType<typeof fixture>, from: 'tracker' | 'chief', operationId: string, extra: Record<string, unknown>) =>
    f.broker.hostCall('mac', { action: 'bot_message', owner: f.as(from), operationId, to: from === 'tracker' ? 'Chief' : 'Tracker', text: 'About the notes.', ...extra } as never);
  it('is a signal once: after the backoff starts over, the same unanswered message signals nothing', async () => {
    const f = fixture(); await f.board(waiting);
    await send(f, 'tracker', 'm1', {}); f.read();
    await f.tick(30 * MIN);
    expect(f.work().runs[0]).toMatchObject({ outcome: 'triage' });
    expect(f.inbox().inbox!.recent![0]!.signalled).toBe(true);
    await f.endTriage(); f.settleSubs();
    await f.board([{ title: 'Another', status: 'waiting', followUp: 'hold' }]);
    await f.tick(30 * MIN);
    expect(f.work().runs.at(-1)).toMatchObject({ state: 'skipped', reason: 'no signal' });
    expect(f.triages()).toHaveLength(1);
  });
  it('is settled when a later message of the same sender about the same item was answered (the 67-minute wake of 2026-12-08)', async () => {
    const f = fixture(); await f.board(assigned);
    await send(f, 'tracker', 'm1', { item: 1 }); f.advance(10 * MIN);
    await send(f, 'tracker', 'm2', { item: 1 }); f.read();
    const later = f.inbox().inbox!.recent!.at(-1)!;
    expect(later).toMatchObject({ item: 1, root: later.id });
    await send(f, 'chief', 'r2', { replyTo: later.id });
    await f.tick(67 * MIN);
    expect(f.triages()).toEqual([]);
    expect(f.work().runs.at(-1)).toMatchObject({ reason: 'no signal' });
  });
  it('is settled when the bot writes to the sender about the same item, without reply_to; an ack settles nothing', async () => {
    const f = fixture(); await f.board(assigned);
    await send(f, 'tracker', 'm1', { item: 1 }); f.read();
    await send(f, 'chief', 'a1', { item: 1, status: 'ack' });
    expect(f.inbox().inbox!.recent![0]!.answered).toBeUndefined();
    await send(f, 'chief', 'r1', { item: 1 });
    expect(f.inbox().inbox!.recent![0]!.answered).toBe(true);
    await f.tick(30 * MIN);
    expect(f.triages()).toEqual([]);
  });
});

describe('an item whose assignee is at work', () => {
  it('is not stale while its sub-session has a turn in flight; once the sub-session has been idle for the interval, it is', async () => {
    const f = fixture(); await f.legacyBoard(working);
    await f.broker.hostCall('mac', { action: 'create_sub_session', owner: f.as('chief'), operationId: 's1', name: 'Builder', prompt: 'Build it.', trackedTaskKeys: [1] } as never);
    f.settleSubs(); f.read();
    expect(f.inbox().inbox!.board!.items[0]!.assignee).toMatch(/^s_/);
    await f.tick(5 * MIN); await f.tick(10 * MIN);
    expect(f.triages()).toEqual([]);
    const sub = f.subs().find(team => !team.task!.triage)!;
    await f.broker.hostCall('mac', { action: 'sub_turn_end', teamId: sub.id, memberId: sub.members[0]!.id, outcome: 'interrupted', text: 'Interrupted by the user' } as never);
    f.read();
    await f.tick(20 * MIN); await f.tick(40 * MIN);
    expect(f.triages().length).toBeGreaterThan(0);
  });
});

describe('what stops a check', () => {
  it('records the refusal as a skipped run, starts nothing and leaves the interval alone, while unattended work is paused', async () => {
    const f = fixture(); await f.legacyBoard(working);
    await f.act({ action: 'set_unattended', patch: { paused: true } });
    await f.tick(5 * MIN);
    expect(f.work().runs).toEqual([expect.objectContaining({ state: 'skipped', outcome: 'skipped', reason: 'paused' })]);
    expect(f.triages()).toEqual([]);
    expect(f.work().schedule).toEqual({ kind: 'quiet', minutes: 5 });
  });
});

describe('what a check costs', () => {
  it('prices a triage from its recorded usage and the price table, keeps today and the month, and counts it against the unattended budget', async () => {
    const f = fixture({ models: ['claude-haiku-4-5'] }); await f.legacyBoard(working);
    await f.tick(5 * MIN);
    // Haiku: $1 per million input tokens, $5 per million output.
    await f.endTriage({ model: 'claude-haiku-4-5', input: 20_000, output: 1_000, cacheCreation: 0, cachedInput: 0 }, 21_000);
    const run = f.work().runs[0]!;
    expect(run.usd).toBeCloseTo(0.025, 6);
    expect(run.tokens).toBe(21_000);
    const [row] = f.work().usage!;
    expect(row).toMatchObject({ tokens: 21_000, runs: 1 });
    expect(row!.usd).toBeCloseTo(0.025, 6);
    expect(f.broker.unattended.usageOf(ids.chief).today.usd).toBeCloseTo(0.025, 6);
  });
  it('counts the bot\'s turn the triage woke as the run\'s follow-on work, apart from the routine\'s tally, and a skipped check costs nothing', async () => {
    const f = fixture({ models: ['claude-haiku-4-5'] }); await f.legacyBoard(working);
    await f.tick(5 * MIN);
    await f.wake('Stalled.');
    await f.endTriage({ model: 'claude-haiku-4-5', input: 1_000_000, output: 0, cacheCreation: 0, cachedInput: 0 }, 1_000_000);
    f.read();
    await f.broker.hostCall('mac', { action: 'chain_turn', owner: f.as('chief'), cause: { kind: 'framed' }, tokens: 1_000_000, usage: { model: 'claude-haiku-4-5', input: 1_000_000, output: 0, cacheCreation: 0, cachedInput: 0 } } as never);
    expect(f.work().runs[0]!.usd).toBeCloseTo(1, 6);
    expect(f.work().runs[0]!.followOn).toMatchObject({ turns: 1, tokens: 1_000_000 });
    expect(f.work().runs[0]!.followOn!.usd).toBeCloseTo(1, 6);
    // The tally is what the routine's own runs cost, the figure its daily cap guards (item 113); the woken turn still counts as unattended work.
    expect(f.work().usage![0]!.usd).toBeCloseTo(1, 6);
    expect(f.broker.unattended.usageOf(ids.chief).today.usd).toBeCloseTo(2, 6);
    const g = fixture(); await g.board(waiting); await g.tick(30 * MIN);
    expect(g.work().runs[0]!.usd).toBeUndefined();
    expect(g.work().usage).toBeUndefined();
  });
  it('gives a triage its own turn and the woken turn as follow-on work, whichever ends first (item 119)', async () => {
    const haiku = (tokens: number) => ({ model: 'claude-haiku-4-5', input: tokens, output: 0, cacheCreation: 0, cachedInput: 0 });
    const woken = (f: ReturnType<typeof fixture>) => f.broker.hostCall('mac', { action: 'chain_turn', owner: f.as('chief'), cause: { kind: 'framed' }, tokens: 2_000_000, usage: haiku(2_000_000) } as never);
    for (const order of ['triage first', 'woken turn first'] as const) {
      const f = fixture({ models: ['claude-haiku-4-5'] }); await f.legacyBoard(working);
      await f.tick(5 * MIN);
      await f.wake('Stalled.');
      f.read();
      // The bot's main session reads the wake while the triage's own turn is still being reported.
      if (order === 'woken turn first') { await woken(f); await f.endTriage(haiku(40_000), 40_000); }
      else { await f.endTriage(haiku(40_000), 40_000); await woken(f); }
      const run = f.work().runs[0]!;
      expect(run, order).toMatchObject({ state: 'done', tokens: 40_000, followOn: { turns: 1, tokens: 2_000_000 } });
      expect(run.usd, order).toBeCloseTo(0.04, 6);
      expect(run.followOn!.usd, order).toBeCloseTo(2, 6);
      expect(f.work().usage![0]!.usd, order).toBeCloseTo(0.04, 6);
      expect(f.broker.unattended.usageOf(ids.chief).today.usd, order).toBeCloseTo(2.04, 6);
    }
  });
  it('charges a wake only the turn it woke, as follow-on work outside the routine\'s tally: the bot\'s later turns count in neither the run, the tally nor the unattended budget', async () => {
    const f = fixture({ models: ['claude-haiku-4-5'] }); await f.legacyBoard(working);
    await f.tick(5 * MIN);
    await f.wake('An answer is owed.');
    const haiku = (tokens: number) => ({ model: 'claude-haiku-4-5', input: tokens, output: 0, cacheCreation: 0, cachedInput: 0 });
    await f.endTriage(haiku(50_000), 50_000);
    f.read();
    // The woken turn: $1. Then an hour of the bot's ordinary work, with input the Relay framed outside the run's chain: $2 and $3.
    for (const million of [1, 2, 3]) await f.broker.hostCall('mac', { action: 'chain_turn', owner: f.as('chief'), cause: { kind: 'framed' }, tokens: million * 1_000_000, usage: haiku(million * 1_000_000) } as never);
    const run = f.work().runs[0]!;
    expect(run.usd).toBeCloseTo(0.05, 6);
    expect(run.followOn).toMatchObject({ turns: 1, tokens: 1_000_000 });
    expect(run.followOn!.usd).toBeCloseTo(1, 6);
    expect(f.work().usage![0]!.usd).toBeCloseTo(0.05, 6);
    expect(f.broker.unattended.usageOf(ids.chief).today.usd).toBeCloseTo(1.05, 6);
  });
  it('keeps the routine\'s runs and its cost after the last item is finished, and stops checking', async () => {
    const f = fixture(); await f.board(waiting);
    await f.tick(30 * MIN);
    await f.board([{ key: 1, version: 1, status: 'done', result: 'Published.' }]);
    expect(f.work()).toMatchObject({ runs: [expect.objectContaining({ outcome: 'skipped' })] });
    expect(f.work().dueAt).toBeUndefined();
    await f.tick(300 * MIN);
    expect(f.work().runs).toHaveLength(1);
    await f.board([{ title: 'Next' }]);
    expect(f.work().dueAt).toBeDefined();
  });
});

describe('a triage without a cheap model (W32)', () => {
  it('skips the check, says so once, never falls back to the bot\'s own model, and triages again once a priced model is listed', async () => {
    const models: { list: string[] | undefined } = { list: undefined };
    const f = fixture({ get models() { return models.list; } } as never); await f.legacyBoard(working);
    await f.tick(5 * MIN);
    expect(f.triages()).toEqual([]);
    expect(f.queued()).toEqual([]);
    expect(f.work().runs).toEqual([expect.objectContaining({ state: 'skipped', outcome: 'skipped', reason: 'no cheap model (no model list)' })]);
    // The next checks find the same cause: no new row, no triage, no wake.
    await f.tick(10 * MIN); await f.tick(20 * MIN);
    expect(f.work().runs).toHaveLength(1);
    expect(f.triages()).toEqual([]);
    // A list with no priced model is the same refusal, said once for its own cause.
    models.list = ['mystery-model'];
    await f.tick(40 * MIN);
    expect(f.work().runs.map(run => run.reason)).toEqual(['no cheap model (no model list)', 'no cheap model (no priced model)']);
    models.list = ['claude-opus-4-1', 'claude-haiku-4-5'];
    await f.tick(80 * MIN);
    expect(f.triages()[0]!.members[0]).toMatchObject({ model: 'claude-haiku-4-5' });
  });
});

describe('wakes close together (W33)', () => {
  it('holds a wake within 30 minutes of the last one and wakes once at the window\'s end with every signal standing then', async () => {
    const f = fixture({ readOnly: false }); await f.legacyBoard(working);
    await f.tick(5 * MIN);
    expect(f.work().runs[0]).toMatchObject({ outcome: 'woke' });
    f.read(); await f.broker.hostCall('mac', { action: 'chain_turn', owner: f.as('chief'), cause: { kind: 'framed' }, tokens: 10 } as never);
    // A second item stalls, and a message the tracker marked not urgent waits: both stand within the window.
    f.advance(MIN); await f.legacyBoard([{ title: 'Changelog', status: 'working' }]);
    await f.broker.hostCall('mac', { action: 'bot_message', owner: f.as('tracker'), operationId: 'm1', to: 'Chief', text: 'Plan ok?', priority: 'normal' } as never);
    f.read();
    await f.tick(9 * MIN);
    expect(f.work().runs.at(-1)).toMatchObject({ state: 'skipped', reason: 'held for the next wake' });
    expect(f.work().dueAt).toBe(1_000_000 + 35 * MIN);
    expect(f.queued()).toEqual([]);
    await f.tick(20 * MIN);
    const runs = f.work().runs;
    expect(runs.map(run => run.outcome)).toEqual(['woke', 'skipped', 'woke']);
    expect(runs[2]!.signal).toContain('item 2 "Changelog" working');
    expect(runs[2]!.signal).toContain('message from Tracker not answered');
    expect(f.wakes()).toHaveLength(1);
  });
  it('wakes at once for a message its sender marked urgent, inside the window', async () => {
    const f = fixture({ readOnly: false }); await f.legacyBoard(working);
    await f.tick(5 * MIN);
    f.read(); await f.broker.hostCall('mac', { action: 'chain_turn', owner: f.as('chief'), cause: { kind: 'framed' }, tokens: 10 } as never);
    await f.broker.hostCall('mac', { action: 'bot_message', owner: f.as('tracker'), operationId: 'm1', to: 'Chief', text: 'Build is red.' });
    f.read();
    await f.tick(5 * MIN);
    expect(f.work().runs.map(run => run.outcome)).toEqual(['woke', 'woke']);
    expect(f.work().runs[1]!.signal).toContain('message from Tracker');
  });
});

describe('the work routine\'s daily cap (W34)', () => {
  it('skips its checks once its tally for the day reaches its cap, says so once, tells the bot once, and checks again when the person raises it', async () => {
    const f = fixture(); await f.legacyBoard(working);
    await f.tick(5 * MIN);
    // The triage costs $6 (6M Haiku input tokens): past the default cap of $5.
    await f.endTriage({ model: 'claude-haiku-4-5', input: 6_000_000, output: 0, cacheCreation: 0, cachedInput: 0 }, 6_000_000);
    await f.board([{ key: 1, version: 1, status: 'open' }]);
    await f.tick(5 * MIN);
    expect(f.work().runs.slice(1)).toEqual([expect.objectContaining({ state: 'skipped', reason: 'daily cap' })]);
    // The bot is told once what the routine spent, its cap and who raises it; the next skips that day tell it nothing more.
    const told = parseTaskInputs(f.queued().at(-1)!.text)![0]!;
    expect(told).toMatchObject({ kind: 'routine', name: 'work', detail: 'skipped: daily cap' });
    expect(f.queued().at(-1)!.text).toContain('cost ≈$6.00 today, its daily cap of ≈$5.00');
    expect(f.queued().at(-1)!.text).toContain('The person can raise it');
    f.read();
    await f.tick(10 * MIN); await f.tick(10 * MIN);
    expect(f.work().runs.slice(1)).toEqual([expect.objectContaining({ state: 'skipped', reason: 'daily cap' })]);
    expect(f.queued()).toEqual([]);
    expect(f.triages()).toHaveLength(1);
    await f.act({ action: 'routine_set', botId: ids.chief, name: 'work', schedule: { kind: 'quiet', minutes: 5 }, maxUsdPerDay: 20 });
    expect(f.work().maxUsdPerDay).toBe(20);
    await f.tick(20 * MIN);
    expect(f.triages()).toHaveLength(2);
  });
});

describe('a triage that builds on the last check (W35)', () => {
  it('lists only the items its signals name or that changed since the last check, and counts the others', async () => {
    const f = fixture(); await f.legacyBoard([{ title: 'Release notes', status: 'working' }, { title: 'Changelog', status: 'working' }, { title: 'Docs', status: 'working' }]);
    await f.tick(5 * MIN);
    // The first check lists the whole board.
    expect(f.triages()[0]!.messages[0]!.text).toContain('3 · "Docs"');
    await f.endTriage();
    // Item 2 changes; item 1 changes and stalls again. The next check names item 1 and lists item 2 as changed; item 3 is counted, not listed.
    f.advance(MIN); await f.board([{ key: 1, version: 1, status: 'open' }, { key: 2, version: 1, status: 'open' }]);
    await f.tick(10 * MIN);
    const prompt = f.triages()[1]!.messages[0]!.text;
    expect(prompt).toContain('1 · "Release notes"');
    expect(prompt).toContain('2 · "Changelog"');
    expect(prompt).not.toContain('"Docs"');
    expect(prompt).toContain('1 other open item has not changed since the last check.');
  });
});

describe('the person\'s test of the work routine', () => {
  it('wakes the bot directly with the short message, whatever the signals say, and marks the run as a test', async () => {
    const f = fixture(); await f.board(waiting);
    expect(await f.act({ action: 'routine_test', botId: ids.chief, name: 'work' })).toEqual({ run: 1 });
    expect(f.triages()).toEqual([]);
    expect(f.wakes()).toEqual([expect.objectContaining({ kind: 'routine', name: 'work' })]);
    expect(f.work().runs[0]).toMatchObject({ trigger: 'test', outcome: 'woke' });
  });
});

describe('state written before the heartbeat', () => {
  it('loads a work routine without beat, usage or outcomes, and treats the board as just changed', async () => {
    const f = fixture(); await f.legacyBoard(working);
    const old = structuredClone(f.state());
    for (const team of old) for (const routine of team.inbox?.routines ?? []) { delete routine.beat; delete routine.usage; routine.schedule = { kind: 'quiet', minutes: 5 }; routine.runs = [{ n: 1, trigger: 'schedule', dueAt: 1, state: 'done', endedAt: 2 }]; routine.runCount = 1; for (const entry of team.inbox?.recent ?? []) delete entry.at; }
    const g = fixture({}, old);
    await g.board([{ key: 1, version: 1, brief: 'More.' }]);
    expect(g.work()).toMatchObject({ beat: { step: 0 }, schedule: { minutes: 5 }, runCount: 1 });
    await g.tick(5 * MIN);
    expect(g.work().runs.at(-1)).toMatchObject({ n: 2, outcome: 'triage' });
  });
});

describe('the independent delegation check', () => {
  const start = async (f: ReturnType<typeof fixture>) => {
    await f.broker.hostCall('mac', { action: 'create_sub_session', owner: f.as('chief'), operationId: 'a', name: 'Collect logs', prompt: 'Collect them.' });
    return f.subs()[0]!;
  };
  it('checks a lost rejection at exactly 30 minutes without a board, wakes the owner once and stops after recovery', async () => {
    const f = fixture(), team = await start(f);
    const target = { teamId: team.id, memberId: team.members[0]!.id, messageId: team.messages[0]!.id };
    await f.broker.hostCall('mac', { action: 'claim', ...target });
    await f.broker.hostCall('mac', { action: 'settle', ...target, outcome: 'rejected', error: 'Binding lost' });
    expect(f.queued()).toEqual([]);
    f.loseNotice();
    await f.broker.hostCall('mac', { action: 'poll' });
    await f.tick(30 * MIN - 1);
    expect(f.triages()).toHaveLength(0);
    await f.tick(1);
    expect(f.triages()).toHaveLength(1);
    expect(f.triages()[0]!.members[0]).toMatchObject({ providerId: 'codex', model: 'gpt-6-luna', access: 'read_only' });
    expect(f.triages()[0]!.task!.brief).toContain('"delivery":"rejected"');
    expect(f.wakes()).toHaveLength(0);
    expect(await f.wake('Collect logs rejected. Inspect the session before retrying.')).toEqual({ woke: true });
    expect(await f.wake('Again')).toEqual({ woke: false });
    expect(f.wakes()).toHaveLength(1);
    f.read(); await f.endTriage();
    await f.tick(30 * MIN);
    expect(f.triages()).toHaveLength(2);
    expect(await f.wake('Again')).toEqual({ woke: false });
    await f.endTriage();
    await f.broker.hostCall('mac', { action: 'stop_sub_session', owner: f.as('chief'), subSessionId: 'Collect logs' });
    await f.tick(30 * MIN);
    expect(f.triages()).toHaveLength(2);
    expect(f.inbox().inbox!.routines!.find(r => r.id === 'delegations')?.dueAt).toBeUndefined();
  });
  it('retries a missing wake, remembers confirmed delivery across history rotation and restart, and reports a new failure', async () => {
    let f = fixture();
    const team = await start(f);
    const deliver = async (target: SavedTeam, outcome: 'accepted' | 'rejected') => {
      const message = target.messages.find(m => m.status === 'queued')!;
      const address = { teamId: target.id, memberId: message.to, messageId: message.id };
      await f.broker.hostCall('mac', { action: 'claim', ...address });
      await f.broker.hostCall('mac', { action: 'settle', ...address, outcome, ...(outcome === 'accepted' ? { acceptance: 'started' as const } : {}) });
    };
    const restart = async () => {
      const saved = structuredClone(f.state()), box = saved.find(t => t.inbox)!;
      box.messages = []; box.members[0]!.creation = 'ready';
      saved.find(t => t.id === team.id)!.task!.state = 'idle';
      box.inbox!.routines = box.inbox!.routines!.filter(r => r.id !== 'delegations');
      f = fixture({}, saved, f.now());
      await f.broker.hostCall('mac', { action: 'poll' });
    };
    const check = async (expected: boolean) => {
      await f.tick(30 * MIN);
      expect(await f.wake('Missing receipt.')).toEqual({ woke: expected });
      await f.endTriage();
    };
    await deliver(team, 'rejected');
    f.loseNotice();
    await restart();
    await check(true);
    await restart();
    await check(true);
    await deliver(f.inbox(), 'rejected');
    await check(true);
    await deliver(f.inbox(), 'accepted');
    for (let n = 0; n < 21; n++) await check(false);
    f.advance(25 * 60 * MIN);
    await restart();
    await check(false);
    expect(f.triages().at(-1)!.task!.brief).toContain('"delivery":"rejected"');
    const send = (operationId: string) => f.broker.hostCall('mac', { action: 'send_to_sub_session', owner: f.as('chief'),
      subSessionId: 'Collect logs', operationId, title: 'Collect logs', text: 'Collect them.' });
    await send('recovery');
    await deliver(f.subs()[0]!, 'accepted');
    await f.broker.hostCall('mac', { action: 'sub_turn_end', teamId: team.id, memberId: team.members[0]!.id, outcome: 'finished', text: 'Done.' });
    await deliver(f.subs()[0]!, 'accepted');
    await f.tick(30 * MIN);
    expect(f.inbox().inbox!.routines!.find(r => r.id === 'delegations')?.dueAt).toBeUndefined();
    await send('new-failure');
    await deliver(f.subs()[0]!, 'rejected');
    f.loseNotice();
    await restart();
    await check(true);
  });
  it('cannot wake for a running task or a stale inspection after completion', async () => {
    const f = fixture(), team = await start(f);
    const target = { teamId: team.id, memberId: team.members[0]!.id };
    f.settleSubs();
    await f.broker.hostCall('mac', { action: 'presence', ...target, activity: 'busy' });
    await f.tick(30 * MIN);
    expect(await f.wake('Slow')).toEqual({ woke: false });
    expect(f.queued()).toEqual([]);
    await f.broker.hostCall('mac', { action: 'sub_turn_end', ...target, outcome: 'finished', text: 'Done.' });
    f.settleSubs();
    expect(await f.wake('Late')).toEqual({ woke: false });
    expect(f.queued()).toEqual([]);
    await f.endTriage(); await f.tick(30 * MIN);
    expect(f.triages()).toHaveLength(1);
    expect(f.wakes()).toHaveLength(0);
  });
});

describe('owner follow-up after a handoff', () => {
  it.each(['open', 'working', 'waiting'])('checks a new title-only %s item every half hour across restart, even after silent verdicts', async status => {
    let f = fixture();
    await f.board([{ title: 'Publish the accepted build', status }]);
    expect(f.inbox().inbox!.board!.items[0]).toMatchObject({ assignee: 'self', followUp: 'owner' });
    for (let interval = 1; interval <= 5; interval++) {
      await f.tick(5 * MIN);
      expect(f.triages()).toHaveLength(interval - 1);
      expect(f.wakes()).toHaveLength(0);
      if (interval === 2) {
        f = fixture({}, structuredClone(f.state()), f.now());
        await f.broker.hostCall('mac', { action: 'poll' });
      }
      await f.tick(25 * MIN - 1);
      expect(f.triages()).toHaveLength(interval - 1);
      await f.tick(1);
      expect(f.triages()).toHaveLength(interval);
      expect(f.triages().at(-1)!.task!.brief).toContain('Publish the accepted build');
      if (interval === 5) {
        expect(await f.wake('The release is still blocked on verification.')).toEqual({ woke: true });
        expect(await f.wake('Duplicate')).toEqual({ woke: false });
        expect(f.wakes()).toHaveLength(1);
        f.read();
      }
      await f.endTriage();
    }
    await f.board([{ key: 1, version: 1, status: 'done' }]);
    await f.tick(90 * MIN);
    expect(f.triages()).toHaveLength(5);
    expect(f.wakes()).toHaveLength(0);
    expect(f.inbox().inbox!.routines!.find(r => r.id === 'delegations')?.dueAt).toBeUndefined();
  });
  it('presents a new blocker after a quiet verdict without a five-minute repeat', async () => {
    const f = fixture();
    await f.board([{ title: 'Release' }]);
    await f.tick(30 * MIN);
    await f.endTriage();
    await f.board([{ key: 1, version: 1, status: 'waiting', result: 'Missing Linux receipt.' }]);
    await f.tick(5 * MIN);
    expect(f.triages()).toHaveLength(1);
    await f.tick(25 * MIN);
    expect(f.triages()).toHaveLength(2);
    expect(f.triages()[1]!.task!.brief).toContain('Missing Linux receipt.');
    expect(await f.wake('Review the missing Linux receipt.')).toEqual({ woke: true });
    expect(f.wakes()).toHaveLength(1);
  });
  it('leaves a notification, a hold, an unexpired decision and finished items silent for two hours', async () => {
    const f = fixture();
    await f.board([{ title: 'Wait on the person', status: 'waiting', followUp: f.now() + 180 * MIN },
      { title: 'Parked', status: 'working', followUp: 'hold' }, { title: 'Closed', status: 'done' }, { title: 'Cancelled', status: 'cancelled' }]);
    await f.broker.hostCall('mac', { action: 'bot_message', owner: f.as('tracker'), operationId: 'ack', to: 'Chief', text: 'Noted.', status: 'ack' });
    for (let n = 0; n < 4; n++) await f.tick(30 * MIN);
    expect(f.triages()).toEqual([]);
    expect(f.wakes()).toEqual([]);
    expect(f.broker.unattended.usageOf(ids.chief).today.runs).toBe(0);
  });
  it('checks an independent release item after the final child ends and leaves unassigned legacy waits alone', async () => {
    const f = fixture();
    await f.legacyBoard(Array.from({ length: 7 }, (_, i) => ({ title: 'Needs reassignment ' + i, status: 'waiting' })));
    await f.broker.hostCall('mac', { action: 'create_sub_session', owner: f.as('chief'), operationId: 's', name: 'Build', prompt: 'Build candidate.' });
    f.settleSubs();
    const child = f.subs()[0]!;
    await f.broker.hostCall('mac', { action: 'sub_turn_end', teamId: child.id, memberId: child.members[0]!.id, outcome: 'finished', text: 'Ready.' });
    f.settleSubs();
    await f.broker.hostCall('mac', { action: 'stop_sub_session', owner: f.as('chief'), subSessionId: 'Build' });
    await f.board([{ title: 'Publish candidate', assignee: 'self', status: 'waiting' }]);
    await f.tick(30 * MIN);
    expect(f.triages()).toHaveLength(1);
    expect(f.triages()[0]!.task!.brief).toContain('Publish candidate');
    expect(f.triages()[0]!.task!.brief).not.toContain('Needs reassignment');
    expect(await f.wake('Item 8 needs release verification.')).toEqual({ woke: true });
    expect(f.subs().filter(t => !t.task!.triage).map(t => t.id)).toEqual([child.id]);
    expect(f.inbox().inbox!.board!.items.slice(0, 7).every(item => item.version === 1 && item.status === 'waiting' && !item.followUp)).toBe(true);
  });
  it('delivers the result immediately, recovers the waiting release after restart, and stops after acceptance without person input', async () => {
    let f = fixture();
    await f.board([{ title: 'Accept and release the communication changes', status: 'waiting' }]);
    await f.broker.hostCall('mac', { action: 'create_sub_session', owner: f.as('chief'), operationId: 'prep', name: 'Builder', prompt: 'Prepare the candidate.', trackedTaskKeys: [1] });
    f.settleSubs();
    const sub = f.subs()[0]!;
    await f.broker.hostCall('mac', { action: 'sub_turn_end', teamId: sub.id, memberId: sub.members[0]!.id, outcome: 'finished', text: 'Candidate ready for acceptance.' });
    expect(f.subs()[0]!.messages.some(m => m.status === 'queued' && m.text.includes('Candidate ready'))).toBe(true);
    f.settleSubs();
    await f.broker.hostCall('mac', { action: 'stop_sub_session', owner: f.as('chief'), subSessionId: 'Builder' });
    f.read();
    const saved = structuredClone(f.state()), box = saved.find(team => team.inbox)!.inbox!;
    expect(box.board!.items[0]!.status).toBe('waiting');
    box.routines = box.routines!.filter(r => r.id !== 'delegations');
    f = fixture({}, saved, f.now());
    await f.broker.hostCall('mac', { action: 'poll' });
    await f.tick(30 * MIN - 1);
    expect(f.triages()).toHaveLength(0);
    await f.tick(1);
    expect(f.triages()).toHaveLength(1);
    expect(f.triages()[0]!.task!.brief).toContain('Candidate ready');
    expect(await f.wake('Item 1 awaits acceptance.')).toEqual({ woke: true });
    expect(await f.wake('Duplicate')).toEqual({ woke: false });
    expect(f.wakes()).toHaveLength(1);
    await f.endTriage();
    await f.tick(30 * MIN);
    expect(f.triages()).toHaveLength(1);
    f.read();
    await f.tick(30 * MIN);
    expect(await f.wake('The owner still owes acceptance.')).toEqual({ woke: true });
    f.read(); await f.endTriage();
    await f.board([{ key: 1, version: f.inbox().inbox!.board!.items[0]!.version, assignee: 'self', status: 'done', result: 'Accepted and released.' }]);
    await f.tick(60 * MIN);
    expect(f.triages()).toHaveLength(2);
    expect(f.inbox().inbox!.routines!.find(r => r.id === 'delegations')?.dueAt).toBeUndefined();
  });
  it('rechecks recorded unfinished work after a quiet verdict and rejects a stale wake when it is parked', async () => {
    const f = fixture();
    await f.legacyBoard([{ title: 'Validate the release', status: 'working', result: 'Build passed.' }]);
    await f.tick(5 * MIN); await f.endTriage();
    await f.tick(25 * MIN);
    expect(f.triages()).toHaveLength(2);
    expect(f.triages().at(-1)!.task!.brief).toContain('Build passed.');
    await f.board([{ key: 1, version: 1, followUp: 'hold' }]);
    expect(await f.wake('Too late')).toEqual({ woke: false });
    await f.endTriage(); await f.tick(60 * MIN);
    expect(f.triages()).toHaveLength(2);
  });
  it('keeps all item keys in a bounded, parseable brief on a full board', async () => {
    const f = fixture();
    for (let batch = 0; batch < 5; batch++) {
      await f.board(Array.from({ length: 10 }, () => ({ title: 'Verify build', status: 'waiting', followUp: 'owner', result: '"'.repeat(300) })));
    }
    await f.tick(30 * MIN);
    const brief = f.triages()[0]!.task!.brief;
    expect(brief.length).toBeLessThanOrEqual(TASK_BRIEF_LIMIT);
    expect(JSON.parse(brief.split('\n').at(-1)!).board).toHaveLength(50);
    expect(await f.wake('Verify the last item.')).toEqual({ woke: true });
    expect(f.queued().at(-1)!.text).toContain('item 50 v1');
  });
  it('waits a full interval after a later result and rechecks it even after a quiet run', async () => {
    const f = fixture();
    await f.board([{ title: 'Follow up', status: 'waiting', followUp: 'owner' }]);
    await f.tick(8 * MIN);
    await f.board([{ key: 1, version: 1, result: 'Candidate received.' }]);
    await f.tick(22 * MIN);
    expect(f.triages()).toHaveLength(0);
    await f.tick(8 * MIN);
    expect(f.triages()).toHaveLength(1);
    await f.endTriage();
    await f.tick(30 * MIN);
    expect(f.triages()).toHaveLength(2);
    expect(await f.wake('Review candidate.')).toEqual({ woke: true });
  });
  it.each(['hold', 'done'])('allows only the observed owner to stop one reminder with %s and keeps its neighbour due', async stop => {
    const f = fixture();
    const target = { title: 'Merge review', status: 'waiting' as const };
    await f.board([target, { title: 'Independent review', status: 'waiting' }]);
    await f.broker.hostCall('mac', { action: 'update_board', owner: f.as('tracker'), items: [target] });
    const observe = (owner: string) => f.broker.hostCall('mac', { action: 'board', owner: f.as(owner), item: 1 }) as Promise<{ ifCurrent: string }>;
    const edit = (ifCurrent: string) => f.board([{ key: 1, version: 1, ifCurrent, ...(stop === 'hold' ? { followUp: 'hold' } : { status: 'done' }) }]);
    await f.tick(30 * MIN);
    expect(f.triages()[0]!.task!.brief).toContain('Merge review');
    await expect(edit((await observe('tracker')).ifCurrent)).rejects.toThrow('Board or item changed');
    const current = await observe('chief');
    await edit(current.ifCurrent);
    await expect(edit(current.ifCurrent)).rejects.toThrow('Board or item changed');
    expect(await f.wake('Merge review')).toEqual({ woke: false });
    await f.endTriage();
    await f.tick(30 * MIN);
    const next = f.triages().at(-1)!.task!.brief;
    expect(next).toContain('Independent review');
    expect(next).not.toContain('Merge review');
    expect(await f.wake('Independent review')).toEqual({ woke: true });
    expect(f.queued().at(-1)!.text).toContain('item 2 v1');
    expect(f.state().find(t => t.inbox?.botId === ids.tracker)!.inbox!.board!.items[0]).toMatchObject({ ...target, version: 1 });
  });
  it('keeps parked and future checks out of unrelated stale-item triage', async () => {
    const f = fixture();
    await f.legacyBoard(working);
    await f.board([{ title: 'Parked merge', followUp: 'hold' }, { title: 'Later merge', followUp: f.now() + 90 * MIN }]);
    await f.tick(5 * MIN);
    const prompt = f.triages()[0]!.task!.brief;
    expect(prompt).toContain('Release notes');
    expect(prompt).not.toMatch(/Parked merge|Later merge/);
  });
  it('checks only due owner work, without leaking another board or starting a model for notices or holds', async () => {
    const f = fixture();
    await f.board([{ title: 'Wait for decision', status: 'waiting', result: 'Review', followUp: f.now() + 60 * MIN },
      { title: 'Parked', status: 'open', followUp: 'hold' }, { title: 'FYI', status: 'waiting', followUp: 'hold' }, { title: 'Cancelled', status: 'cancelled', followUp: 'owner' }]);
    await f.broker.hostCall('mac', { action: 'update_board', owner: f.as('tracker'), items: [{ title: 'Other board', followUp: 'hold' }] });
    await f.tick(30 * MIN);
    expect(f.triages()).toHaveLength(0);
    await f.tick(30 * MIN);
    const text = f.triages()[0]!.task!.brief;
    expect(text).toContain('Wait for decision');
    expect(text).not.toMatch(/Other board|Parked|FYI|Cancelled/);
    expect(await f.wake('Review the decision deadline.')).toEqual({ woke: true });
    const wake = f.queued().at(-1)!.text;
    expect(wake).toContain(`Board owner ${ids.chief}, inbox ${f.inbox().id}`);
    expect(wake).toContain('item 1 v1');
    expect(wake).not.toMatch(/item [234] v|Other board/);
    expect(f.state().find(t => t.inbox?.botId === ids.tracker)!.messages.some(m => m.text.includes('deadline'))).toBe(false);
  });
});

describe('the owner turn after local acceptance', () => {
  async function accepted() {
    const f = fixture(), owner = f.as('chief');
    await f.board([{ title: 'Verify locally then hand off to Linux' }]);
    await f.broker.hostCall('mac', { action: 'create_sub_session', owner, operationId: 'local', name: 'Local', prompt: 'Check locally.', trackedTaskKeys: [1] });
    f.settleSubs();
    const sub = f.subs()[0]!;
    await f.broker.hostCall('mac', { action: 'sub_turn_end', teamId: sub.id, memberId: sub.members[0]!.id, outcome: 'finished', text: 'Local passed. Linux still needed.' });
    const message = f.subs()[0]!.messages.find(m => m.status === 'queued' && m.text.includes('Local passed'))!;
    const frame = parseTaskInputs(message.text)![0]!;
    if (frame.kind !== 'done') throw Error('Missing result');
    const address = { teamId: sub.id, memberId: message.to, messageId: message.id };
    await f.broker.hostCall('mac', { action: 'claim', ...address });
    await f.broker.hostCall('mac', { action: 'settle', ...address, outcome: 'accepted', acceptance: 'started' });
    await f.board([{ key: 1, version: f.inbox().inbox!.board!.items[0]!.version, status: 'waiting', assignee: 'self', result: 'Linux next.' }]);
    const review = { action: 'result_turn' as const, owner, results: [{ taskId: sub.id, bodyHash: createHash('sha256').update(frame.body).digest('hex') }],
      completedTools: ['update_board'], reply: 'I plan to check Linux.' };
    return { f, review, owner };
  }
  it.each(['finished', 'failed'] as const)('shows the latest %s worker evidence beside stale board text even without result_turn', async outcome => {
    const f = fixture();
    await f.board([{ title: 'Verify the release', status: 'waiting', result: 'Await observer.' },
      { title: 'Parked', followUp: 'hold' }, { title: 'Later', followUp: f.now() + 90 * MIN }]);
    await f.broker.hostCall('mac', { action: 'create_sub_session', owner: f.as('chief'), operationId: 'obs', name: 'Observer', prompt: 'Observe.', trackedTaskKeys: [1] });
    f.settleSubs();
    const sub = f.subs()[0]!;
    await f.broker.hostCall('mac', { action: 'sub_turn_end', teamId: sub.id, memberId: sub.members[0]!.id, outcome, text: 'Observer exited.' });
    f.settleSubs();
    const since = f.now();
    await f.tick(30 * MIN);
    const brief = f.triages().at(-1)!.task!.brief;
    expect(brief).toContain('Await observer.');
    expect(brief).toContain('Observer exited.');
    expect(brief).toContain('"outcome":"' + outcome + '"');
    expect(await f.broker.hostCall('mac', { action: 'board', owner: f.as('chief'), since })).toMatchObject({ items: [], unchanged: 3, pendingVerification: [1] });
    expect(await f.wake('Verify item 1.')).toEqual({ woke: true });
    expect(f.inbox().inbox!.board!.items[0]!.status).toBe('waiting');
  });

  it('retains an unclaimed review while the owner is busy across restart without a board', async () => {
    const { f, review } = await accepted();
    await f.broker.hostCall('mac', review);
    const saved = structuredClone(f.state()), inbox = saved.find(team => team.inbox?.botId === ids.chief)!;
    delete inbox.inbox!.board;
    const g = fixture({}, saved, f.now());
    await g.broker.hostCall('mac', { action: 'poll' });
    await g.broker.hostCall('mac', { action: 'presence', teamId: inbox.id, memberId: inbox.members[0]!.id, activity: 'busy' });
    await g.tick(5000);
    expect(g.triages()).toHaveLength(0);
    const idle = structuredClone(g.state());
    idle.find(team => team.inbox?.botId === ids.chief)!.members[0]!.activity = 'idle';
    const h = fixture({}, idle, g.now());
    await h.broker.hostCall('mac', { action: 'poll' });
    await h.tick(30 * MIN);
    expect(h.triages()).toHaveLength(1);
    expect(await h.wake('Linux next.')).toEqual({ woke: true });
    await h.endTriage();
    h.read();
    await h.tick(60 * MIN);
    expect(h.triages()).toHaveLength(1);
  });

  it('retries a failed check after restart on the regular clock without replaying a wake', async () => {
    const { f, review } = await accepted();
    await f.broker.hostCall('mac', review);
    await f.tick(5000);
    const check = f.triages()[0]!;
    await f.broker.hostCall('mac', { action: 'sub_turn_end', teamId: check.id, memberId: check.members[0]!.id, outcome: 'failed' });
    f.read();
    const g = fixture({}, structuredClone(f.state()), f.now());
    await g.broker.hostCall('mac', { action: 'poll' });
    await g.tick(30 * MIN - 1);
    expect(g.triages()).toHaveLength(1);
    await g.tick(1);
    expect(g.triages().at(-1)!.task!.brief).toContain(review.reply);
    expect(await g.wake('Verify Linux.')).toEqual({ woke: true });
    expect(await g.wake('Duplicate')).toEqual({ woke: false });
  });

  it('checks a plan once across restart, delivers a wake and accepts a single real handoff without person input', async () => {
    const { f, review, owner } = await accepted();
    await f.broker.hostCall('mac', review);
    const g = fixture({}, structuredClone(f.state()), f.now());
    await g.act({ action: 'set_unattended', patch: { backgroundModels: { codex: 'gpt-5' }, bots: { [ids.chief]: { model: 'claude-haiku-4-5' } } } });
    await g.broker.hostCall('mac', { action: 'poll' });
    await g.tick(5000);
    expect(g.triages()).toHaveLength(1);
    expect(g.triages()[0]!.task!.brief).toContain('I plan to check Linux.');
    expect(g.triages()[0]!.members[0]).toMatchObject({ providerId: 'codex', model: 'gpt-6-luna', access: 'read_only' });
    expect(g.broker.routines(ids.chief).find(item => item.id === 'delegations')!.runs.at(-1)).toMatchObject({ model: 'gpt-6-luna', modelSource: 'routine' });
    expect(await g.wake('Local passed but Linux has no assignment.')).toEqual({ woke: true });
    expect(await g.wake('Duplicate')).toEqual({ woke: false });
    expect(g.wakes()).toHaveLength(1);
    await g.endTriage();
    g.read();
    await g.broker.hostCall('mac', { action: 'create_sub_session', owner, name: 'Linux', prompt: 'Verify on Linux.', operationId: 'linux', trackedTaskKeys: [1] });
    expect(g.subs().filter(t => t.task?.title === 'Linux' && t.messages.some(m => m.text.includes('Verify on Linux.')))).toHaveLength(1);
    await g.broker.hostCall('mac', review);
    await g.tick(10 * MIN);
    expect(g.triages()).toHaveLength(1);
    expect(g.wakes()).toHaveLength(0);
  });
  it.each(['hold', 'done'])('stops for %s and refuses a stale wake', async stop => {
    const { f, review } = await accepted();
    await f.broker.hostCall('mac', review);
    await f.tick(5000);
    expect(f.triages()).toHaveLength(1);
    await f.board([{ key: 1, version: f.inbox().inbox!.board!.items[0]!.version, ...(stop === 'hold' ? { followUp: 'hold', result: 'Needs permission.' } : { status: 'done' }) }]);
    expect(await f.wake('Linux next.')).toEqual({ woke: false });
    await f.endTriage();
    await f.tick(60 * MIN);
    expect(f.triages()).toHaveLength(1);
    expect(f.wakes()).toHaveLength(0);
  });
  it('does not review a result from another owner, a mismatched result or work already sent back to the helper', async () => {
    const { f, review, owner } = await accepted();
    await f.broker.hostCall('mac', { ...review, owner: f.as('tracker') });
    await f.broker.hostCall('mac', { ...review, results: [{ ...review.results[0]!, bodyHash: '0'.repeat(64) }] });
    await f.tick(5000);
    expect(f.triages()).toHaveLength(0);
    await f.broker.hostCall('mac', { action: 'send_to_sub_session', owner, operationId: 'linux', subSessionId: 'Local', text: 'Verify Linux.', title: 'Linux' });
    await f.broker.hostCall('mac', review);
    await f.tick(5000);
    expect(f.triages()).toHaveLength(0);
  });
  it('checks independent work while leaving a decision on hold and invalidates the check on dispatch', async () => {
    const { f, review, owner } = await accepted();
    await f.board([{ title: 'Publish after permission', status: 'waiting', followUp: 'hold' }]);
    await f.broker.hostCall('mac', review);
    await f.tick(5000);
    expect(f.triages()[0]!.task!.brief).not.toContain('Publish after permission');
    await f.broker.hostCall('mac', { action: 'create_sub_session', owner, name: 'Linux', prompt: 'Verify on Linux.', operationId: 'linux', trackedTaskKeys: [1] });
    expect(await f.wake('Linux is outstanding.')).toEqual({ woke: false });
    expect(f.wakes()).toHaveLength(0);
  });
  it.each(['quiet', 'stale wake', 'restart'])('reviews new evidence once after a running half-hour check ends (%s)', async mode => {
    const { f, review } = await accepted();
    await f.tick(30 * MIN);
    expect(f.triages()[0]!.task!.brief).not.toContain(review.reply);
    await f.broker.hostCall('mac', review);
    await f.tick(5000);
    expect(f.triages()).toHaveLength(1);
    if (mode === 'stale wake') expect(await f.wake('Old evidence')).toEqual({ woke: false });
    const g = mode === 'restart' ? fixture({}, structuredClone(f.state()), f.now()) : f;
    if (g !== f) await g.broker.hostCall('mac', { action: 'poll' });
    await g.endTriage();
    await g.fire();
    expect(g.triages()).toHaveLength(2);
    expect(g.triages()[0]!.task!.state).toBe('ended');
    expect(g.triages()[1]!.task!.brief).toContain(review.reply);
    expect(await g.wake('Linux still needs dispatch.')).toEqual({ woke: true });
    expect(await g.wake('Duplicate')).toEqual({ woke: false });
    await g.endTriage();
    await g.broker.hostCall('mac', review);
    await g.tick(5000);
    expect(g.wakes()).toHaveLength(1);
    expect(g.triages()).toHaveLength(2);
  });
  it('merges coincident checks, preserves the five-second deadline and stops when done', async () => {
    const { f, review } = await accepted();
    f.advance(30 * MIN - 5000);
    await f.broker.hostCall('mac', review);
    await f.tick(4999);
    expect(f.triages()).toHaveLength(0);
    await f.tick(1);
    expect(f.triages()).toHaveLength(1);
    expect(f.triages()[0]!.task!.brief).toContain(review.reply);
    await f.endTriage();
    await f.board([{ key: 1, version: f.inbox().inbox!.board!.items[0]!.version, status: 'done' }]);
    await f.tick(30 * MIN);
    expect(f.triages()).toHaveLength(1);
    expect(f.inbox().inbox!.routines!.find(r => r.id === 'delegations')?.dueAt).toBeUndefined();
  });
  it('keeps the remaining delay if a quiet check ends early', async () => {
    const { f, review } = await accepted();
    await f.tick(30 * MIN);
    await f.broker.hostCall('mac', review);
    await f.tick(3000);
    await f.endTriage();
    await f.tick(1999);
    expect(f.triages()).toHaveLength(1);
    await f.tick(1);
    expect(f.triages()).toHaveLength(2);
  });
  it('does not duplicate a wake already in flight when the new evidence arrived', async () => {
    const { f, review } = await accepted();
    await f.tick(30 * MIN);
    expect(await f.wake('Dispatch Linux.')).toEqual({ woke: true });
    await f.broker.hostCall('mac', review);
    await f.tick(5000);
    await f.endTriage();
    await f.fire();
    expect(f.triages()).toHaveLength(1);
    expect(f.wakes()).toHaveLength(1);
  });
});

it('does not price a Codex triage from a Claude owner list when Codex lists no models', async () => {
  const f = fixture({ models: ['claude-haiku-4-5'] });
  await f.act({ action: 'launch_policy_set', policy: 'codex' });
  await f.legacyBoard(working); await f.tick(5 * MIN);
  expect(f.triages()).toEqual([]);
  expect(f.work().runs[0]).toMatchObject({ state: 'skipped', reason: 'no cheap model (no model list)' });
  expect(f.broker.unattended.usageOf(ids.chief).today.tokens).toBe(0);
});

describe('the model of a triage', () => {
  it('follows the bot\'s override over the account\'s choice, and records which one decided', async () => {
    const f = fixture({ models: ['claude-opus-4-1', 'claude-haiku-4-5', 'claude-sonnet-4-5'] });
    await f.act({ action: 'set_unattended', patch: { backgroundModels: { claude: 'claude-sonnet-4-5' }, bots: { [ids.chief]: { model: 'claude-opus-4-1' } } } });
    await f.legacyBoard(working); await f.tick(5 * MIN);
    expect(f.triages()[0]!.members[0]).toMatchObject({ access: 'read_only', model: 'claude-opus-4-1' });
    expect(f.work().runs[0]).toMatchObject({ outcome: 'triage', model: 'claude-opus-4-1', modelSource: 'bot' });
  });

  it('follows the account\'s choice for the provider when the bot sets none', async () => {
    const f = fixture({ models: ['claude-opus-4-1', 'claude-haiku-4-5', 'claude-sonnet-4-5'] });
    await f.act({ action: 'set_unattended', patch: { backgroundModels: { claude: 'claude-sonnet-4-5' } } });
    await f.legacyBoard(working); await f.tick(5 * MIN);
    expect(f.work().runs[0]).toMatchObject({ model: 'claude-sonnet-4-5', modelSource: 'account' });
  });

  it('keeps a configured triage separate from the main turn it woke across terminal receipt retries', async () => {
    const f = fixture({ models: ['claude-haiku-4-5', 'claude-sonnet-4-5'] });
    await f.act({ action: 'set_unattended', patch: { backgroundModels: { claude: 'claude-sonnet-4-5' } } });
    await f.legacyBoard(working);
    await f.tick(5 * MIN);
    const team = f.triages()[0]!;
    expect(team.members[0]!.model).toBe('claude-sonnet-4-5');
    expect(await f.wake('Stalled.')).toEqual({ woke: true });
    f.read();
    const main = () => f.broker.hostCall('mac', { action: 'chain_turn', owner: f.as('chief'), cause: { kind: 'framed' },
      receipt: { id: 'a'.repeat(64), sequence: 1 }, tokens: 200_000, usage: { model: 'claude-haiku-4-5', input: 200_000, output: 0, cacheCreation: 0, cachedInput: 0 } });
    const end = () => f.broker.hostCall('mac', { action: 'sub_turn_end', teamId: team.id, memberId: team.members[0]!.id, outcome: 'finished',
      reportId: 'triage-1', tokens: 100_000, usage: { model: 'claude-sonnet-4-5', input: 100_000, output: 0, cacheCreation: 0, cachedInput: 0 }, text: 'Owner notified.' });
    await main(); await end(); await end();
    await expect(main()).resolves.toMatchObject({ duplicate: true });
    const run = f.work().runs[0]!;
    expect(run).toMatchObject({ model: 'claude-sonnet-4-5', modelSource: 'account', state: 'done', tokens: 100_000, followOn: { tokens: 200_000, turns: 1 } });
    expect(run.usd).toBeCloseTo(0.3, 6);
    expect(run.followOn!.usd).toBeCloseTo(0.2, 6);
    expect(f.work().usage![0]).toMatchObject({ tokens: 100_000, runs: 1 });
    expect(f.broker.unattended.usageOf(ids.chief).today).toMatchObject({ tokens: 300_000, turns: 2, usd: 0.5 });
    expect(f.broker.chains.list().find(chain => chain.id === run.chain)!.usage.tokens).toBe(300_000);
  });

  it('uses the worker provider account choice for automatic checks under the Codex launch policy', async () => {
    const f = fixture({ models: ['claude-haiku-4-5'] });
    await f.act({ action: 'launch_policy_set', policy: 'codex' });
    await f.act({ action: 'set_unattended', patch: { backgroundModels: { claude: 'claude-haiku-4-5', codex: 'gpt-5' } } });
    await f.legacyBoard(working);
    await f.tick(5 * MIN);
    expect(f.triages()[0]!.members[0]).toMatchObject({ providerId: 'codex', model: 'gpt-5' });
    expect(f.work().runs[0]).toMatchObject({ model: 'gpt-5', modelSource: 'account' });
  });

  it('does not borrow a priced model from the owner when the worker provider has no model list', async () => {
    const f = fixture({ models: ['claude-haiku-4-5'] });
    await f.act({ action: 'launch_policy_set', policy: 'codex' });
    await f.legacyBoard(working);
    await f.tick(5 * MIN);
    expect(f.triages()).toHaveLength(0);
    expect(f.work().runs[0]).toMatchObject({ state: 'skipped', reason: 'no cheap model (no model list)' });
  });

  it('flags a bot override the Host no longer lists and takes the next rule', async () => {
    const f = fixture({ models: ['claude-haiku-4-5', 'claude-sonnet-4-5'] });
    await f.act({ action: 'set_unattended', patch: { bots: { [ids.chief]: { model: 'claude-retired-1' } } } });
    await f.legacyBoard(working); await f.tick(5 * MIN);
    expect(f.work().runs[0]).toMatchObject({ model: 'claude-haiku-4-5', modelSource: 'automatic', flags: ['bot model not listed'] });
  });
});
