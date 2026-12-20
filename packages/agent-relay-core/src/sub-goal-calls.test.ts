import { changeHold, inventory, blocksInput, seatKey } from './team-maintenance.js';
import { createBrokerState } from './broker-state.js';
import { createTeamService } from './team-service.js';
import type { Host, RemoteHostBrokerState } from './broker-types.js';
import { describe, expect, it } from 'vitest';
import { decodeRemoteHostUplinkMessage, isTeam, parseTaskInputs, SUB_GOAL_BLOCKED_TURNS, type WindowGroup } from '@orchardworks/agent-remote-protocol';
import { TeamBroker } from './teams.js';
import { committed, detached } from './drafts.js';
import { validSavedTeam, type SavedTeam } from './team-delivery.js';
import { memoryUnattended, type UnattendedStore } from './unattended.js';

// A bot sets goals on its own sub-sessions. The groups and the Host are stubs; the broker, the sub-session records and the Unattended ledger are real.
const ids = { chief: 'b_' + '1'.repeat(32), tracker: 'b_' + '2'.repeat(32) };
const group = () => ({ window: { id: 'g', title: 'g', revision: 1, views: ['chief', 'tracker'].map(nativeSessionId => ({ id: `v-${nativeSessionId}`, placement: 'primary',
  binding: { hostId: 'mac', providerId: 'claude', nativeSessionId, title: nativeSessionId } })) },
  bots: { rank: 'm', members: Object.fromEntries(['chief', 'tracker'].map(name => [`v-${name}`, { botId: ids[name as keyof typeof ids], name: name === 'chief' ? 'Chief' : 'Tracker' }])) } }) as unknown as WindowGroup;

/** The providers whose adapter declares goals a program may set (`sessionGoals`), as the Host's registration carries them. */
function fixture(unattended: UnattendedStore = memoryUnattended(), native: readonly string[] = ['codex']) {
  let state: SavedTeam[] = [], now = 1000;
  const broker = new TeamBroker({
    resolveSession: (hostId, providerId, nativeSessionId) => ({ controllerId: hostId, providerId, nativeSessionId }),
    read: () => state, now: () => ++now, assertHost: () => {},
    change: async update => { let result: unknown; state = committed.produce(state, draft => { result = structuredClone(detached(update(draft))); }); return result as never; },
    createSeat: async (_, seat) => ({ ...seat.member, creation: 'ready', activity: 'idle', nativeSessionId: seat.member.nativeSessionId ?? `worker-${seat.member.id}` }),
    tasks: { capable: () => true, assertHost: () => {}, nativeGoals: (_host, providerId) => native.includes(providerId) }, assistants: { groups: () => [group()], capable: () => true }, unattended,
  });
  const as = (nativeSessionId: string) => ({ providerId: 'claude', nativeSessionId });
  // A message the seat took is dropped from the record by the next change, so what was ever queued is kept here.
  const log = new Map<string, SavedTeam['messages'][number]>();
  const keep = () => { for (const team of state) for (const message of team.messages) log.set(message.id, message); };
  const sub = (index = 0) => state.filter(team => team.task)[index]!;
  const worker = (index = 0) => ({ providerId: sub(index).members[0]!.providerId, nativeSessionId: sub(index).members[0]!.nativeSessionId! });
  const inputs = (team: SavedTeam, to: number) => team.messages.filter(message => message.to === team.members[to]!.id).flatMap(message => parseTaskInputs(message.text) ?? []);
  /** Every goal input ever queued for the sub-session's session. */
  const goalInputs = (index = 0) => { keep(); return [...log.values()].filter(message => message.to === sub(index).members[0]!.id).flatMap(message => parseTaskInputs(message.text) ?? []).filter(input => input.kind === 'goal'); };
  const call = (owner: { providerId: string; nativeSessionId: string }, action: string, extra: Record<string, unknown> = {}) => broker.hostCall('mac', { action, owner, ...extra } as never).finally(keep) as Promise<Record<string, any>>;
  const start = (extra: Record<string, unknown> = {}, name = 'Fix tests') => call(as('chief'), 'create_sub_session', { operationId: `op-${name}`, name, prompt: 'Make the folder pass.', ...extra });
  /** The sub-session's turn ended, as its Host reports it. */
  const end = (extra: Record<string, unknown> = {}, index = 0) => (keep(), broker.hostCall('mac', { action: 'sub_turn_end', teamId: sub(index).id, memberId: sub(index).members[0]!.id, outcome: 'finished', tools: 3, tokens: 1000, text: 'Fixed two.', ...extra } as never)).finally(keep);
  const settle = () => { state = state.map(team => ({ ...team, messages: team.messages.map(message => message.status === 'queued' ? { ...message, status: 'accepted' as const, acceptance: 'started' as const } : message) })); };
  const status = async () => ((await call(as('chief'), 'get_sub_session_status')).sub_sessions as Array<Record<string, any>>)[0]!;
  return { broker, as, sub, worker, inputs, goalInputs, call, start, end, settle, status, state: () => state };
}
const ask = { objective: 'every test in this folder passes' };

describe('a goal on a sub-session that keeps no goal of its own (the loop)', () => {
  it('starts with the sub-session, carries the goal in its first input, and shows to its bot with the figures', async () => {
    const f = fixture();
    await f.start({ provider: 'claude', goal: { ...ask, tokenBudget: 50_000 } });
    expect(isTeam(f.sub()) && validSavedTeam(f.sub())).toBe(true);
    expect(f.sub().task!.goal).toMatchObject({ mechanism: 'loop', status: 'active', objective: ask.objective, tokenBudget: 50_000, iterations: 0 });
    expect(f.sub().task!.goalRevision).toBeUndefined();
    expect(f.inputs(f.sub(), 0)).toEqual([expect.objectContaining({ kind: 'brief', brief: expect.stringContaining('every test in this folder passes') })]);
    expect(await f.status()).toMatchObject({ goal: { objective: ask.objective, status: 'active', iterations: 0, tokens_used: 0, token_budget: 50_000 } });
  });

  it('sends one continuation after each turn that leaves it active, and tells its bot nothing until the goal ends', async () => {
    const f = fixture();
    await f.start({ provider: 'claude', goal: ask });
    f.settle();
    await f.end({ text: 'Two tests still fail.' });
    expect(f.sub().task).toMatchObject({ state: 'working', goal: { iterations: 1, tokensUsed: 1000, lastReason: 'Two tests still fail.', status: 'active' } });
    expect(f.inputs(f.sub(), 1)).toEqual([]);
    const next = f.inputs(f.sub(), 0).at(-1)!;
    expect(next).toMatchObject({ kind: 'goal', title: 'Fix tests', body: expect.stringContaining('Goal turn 2. Objective: every test in this folder passes') });
    expect((next as { body: string }).body).toContain('Last turn: Two tests still fail.');
    // Each turn queues exactly one continuation.
    f.settle();
    await f.end();
    expect(f.goalInputs()).toHaveLength(2);
    expect(await f.status()).toMatchObject({ goal: { iterations: 2, status: 'active' }, turn_in_flight: true });
  });

  it('is met when the sub-session says so: its bot then gets the result with the goal\'s outcome, and no turn follows', async () => {
    const f = fixture();
    await f.start({ provider: 'claude', goal: ask });
    f.settle();
    expect(await f.call(f.worker(), 'sub_goal_update', { status: 'complete', reason: 'npm test exits 0' })).toMatchObject({ message: expect.stringContaining('complete') });
    await f.end({ text: 'All tests pass.' });
    expect(f.sub().task!.goal).toMatchObject({ status: 'complete', lastReason: 'npm test exits 0', iterations: 1 });
    expect(f.sub().task!.state).toBe('idle');
    expect(f.goalInputs()).toEqual([]);
    expect(f.inputs(f.sub(), 1)).toEqual([expect.objectContaining({ kind: 'done', body: expect.stringContaining('Goal complete: npm test exits 0') })]);
  });

  it('takes a blocked report only after the same blocker in three goal turns, and then ends the goal with it', async () => {
    const f = fixture();
    await f.start({ provider: 'claude', goal: ask });
    for (let turn = 1; turn <= SUB_GOAL_BLOCKED_TURNS; turn++) {
      f.settle();
      const answer = await f.call(f.worker(), 'sub_goal_update', { status: 'blocked', reason: 'the registry is down' });
      expect(answer.message).toContain(turn < SUB_GOAL_BLOCKED_TURNS ? 'Not taken yet' : 'Recorded');
      await f.end();
    }
    expect(f.sub().task!.goal).toMatchObject({ status: 'blocked', lastReason: 'the registry is down' });
    expect(f.inputs(f.sub(), 1).at(-1)).toMatchObject({ kind: 'done', body: expect.stringContaining('Goal blocked: the registry is down') });
  });

  it('counts its turns as unattended usage of its bot, and stops when the account\'s budget or the provider\'s window stops unattended work', async () => {
    const store = memoryUnattended();
    const f = fixture(store);
    await f.broker.hostCall('mac', { action: 'poll' } as never);
    await f.broker.unattended.patch({ budget: { perDay: 0.001 } });
    await f.start({ provider: 'claude', goal: ask });
    f.settle();
    await f.end({ tokens: 100_000, usage: { model: 'claude-sonnet', input: 100_000 } });
    const day = Object.values(store.read().ledger)[0]!;
    expect(Object.values(day)[0]).toMatchObject({ turns: 1, tokens: 100_000 });
    expect(f.sub().task!.goal).toMatchObject({ status: 'budget_limited', lastReason: expect.stringContaining('unattended budget') });
    expect(f.inputs(f.sub(), 1).at(-1)).toMatchObject({ kind: 'done', body: expect.stringContaining('Goal budget limited') });
    const window = fixture();
    await window.broker.unattended.setLimit('mac/claude', Date.now() + 3_600_000);
    await window.start({ provider: 'claude', goal: ask });
    window.settle();
    await window.end();
    expect(window.sub().task!.goal).toMatchObject({ status: 'usage_limited' });
  });
});

describe('the goal tools of a bot', () => {
  it('sets, pauses, resumes and clears the goal of a sub-session it owns; a goal set later starts a turn, and a cleared one stops the continuations', async () => {
    const f = fixture();
    await f.start();
    f.settle();
    await f.end();
    const id = (await f.status()).id as string;
    const result = await f.call(f.as('chief'), 'sub_session_goal', { subSessionId: id, op: 'set', goal: ask });
    expect(result).toMatchObject({ goal: { status: 'active', objective: ask.objective } });
    expect(f.inputs(f.sub(), 0).at(-1)).toMatchObject({ kind: 'goal', body: expect.stringContaining('Goal turn 1') });
    expect(f.sub().task!.state).toBe('working');
    f.settle();
    await f.call(f.as('chief'), 'sub_session_goal', { subSessionId: 'Fix tests', op: 'pause' });
    expect(f.sub().task!.goal).toMatchObject({ status: 'paused', want: 'paused' });
    await f.end();
    expect(f.goalInputs()).toHaveLength(1);
    expect(f.inputs(f.sub(), 1).at(-1)).toMatchObject({ kind: 'done' });
    await f.call(f.as('chief'), 'sub_session_goal', { subSessionId: id, op: 'resume' });
    expect(f.sub().task!.goal).toMatchObject({ status: 'active' });
    expect(f.goalInputs()).toHaveLength(2);
    await f.call(f.as('chief'), 'sub_session_goal', { subSessionId: id, op: 'clear' });
    expect(f.sub().task!.goal).toBeUndefined();
    expect((await f.status()).goal).toBeUndefined();
    await expect(f.call(f.as('chief'), 'sub_session_goal', { subSessionId: id, op: 'clear' })).rejects.toThrow('no goal');
    await expect(f.call(f.as('chief'), 'sub_session_goal', { subSessionId: id, op: 'set' })).rejects.toThrow('objective');
  });

  it('refuses a goal operation a later Controller adds, and the goal stays as it was (protocol.md, Enumerated values)', async () => {
    const f = fixture();
    await f.start({ provider: 'claude', goal: ask });
    const id = (await f.status()).id as string;
    const decoded = decodeRemoteHostUplinkMessage(JSON.stringify({ uplinkVersion: 2, type: 'team_request', requestId: 'r',
      call: { action: 'sub_session_goal', owner: f.as('chief'), subSessionId: id, op: 'archive' } }));
    if (decoded.status !== 'ok' || decoded.value.type !== 'team_request') throw new Error('The Controller frame did not decode.');
    await expect(f.broker.hostCall('mac', decoded.value.call)).rejects.toThrow('does not support that goal operation');
    expect(f.sub().task!.goal).toMatchObject({ status: 'active', objective: ask.objective });
  });

  it('is refused from a sub-session, from another bot, for a sub-session the bot does not own, and for one that ended', async () => {
    const f = fixture();
    await f.start();
    const id = (await f.status()).id as string;
    await expect(f.call(f.worker(), 'sub_session_goal', { subSessionId: id, op: 'set', goal: ask })).rejects.toThrow('not a bot');
    await expect(f.call(f.as('tracker'), 'sub_session_goal', { subSessionId: id, op: 'set', goal: ask })).rejects.toThrow('None of your sub-sessions');
    await expect(f.call(f.as('stranger'), 'sub_session_goal', { subSessionId: id, op: 'set', goal: ask })).rejects.toThrow();
    expect(f.sub().task!.goal).toBeUndefined();
    await f.call(f.as('chief'), 'stop_sub_session', { subSessionId: id });
    await expect(f.call(f.as('chief'), 'sub_session_goal', { subSessionId: id, op: 'set', goal: ask })).rejects.toThrow('ended');
  });

  it('is reported met or blocked only by the sub-session that has the goal', async () => {
    const f = fixture();
    await f.start();
    await expect(f.call(f.worker(), 'sub_goal_update', { status: 'complete', reason: 'x' })).rejects.toThrow('no goal');
    await expect(f.call(f.as('chief'), 'sub_goal_update', { status: 'complete', reason: 'x' })).rejects.toThrow();
  });

  it('pauses the goal when its sub-session is stopped, so nothing continues it', async () => {
    const f = fixture();
    await f.start({ goal: ask });
    f.settle();
    await f.call(f.as('chief'), 'stop_sub_session', { subSessionId: 'Fix tests' });
    expect(f.sub().task!.goal).toMatchObject({ status: 'paused', lastReason: expect.stringContaining('stopped') });
  });
});

describe('the goal of a bot\'s main session', () => {
  it('is read by the Controller of the Host the bot is on: list_bots names that session for the bots on the caller\'s Host, and gives it to no other', async () => {
    const f = fixture();
    const listed = (await f.call(f.as('chief'), 'list_bots')).bots as Array<Record<string, unknown>>;
    expect(listed).toEqual([expect.objectContaining({ name: 'Tracker', session: { providerId: 'claude', nativeSessionId: 'tracker' } })]);
  });
});

describe('which agents keep a goal themselves', () => {
  it('is decided by what the adapter declares: an agent that declares native goals keeps them, one that does not gets the loop, whatever its id', async () => {
    const declared = fixture(memoryUnattended(), ['claude']);
    await declared.start({ provider: 'claude', goal: ask });
    expect(declared.sub().task).toMatchObject({ goal: { mechanism: 'native' }, goalRevision: 1 });
    const undeclared = fixture(memoryUnattended(), []);
    await undeclared.start({ provider: 'codex', goal: ask });
    expect(undeclared.sub().task).toMatchObject({ goal: { mechanism: 'loop' } });
    expect(undeclared.sub().task!.goalRevision).toBeUndefined();
  });
});

describe('a goal on a Codex sub-session (the CLI keeps it)', () => {
  it('is asked of the CLI, which the Controller applies by the revision; the CLI continues it, and its bot hears only when it ends', async () => {
    const f = fixture();
    await f.start({ provider: 'codex', goal: { ...ask, tokenBudget: 9000 } });
    expect(f.sub().task).toMatchObject({ goal: { mechanism: 'native', want: 'active', tokenBudget: 9000 }, goalRevision: 1 });
    // The CLI has the objective as its own goal and ends it with its own tools, so its first input does not teach update_goal.
    expect(f.sub().messages[0]!.text).not.toContain('update_goal');
    f.settle();
    await f.end({ goal: { status: 'active', iterations: 2, tokensUsed: 3000, lastReason: 'two fail' } });
    expect(f.sub().task).toMatchObject({ state: 'working', goal: { status: 'active', iterations: 2, tokensUsed: 3000, lastReason: 'two fail' } });
    expect(f.goalInputs()).toEqual([]);
    expect(f.inputs(f.sub(), 1)).toEqual([]);
    await f.end({ goal: { status: 'complete', iterations: 3, tokensUsed: 4000, lastReason: 'all pass' } });
    expect(f.sub().task!.goal).toMatchObject({ status: 'complete', iterations: 3 });
    expect(f.inputs(f.sub(), 1)).toEqual([expect.objectContaining({ kind: 'done', body: expect.stringContaining('Goal complete') })]);
    await expect(f.call(f.worker(), 'sub_goal_update', { status: 'complete', reason: 'x' })).rejects.toThrow('keeps the goal itself');
  });

  it('is changed for the CLI by pause, resume and clear, each a new revision; a CLI that cannot take it ends the goal as blocked', async () => {
    const f = fixture();
    await f.start({ provider: 'codex' });
    f.settle();
    const id = (await f.status()).id as string;
    await f.call(f.as('chief'), 'sub_session_goal', { subSessionId: id, op: 'set', goal: ask });
    expect(f.sub().task!.goalRevision).toBe(1);
    await f.call(f.as('chief'), 'sub_session_goal', { subSessionId: id, op: 'pause' });
    expect(f.sub().task).toMatchObject({ goalRevision: 2, goal: { want: 'paused' } });
    await f.call(f.as('chief'), 'sub_session_goal', { subSessionId: id, op: 'resume' });
    expect(f.sub().task).toMatchObject({ goalRevision: 3, goal: { want: 'active', status: 'active' } });
    await f.broker.hostCall('mac', { action: 'sub_goal_failed', teamId: f.sub().id, memberId: f.sub().members[0]!.id, revision: 2, reason: 'stale' } as never);
    expect(f.sub().task!.goal!.status).toBe('active');
    await f.broker.hostCall('mac', { action: 'sub_goal_failed', teamId: f.sub().id, memberId: f.sub().members[0]!.id, revision: 3, reason: 'This Codex has no goals.' } as never);
    expect(f.sub().task!.goal).toMatchObject({ status: 'blocked', lastReason: 'This Codex has no goals.' });
    await f.call(f.as('chief'), 'sub_session_goal', { subSessionId: id, op: 'clear' });
    expect(f.sub().task).toMatchObject({ goalRevision: 4 });
    expect(f.sub().task!.goal).toBeUndefined();
  });

  it('is paused for the CLI when unattended work must stop, and again when its sub-session is stopped', async () => {
    const f = fixture();
    await f.broker.unattended.setLimit('mac/codex', Date.now() + 3_600_000);
    await f.start({ provider: 'codex', goal: ask });
    f.settle();
    await f.end({ goal: { status: 'active' } });
    expect(f.sub().task).toMatchObject({ goalRevision: 2, goal: { status: 'usage_limited', want: 'paused' } });
    const g = fixture();
    await g.start({ provider: 'codex', goal: ask });
    await g.call(g.as('chief'), 'stop_sub_session', { subSessionId: 'Fix tests' });
    expect(g.sub().task).toMatchObject({ goalRevision: 2, goal: { status: 'paused', want: 'paused' } });
  });
});

describe('sub-session receipts in the saved broker transaction', () => {
  it.each(['chains', 'unattended', 'teams', 'ack', 'concurrent', 'legacy'])('recovers once across %s', async mode => {
    const seed = fixture(memoryUnattended(), []);
    await seed.start({ provider: 'codex', goal: ask });
    seed.settle();
    const team = seed.sub();
    let saved: RemoteHostBrokerState = { hosts: [], keys: [], bindings: [], creations: [], teams: seed.state() };
    let fault = mode, commits = 0;
    const open = () => {
      const now = () => 2000;
      const brokerState = createBrokerState({ initialState: saved, now, keepsAssociations: false, keepsSharing: false,
        onStateChange: async next => {
          // Reject one field of the proposed snapshot, or lose the ACK just after durable replacement.
          if (['chains', 'unattended', 'teams'].includes(fault) && next[fault as 'chains' | 'unattended' | 'teams']) throw new Error(fault);
          saved = structuredClone(next); commits++;
          if (fault === 'ack') throw new Error(fault);
        } });
      const host = { id: 'mac', installationId: 'mac', tasks: 1, providers: [], streams: new Map(), pending: new Map() } as unknown as Host;
      brokerState.hosts.set(host.id, host);
      return createTeamService({ brokerState, now, requireHost: () => host, options: { assistantGroups: () => [group()] },
        assertAssociationOpen: () => {}, associationSource: (_, providerId, nativeSessionId) => ({ controllerId: 'mac', providerId, nativeSessionId }),
        prefixRecords: () => [], rpc: (() => { throw new Error('Unexpected RPC'); }) as never, hostNotes: {} as never }).teams;
    };
    let broker = open();
    const send = (reportId?: string) => broker.hostCall('mac', { action: 'sub_turn_end', teamId: team.id, memberId: team.members[0]!.id,
      ...(reportId ? { reportId } : {}), outcome: 'finished', tokens: 1234, usage: { model: 'gpt-5', input: 1200, output: 34 }, text: 'Done' });
    if (mode === 'legacy') await send();
    else {
      if (mode !== 'concurrent') {
        await expect(send('a')).rejects.toThrow(mode);
        expect(commits).toBe(mode === 'ack' ? 1 : 0);
        expect(broker.chains.list()).toHaveLength(0);
        expect(broker.unattended.usageOf().today.turns).toBe(0);
        fault = ''; broker = open();
      }
      await Promise.all([send('a'), send('a')]);
      broker = open();
      await expect(send('a')).resolves.toMatchObject({ duplicate: true });
    }
    const charged = saved.teams!.find(item => item.id === team.id)!;
    expect(charged.task!.goal).toMatchObject({ iterations: 1, tokensUsed: 1234 });
    expect(charged.messages.filter(message => message.status === 'queued')).toHaveLength(1);
    expect(saved.chains).toMatchObject([{ turns: 1, usage: { tokens: 1234, estimatedUsd: 0.00184 } }]);
    expect(broker.unattended.usageOf().today).toMatchObject({ turns: 1, tokens: 1234, usd: 0.00184 });
    expect(commits).toBe(1);
    await broker.unattended.patch({ budget: { perDay: 0.003 } });
    await Promise.all([send('b'), send('b')]);
    expect(broker.unattended.usageOf().today).toMatchObject({ turns: 2, tokens: 2468 });
    expect(saved.teams!.find(item => item.id === team.id)!.task!.goal).toMatchObject({ status: 'budget_limited', iterations: 2 });
  });
});

describe('owner maintenance of Team writers', () => {
  const old = 'a'.repeat(40), next = 'b'.repeat(40);
  async function writer() {
    const seed = fixture(memoryUnattended(), []);
    await seed.start({ provider: 'codex', goal: ask });
    let saved: RemoteHostBrokerState = { hosts: [], keys: [], bindings: [], creations: [], teams: seed.state() };
    const root = process.env.ARC_DELIVERY_PEER;
    const peerState = root ? (await import(/* @vite-ignore */ root + '/packages/agent-relay-core/src/broker-state.ts')).createBrokerState : createBrokerState;
    const peerService = root ? (await import(/* @vite-ignore */ root + '/packages/agent-relay-core/src/team-service.ts')).createTeamService : createTeamService;
    if (root) {
      expect(peerState).not.toBe(createBrokerState);
      expect(peerService).not.toBe(createTeamService);
    }
    const open = (revision: string, recover = false) => {
      const restore: typeof createBrokerState = recover ? peerState : createBrokerState;
      const connect: typeof createTeamService = recover ? peerService : createTeamService;
      const now = () => 2000;
      const state = restore({ initialState: saved, now, keepsAssociations: false, keepsSharing: false,
        onStateChange: async value => { saved = structuredClone(value); } });
      const host = { id: 'mac', installationId: 'mac', tasks: 1, providers: [], streams: new Map(), pending: new Map(), ready: true, controller: { revision } } as unknown as Host;
      state.hosts.set(host.id, host);
      const { teams } = connect({ brokerState: state, now, requireHost: () => host, options: { assistantGroups: () => [group()] },
        assertAssociationOpen: () => {}, associationSource: (_, providerId, nativeSessionId) => ({ controllerId: 'mac', providerId, nativeSessionId }),
        prefixRecords: () => [], rpc: (() => { throw new Error('Unexpected RPC'); }) as never, hostNotes: {} as never });
      return { state, teams, act: (action: string, generation: number, extra = {}) => changeHold(state, 'mac', { action, generation, ...extra }) };
    };
    const team = seed.sub(), member = team.members[0]!, message = team.messages.find(item => item.to === member.id)!;
    return { open, member, saved: () => saved, claim: { action: 'claim' as const, teamId: team.id, memberId: member.id, messageId: message.id } };
  }
  it('keeps a stale poll from claiming, holds input only for selected seats and preserves the queue through recovery', async () => {
    const { open, member, claim } = await writer();
    const f = open(old);
    const view = await f.act('drain', 0, { seats: [seatKey(member)] });
    expect(JSON.stringify(view)).not.toContain(ask.objective);
    expect(view.seats.find(item => item.key === seatKey(member))?.queued).toContain(claim.messageId);
    expect(blocksInput(f.state, member, '{"type":"send_message"}')).toBe(true);
    expect(blocksInput(f.state, { ...member, nativeSessionId: 'other' }, '{"type":"send_message"}')).toBe(false);
    expect(blocksInput(f.state, member, '{"type":"interaction_response"}')).toBe(false);
    const restored = open(old, true);
    expect(JSON.stringify(await restored.teams.hostCall('mac', { action: 'poll' }))).not.toContain(claim.messageId);
    await expect(restored.teams.hostCall('mac', claim)).rejects.toThrow('maintenance');
    await expect(restored.act('resume_updated', 1, { targetRevision: old, acceptInterruption: true })).rejects.toThrow('Refresh');
    await expect(restored.act('cancel', 0)).rejects.toThrow('Refresh');
    await restored.act('cancel', 1);
    const claimed = await restored.teams.hostCall('mac', claim);
    await expect(open(old).teams.hostCall('mac', claim)).resolves.toEqual(claimed);
  });
  it('lets a claimed turn settle once while draining and refuses fencing an unresolved claim', async () => {
    const { open, claim, saved } = await writer();
    const f = open(old);
    await f.teams.hostCall('mac', claim);
    await f.act('drain', 0);
    await expect(open(old, true).teams.hostCall('mac', claim)).rejects.toThrow('maintenance');
    await expect(f.act('fence', 1, { localDrainConfirmed: true })).rejects.toThrow('Refresh');
    const { teamId, memberId } = claim;
    await f.teams.hostCall('mac', { ...claim, action: 'settle', outcome: 'accepted', acceptance: 'started' });
    const terminal = { action: 'sub_turn_end' as const, teamId, memberId, outcome: 'finished' as const, reportId: 'end1', tokens: 1234, text: 'Done' };
    await f.teams.hostCall('mac', terminal);
    const recovered = open(old, true);
    await expect(recovered.teams.hostCall('mac', terminal)).resolves.toMatchObject({ duplicate: true });
    expect(saved().chains).toMatchObject([{ turns: 1, usage: { tokens: 1234 } }]);
    expect(recovered.teams.unattended.usageOf().today).toMatchObject({ turns: 1, tokens: 1234 });
    expect(inventory(recovered.state, 'mac').seats.find(item => item.memberId === memberId)?.reports).toContain('end1');
  });
  it('pins a forced update under full drain and preserves an in-flight result across reconnect', async () => {
    const { open, claim, member, saved } = await writer();
    const f = open(old);
    await f.teams.hostCall('mac', claim);
    await f.act('drain', 0);
    const resume = { targetRevision: next, acceptInterruption: true };
    await expect(f.act('resume_updated', 1, resume)).rejects.toThrow('Refresh');
    const updated = open(next);
    await expect(updated.act('resume_updated', 1, { targetRevision: next })).rejects.toThrow('Refresh');
    const host = updated.state.hosts.get('mac')!;
    host.ready = false;
    await expect(updated.act('resume_updated', 1, resume)).rejects.toThrow('Refresh');
    host.ready = true;
    expect(blocksInput(updated.state, member, '{"type":"send_message"}')).toBe(true);
    await expect(updated.act('resume_updated', 1, resume)).resolves.toMatchObject({ generation: 2, revision: next, phase: 'open' });
    expect(blocksInput(updated.state, member, '{"type":"send_message"}')).toBe(false);
    await expect(open(old).teams.hostCall('mac', { action: 'poll' })).rejects.toThrow('isolated');
    await updated.teams.hostCall('mac', { ...claim, action: 'settle', outcome: 'accepted', acceptance: 'started' });
    const terminal = { action: 'sub_turn_end' as const, teamId: claim.teamId, memberId: claim.memberId,
      outcome: 'finished' as const, reportId: 'end1', tokens: 1234, text: 'Done' };
    await updated.teams.hostCall('mac', terminal);
    const restored = open(next, true);
    await expect(restored.teams.hostCall('mac', terminal)).resolves.toMatchObject({ duplicate: true });
    expect(saved().chains).toMatchObject([{ turns: 1, usage: { tokens: 1234 } }]);
    expect(restored.teams.unattended.usageOf().today).toMatchObject({ turns: 1, tokens: 1234 });
  });
  it('retains isolation after restart, permits the verified release and rejects a returning old writer', async () => {
    const { open } = await writer();
    const f = open(old);
    f.state.teams = [];
    await f.act('drain', 0);
    await expect(f.act('fence', 1)).rejects.toThrow('Refresh');
    await f.act('fence', 1, { localDrainConfirmed: true });
    const rejoined = open(old, true);
    await expect(rejoined.teams.hostCall('mac', { action: 'poll' })).rejects.toThrow('isolated');
    await expect(rejoined.act('release', 2, { targetRevision: old, localDrainConfirmed: true })).rejects.toThrow('Refresh');
    await expect(rejoined.act('release', 2, { targetRevision: next, localDrainConfirmed: true })).rejects.toThrow('Refresh');
    await open(next, true).act('release', 2, { targetRevision: next, localDrainConfirmed: true });
    await expect(open(next).teams.hostCall('mac', { action: 'poll' })).resolves.toEqual([]);
    await expect(open(old).teams.hostCall('mac', { action: 'poll' })).rejects.toThrow('isolated');
  });
});
