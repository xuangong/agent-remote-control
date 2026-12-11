import { describe, expect, it } from 'vitest';
import type { BotMove, FirstReplySummary, TaskView, WindowGroup } from '@orchardworks/agent-remote-protocol';
import type { Binding, Host } from './broker-types.js';
import { createPresenceService, PRESENCE_DEBOUNCE_MS, PRESENCE_TICK_MS } from './presence-service.js';
import { createTeamRoutes } from './team-routes.js';
import { routeFixture } from './test-utils/route-fixture.js';

const BOT = 'b_' + '1'.repeat(32);
const group = () => ({ window: { id: 'g', title: 'g', revision: 1, views: [{ id: 'v1', placement: 'primary', binding: { hostId: 'mac', providerId: 'claude', nativeSessionId: 'main', title: 'main' } }] },
  bots: { rank: 'm', members: { v1: { botId: BOT, name: 'Atlas' } } } }) as unknown as WindowGroup;

function fixture(options: { actions?: boolean; incidents?: boolean; bound?: boolean; moves?: BotMove[]; firstReply?: FirstReplySummary; subSessions?: TaskView[] } = {}) {
  let time = 1_000_000;
  const timers = new Map<number, { at: number; run(): void }>(); let nextTimer = 1;
  const states = new Map<string, { providerId: string; nativeSessionId: string; state: string; changedAt: number; resident?: true; openFailure?: string; staleWaiting?: true }>();
  const host = { id: 'mac', ready: true, socket: { readyState: 1 }, providers: [{ providerId: 'claude', displayName: 'Claude' }], sessionStates: { states }, ...(options.incidents === false ? {} : { incidents: true }),
    ...(options.actions === false ? {} : { presenceActions: true }) } as unknown as Host;
  // The Host a bot's sub-session runs on, apart from the bot's own.
  const linuxStates = new Map<string, { providerId: string; nativeSessionId: string; state: string; changedAt: number; resident?: true }>();
  const linux = { id: 'linux', ready: true, socket: { readyState: 1 }, providers: [{ providerId: 'claude', displayName: 'Claude' }], sessionStates: { states: linuxStates } } as unknown as Host;
  const hosts = [host, linux];
  const commands: unknown[] = [], calls: Array<{ path: string; body: unknown }> = [], attached: unknown[] = [], released: string[] = [];
  const bindings: Binding[] = options.bound === false ? [] : [{ hostId: 'mac', providerId: 'claude', nativeSessionId: 'main', agentId: 'agent-main' } as Binding];
  let attachFailure: Error | undefined;
  const service = createPresenceService({ groups: () => [group()], hosts: () => hosts, bindings: () => bindings, now: () => time,
    scheduler: { setTimeout: (run: () => void, ms: number) => { const id = nextTimer++; timers.set(id, { at: time + ms, run }); return id; }, clearTimeout: (id: unknown) => { timers.delete(id as number); } },
    ids: { uuid: () => `uuid-${calls.length + 1}-aaaa-bbbb`, token: () => 'token' },
    rpc: async (_host, _method, path, _session, body) => { calls.push({ path, body: JSON.parse(body ?? '{}') }); return { status: 200, body: JSON.stringify({ id: `inc-${calls.length}0000000` }) }; },
    warm: { command: (_host, command) => { commands.push(command); } },
    released: binding => { released.push(binding.agentId); },
    ...(options.moves ? { moves: (botId: string) => botId === BOT ? options.moves : undefined } : {}),
    ...(options.firstReply ? { firstReply: (botId: string) => botId === BOT ? options.firstReply : undefined } : {}),
    ...(options.subSessions ? { subSessions: (owner: { nativeSessionId: string }) => owner.nativeSessionId === 'main' ? options.subSessions!.map(view => ({ view, held: false })) : [] } : {}),
    attach: async (target, session) => {
      attached.push({ hostId: target.id, ...session });
      if (attachFailure) throw attachFailure;
      const binding = { hostId: target.id, ...session, agentId: 'agent-attached' } as Binding; bindings.push(binding); return binding;
    } });
  const report = (value: Partial<{ state: string; resident: true; openFailure: string; staleWaiting: true; changedAt: number }>) => states.set(JSON.stringify(['claude', 'main']), { providerId: 'claude', nativeSessionId: 'main', state: 'idle', changedAt: time, ...value });
  const run = (ms: number) => { time += ms; for (const [id, timer] of [...timers]) if (timer.at <= time) { timers.delete(id); timer.run(); } };
  return { service, host, linux, linuxStates, states, report, commands, calls, attached, released, failAttach: (error: Error) => { attachFailure = error; }, advance: (ms: number) => { time += ms; }, run, settle: async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); } };
}
const records = (f: ReturnType<typeof fixture>) => f.service.record(BOT)!;

describe('a bot walks dormant, online, working, needs you and offline (S1)', () => {
  it('records each change from what the Controller reports and the Host does', async () => {
    const f = fixture();
    f.report({}); f.service.refresh();
    expect(records(f).current).toMatchObject({ state: 'dormant', hostId: 'mac' });
    f.advance(1_000); f.report({ resident: true });
    expect(records(f).current).toMatchObject({ state: 'online' });
    f.advance(1_000); f.report({ state: 'running', resident: true });
    expect(records(f).current?.state).toBe('working');
    f.advance(1_000); f.report({ state: 'waiting', resident: true });
    expect(records(f).current?.state).toBe('needs_you');
    f.advance(1_000); f.host.sessionStates = undefined; f.host.ready = false; f.host.socket = undefined;
    expect(records(f).current).toMatchObject({ state: 'offline', reason: 'host_offline', abnormal: 'offline' });
    expect(records(f).history.map(item => item.to)).toEqual(['offline', 'needs_you', 'working', 'online', 'dormant']);
    expect(records(f).history[0]).toMatchObject({ from: 'needs_you', previousMs: 1_000 });
  });
  it('says nothing until the Controller has reported, and nothing for a bot that is not on the account', () => {
    const f = fixture();
    f.host.sessionStates = undefined;
    expect(f.service.record(BOT)).toEqual({ botId: BOT, actions: [], history: [] });
    expect(f.service.record('b_' + '9'.repeat(32))).toBeUndefined();
  });
  it('refreshes soon after a change, once for many, and again on every tick', () => {
    const f = fixture();
    f.report({ resident: true });
    f.service.changed(); f.service.changed();
    f.run(PRESENCE_DEBOUNCE_MS);
    expect(f.service.current(BOT)).toMatchObject({ state: 'online' });
    f.report({}); f.run(PRESENCE_TICK_MS - PRESENCE_DEBOUNCE_MS);
    expect(f.service.current(BOT)).toMatchObject({ state: 'dormant' });
    f.service.stop();
  });
});

describe('a bot whose sub-session works is online, on whichever Host it runs (S5)', () => {
  const sub = (state: TaskView['state'], hostId = 'linux') => ({ taskId: 't1', title: 'Build', state, worker: { hostId, providerId: 'claude', nativeSessionId: 'w1' },
    owner: { hostId: 'mac', providerId: 'claude', nativeSessionId: 'main' }, createdAt: 1, updatedAt: 1 }) as TaskView;
  const work = (f: ReturnType<typeof fixture>, value: { state: string; resident?: true }) => f.linuxStates.set(JSON.stringify(['claude', 'w1']), { providerId: 'claude', nativeSessionId: 'w1', changedAt: 1, ...value });

  it('is online, not dormant, while its sub-session on another Host works, and offers to prepare its own runtime', () => {
    const f = fixture({ subSessions: [sub('working')] });
    f.report({}); work(f, { state: 'running', resident: true });
    expect(records(f).current?.state).toBe('online');
    expect(records(f).actions).toEqual(['prepare']);
    f.report({ openFailure: 'native_exited' });
    expect(records(f).current?.state).toBe('online');
    expect(records(f).actions).toEqual(['retry']);
  });
  it('stays online while its own Host is offline and the sub-session works elsewhere', () => {
    const f = fixture({ subSessions: [sub('working')] });
    work(f, { state: 'running', resident: true });
    f.host.sessionStates = undefined; f.host.ready = false; f.host.socket = undefined;
    expect(records(f).current?.state).toBe('online');
  });
  it('counts a sub-session that just started its turn before its Team record follows, and stops counting it when its process is gone', () => {
    const subSessions = [sub('idle')], f = fixture({ subSessions });
    f.report({});
    work(f, { state: 'running', resident: true });
    expect(records(f).current?.state).toBe('online');
    subSessions[0] = sub('working');
    work(f, { state: 'idle' });
    expect(records(f).current?.state).toBe('dormant');
    work(f, { state: 'running', resident: true }); expect(records(f).current?.state).toBe('online');
    f.linux.sessionStates = undefined; f.linux.ready = false; f.linux.socket = undefined;
    expect(records(f).current?.state).toBe('dormant');
  });
  it('records the change within the debounce after a state report from the sub-session\'s Host', () => {
    const f = fixture({ subSessions: [sub('working')] });
    f.report({}); f.service.refresh();
    expect(f.service.current(BOT)?.state).toBe('dormant');
    work(f, { state: 'running', resident: true }); f.service.changed(); f.run(PRESENCE_DEBOUNCE_MS);
    expect(f.service.current(BOT)?.state).toBe('online');
    f.service.stop();
  });
});

describe('incidents for abnormal episodes (S4)', () => {
  it('writes one incident on the bot\'s Host when a session cannot be opened, with codes only, and links it', async () => {
    const f = fixture();
    f.report({ resident: true }); f.service.refresh();
    f.report({ openFailure: 'native_unresponsive' }); f.service.refresh(); await f.settle();
    expect(f.calls).toEqual([{ path: '/remote/incidents', body: { requestId: expect.stringMatching(/^presence-[a-zA-Z0-9]{1,24}$/), presence: { cause: 'offline', reason: 'open_failed', failure: 'native_unresponsive', providerId: 'claude' } } }]);
    expect(records(f).current).toMatchObject({ abnormal: 'offline', incidentId: 'inc-10000000', failure: 'native_unresponsive' });
    f.report({ openFailure: 'native_exited' }); f.service.refresh(); await f.settle();
    expect(f.calls).toHaveLength(1);
    f.report({ resident: true }); f.service.refresh();
    expect(records(f).current).not.toHaveProperty('abnormal');
  });
  it('writes a provider that went missing the same way, and none to a Host that offers no incidents', async () => {
    const f = fixture();
    f.report({}); f.host.providers = []; f.service.refresh(); await f.settle();
    expect(f.calls[0]!.body).toMatchObject({ presence: { cause: 'offline', reason: 'provider_unavailable' } });
    const g = fixture({ incidents: false });
    g.report({}); g.host.providers = []; g.service.refresh(); await g.settle();
    expect(g.calls).toEqual([]);
    expect(g.service.record(BOT)!.current).toMatchObject({ reason: 'provider_unavailable' });
    expect(g.service.record(BOT)!.current).not.toHaveProperty('incidentId');
  });
  it('finds a turn that made no progress for long, and a stale request that stayed', async () => {
    const f = fixture();
    f.report({ state: 'running', resident: true, changedAt: 1_000_000 }); f.service.refresh();
    f.advance(30 * 60_000); f.service.refresh(); await f.settle();
    expect(records(f).current).toMatchObject({ state: 'working', abnormal: 'stuck_working', incidentId: expect.any(String) });
    f.report({ state: 'waiting', resident: true, staleWaiting: true }); f.service.refresh();
    expect(records(f).current).not.toHaveProperty('abnormal');
    f.advance(2 * 60_000); f.service.refresh(); await f.settle();
    expect(records(f).current).toMatchObject({ state: 'needs_you', abnormal: 'stale_needs_you' });
    expect(f.calls.map(call => (call.body as { presence: { cause: string } }).presence.cause)).toEqual(['stuck_working', 'stale_needs_you']);
  });
  it('counts a stale request from when it came back, not from the first time one was seen', () => {
    const f = fixture();
    f.report({ state: 'waiting', resident: true, staleWaiting: true }); f.service.refresh();
    f.report({ state: 'waiting', resident: true }); f.service.refresh();
    f.advance(5 * 60_000); f.report({ state: 'waiting', resident: true, staleWaiting: true }); f.service.refresh();
    expect(records(f).current).not.toHaveProperty('abnormal');
  });
});

describe('the owner\'s actions (S2, S3)', () => {
  it('offers prepare to a dormant bot, retry to one that cannot open, release to an online one, and nothing otherwise', () => {
    const f = fixture();
    f.report({}); expect(records(f).actions).toEqual(['prepare']);
    f.report({ openFailure: 'native_exited' }); expect(records(f).actions).toEqual(['retry']);
    f.report({ resident: true }); expect(records(f).actions).toEqual(['release']);
    f.report({ state: 'running', resident: true }); expect(records(f).actions).toEqual([]);
    f.host.providers = []; f.report({}); expect(records(f).actions).toEqual([]);
  });
  it('offers none to a Controller that does not take commands, and answers 501 if one is tried', async () => {
    const f = fixture({ actions: false });
    f.report({}); expect(records(f).actions).toEqual([]);
    await expect(f.service.act(BOT, 'prepare')).rejects.toMatchObject({ status: 501, code: 'unsupported_command' });
  });
  it('hands a command to the warm set with the bot\'s session and agent, and refuses one that does not apply or a bot that is not there', async () => {
    const f = fixture();
    f.report({});
    expect((await f.service.act(BOT, 'prepare')).actions).toEqual(['prepare']);
    expect(f.commands).toEqual([{ action: 'prepare', sessionKey: 'claude:main', agentId: 'agent-main' }]);
    expect(f.attached).toEqual([]);
    await expect(f.service.act(BOT, 'release')).rejects.toMatchObject({ status: 409, code: 'presence_action_unavailable' });
    await expect(f.service.act('b_' + '9'.repeat(32), 'prepare')).rejects.toMatchObject({ status: 404 });
    f.host.socket = undefined; f.host.ready = false;
    await expect(f.service.act(BOT, 'prepare')).rejects.toMatchObject({ status: 409, code: 'host_offline' });
    expect(f.commands).toHaveLength(1);
  });
  it('refuses to let a working bot or one waiting for the person sleep, and says why', async () => {
    const f = fixture();
    f.report({ state: 'running', resident: true });
    await expect(f.service.act(BOT, 'release')).rejects.toMatchObject({ status: 409, code: 'presence_busy', message: expect.stringContaining('turn') });
    f.report({ state: 'waiting', resident: true });
    await expect(f.service.act(BOT, 'release')).rejects.toMatchObject({ status: 409, code: 'presence_busy', message: expect.stringContaining('waiting for you') });
    expect(f.commands).toEqual([]);
    expect(f.released).toEqual([]);
    f.report({ resident: true });
    await f.service.act(BOT, 'release');
    // The pages that show it stop holding the runtime before the Controller is told.
    expect(f.released).toEqual(['agent-main']);
    expect(f.commands).toEqual([{ action: 'release', sessionKey: 'claude:main', agentId: 'agent-main' }]);
  });
  it('prepares and retries a bot the Relay has not bound yet by attaching it as an open does, then hands the command over', async () => {
    const f = fixture({ bound: false });
    f.report({});
    expect(records(f).actions).toEqual(['prepare']);
    await f.service.act(BOT, 'prepare');
    expect(f.attached).toEqual([{ hostId: 'mac', providerId: 'claude', nativeSessionId: 'main' }]);
    expect(f.commands).toEqual([{ action: 'prepare', sessionKey: 'claude:main', agentId: 'agent-attached' }]);
    // Bound now: a second prepare does not attach again.
    await f.service.act(BOT, 'prepare');
    expect(f.attached).toHaveLength(1);
    const unbound = fixture({ bound: false });
    unbound.report({ openFailure: 'native_exited' });
    expect(records(unbound).actions).toEqual(['retry']);
    unbound.failAttach(Object.assign(new Error('The session could not be opened.'), { status: 503, code: 'native_exited' }));
    await expect(unbound.service.act(BOT, 'retry')).rejects.toMatchObject({ status: 503, code: 'native_exited' });
    expect(unbound.commands).toEqual([]);
  });
  it('offers no release to an online bot the Relay has not bound', () => {
    const f = fixture({ bound: false });
    f.report({ resident: true });
    expect(records(f).actions).toEqual([]);
  });
});

describe('the routes (owner only)', () => {
  function routes() {
    const f = fixture(), run = routeFixture();
    const route = createTeamRoutes({ access: run.access, brokerState: { teams: [] } as never, teams: {} as never, presence: f.service });
    return { f, run, route };
  }
  it('answers the record to the owner and nothing to a guest', async () => {
    const { f, run, route } = routes();
    f.report({});
    await expect(run.call(route, 'GET', `/v1/remote/bots/${BOT}/presence`)).resolves.toMatchObject({ status: 200, body: { botId: BOT, current: { state: 'dormant' }, actions: ['prepare'] } });
    await expect(run.call(route, 'GET', `/v1/remote/bots/${BOT}/presence`, undefined, 'guest')).rejects.toMatchObject({ status: 403, code: 'owner_required' });
    await expect(run.call(route, 'POST', `/v1/remote/bots/${BOT}/presence/actions`, { action: 'prepare' }, 'guest')).rejects.toMatchObject({ status: 403 });
    expect(f.commands).toEqual([]);
  });
  it('takes an action, refuses a wrong one, and says 404, 405 and 501 plainly', async () => {
    const { f, run, route } = routes();
    f.report({});
    await expect(run.call(route, 'POST', `/v1/remote/bots/${BOT}/presence/actions`, { action: 'prepare' })).resolves.toMatchObject({ status: 200, body: { botId: BOT } });
    expect(f.commands).toHaveLength(1);
    await expect(run.call(route, 'POST', `/v1/remote/bots/${BOT}/presence/actions`, { action: 'dance' })).rejects.toMatchObject({ status: 400 });
    await expect(run.call(route, 'POST', `/v1/remote/bots/${BOT}/presence/actions`, { action: 'release' })).rejects.toMatchObject({ status: 409, code: 'presence_action_unavailable' });
    await expect(run.call(route, 'GET', `/v1/remote/bots/b_${'9'.repeat(32)}/presence`)).rejects.toMatchObject({ status: 404 });
    await expect(run.call(route, 'POST', `/v1/remote/bots/${BOT}/presence`, {})).resolves.toMatchObject({ status: 405 });
    f.host.presenceActions = undefined;
    await expect(run.call(route, 'POST', `/v1/remote/bots/${BOT}/presence/actions`, { action: 'prepare' })).rejects.toMatchObject({ status: 501, code: 'unsupported_command' });
  });
});

describe('the moves in the status log (bot-migration.md, M16)', () => {
  it('gives the bot\'s moves with its record, newest first as kept, and none for a bot that never moved', () => {
    const move: BotMove = { at: 5, from: { hostId: 'mac', providerId: 'claude', nativeSessionId: 'main-0' }, to: { hostId: 'mac', providerId: 'claude', nativeSessionId: 'main' }, by: 'person' };
    expect(fixture({ moves: [move] }).service.record(BOT)!.moves).toEqual([move]);
    expect(fixture().service.record(BOT)).not.toHaveProperty('moves');
  });
  it('gives how long the person waits for the bot\'s first word with its record, and nothing before the first measured turn', () => {
    const firstReply = { medianMs: 3000, p90Ms: 8000, lastMs: 2000, turns: 12 };
    expect(fixture({ firstReply }).service.record(BOT)!.firstReply).toEqual(firstReply);
    expect(fixture().service.record(BOT)).not.toHaveProperty('firstReply');
  });
});

describe('the move routes (bot-migration.md, M5)', () => {
  const routes = () => {
    const started: unknown[] = [], run = routeFixture();
    const status = { botId: BOT, current: { hostId: 'mac', providerId: 'claude' }, moves: [] };
    const migrations = { status: (botId: string) => ({ ...status, botId }), check: async (botId: string, target: unknown) => { started.push({ check: botId, target }); return { ready: true, checks: [] }; }, start: async (botId: string, target: unknown, by: string) => { started.push({ botId, target, by }); return { ...status, move: { phase: 'checkpoint' } }; } };
    return { started, run, route: createTeamRoutes({ access: run.access, brokerState: { teams: [] } as never, teams: { migrations } as never }) };
  };
  it('reads the move and starts one for the owner, with a computer, an agent and a folder', async () => {
    const { started, run, route } = routes();
    await expect(run.call(route, 'GET', `/v1/remote/bots/${BOT}/move`)).resolves.toMatchObject({ status: 200, body: { botId: BOT, moves: [] } });
    await expect(run.call(route, 'POST', `/v1/remote/bots/${BOT}/move`, { hostId: 'linux', providerId: 'codex', cwd: '/work' })).resolves.toMatchObject({ status: 200, body: { move: { phase: 'checkpoint' } } });
    expect(started).toEqual([{ botId: BOT, target: { hostId: 'linux', providerId: 'codex', cwd: '/work' }, by: 'person' }]);
  });
  it('checks the target folder the owner picks, read-only', async () => {
    const { started, run, route } = routes();
    await expect(run.call(route, 'GET', `/v1/remote/bots/${BOT}/move/check?hostId=linux&providerId=codex&cwd=%2Fwork`)).resolves.toMatchObject({ status: 200, body: { ready: true } });
    expect(started).toEqual([{ check: BOT, target: { hostId: 'linux', providerId: 'codex', cwd: '/work' } }]);
    await expect(run.call(route, 'GET', `/v1/remote/bots/${BOT}/move/check?hostId=linux`)).rejects.toMatchObject({ status: 400 });
    await expect(run.call(route, 'POST', `/v1/remote/bots/${BOT}/move/check`, {})).resolves.toMatchObject({ status: 405 });
    await expect(run.call(route, 'GET', `/v1/remote/bots/${BOT}/move/check?hostId=linux&providerId=codex&cwd=%2Fwork`, undefined, 'guest')).rejects.toMatchObject({ status: 403 });
  });
  it('refuses a guest, a malformed target and another method', async () => {
    const { started, run, route } = routes();
    await expect(run.call(route, 'GET', `/v1/remote/bots/${BOT}/move`, undefined, 'guest')).rejects.toMatchObject({ status: 403 });
    await expect(run.call(route, 'POST', `/v1/remote/bots/${BOT}/move`, { hostId: 'linux' })).rejects.toMatchObject({ status: 400, code: 'invalid_request' });
    await expect(run.call(route, 'DELETE', `/v1/remote/bots/${BOT}/move`)).resolves.toMatchObject({ status: 405 });
    expect(started).toEqual([]);
  });
});
