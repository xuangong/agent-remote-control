import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { AgentMessageOptions } from '@orchardworks/agent-provider-sdk';
import { routineText, type TeamHostCall } from '@orchardworks/agent-remote-protocol';
import type { AgentSnapshotPayload, NativeSessionRef, Team, TeamMessage } from '@orchardworks/agent-remote-protocol';
import { createOperationCache, createOperationExecutor, TeamRequestRefused, type SessionWireAgent } from '@orchardworks/agent-session-runtime';
import { TeamBroker } from '@orchardworks/agent-relay-core/testing';
import type { SavedTeam } from '@orchardworks/agent-relay-core/testing';
import { attachScripted, boundary, item, ScriptedSession } from './test-utils/journal-scripted-session.js';
import { TeamRuntime, type TeamRuntimeAccess } from './team.js';

const pendingApproval: AgentSnapshotPayload['pendingInteractions'][number] = { requestId: 'approval', kind: 'tool_approval', toolCallId: 'call', toolName: 'shell', summary: 'Run', detail: { type: 'shell', command: 'pwd' }, allowedDecisions: ['allow', 'deny'], allowScopes: ['once'] };

async function fixture(options: { observe?: boolean; resident?: () => boolean; workspace?: (directory: string) => string | undefined; claim?: (message: TeamMessage) => unknown; poll?: (teams: unknown[]) => unknown[]; teamDeltas?: true } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'team-dispatch-')), cache = createOperationCache();
  const ref = (nativeSessionId: string): NativeSessionRef => ({ controllerId: 'controller', providerId: 'fixture', nativeSessionId });
  const payload: AgentSnapshotPayload = {
    id: 'worker', providerId: 'fixture', status: 'idle', createdAt: '2026-10-20', updatedAt: '2026-10-20', activeTurn: null, pendingInteractions: [],
    capabilities: { history: false, sendMessage: true, steer: false, queueMessage: false, cancel: false, readResource: false, interactions: { question: false, toolApproval: false, planApproval: false } },
    runtimeInfo: { providerId: 'fixture', sessionId: 'worker', status: 'idle', cwd: directory, connection: { state: 'connected' } },
  };
  const deliveries: Array<{ text: string; delivery: AgentMessageOptions['delivery'] }> = [], acquired: string[] = [];
  let acceptance: 'started' | 'queued' | 'handled' = 'handled', lastOptions: AgentMessageOptions | undefined;
  const agents = new Map<string, SessionWireAgent>();
  function agent(id: string): SessionWireAgent {
    let value = agents.get(id);
    if (!value) {
      value = {
        agentId: id,
        snapshot: () => ({ protocolVersion: '1.8.0', type: 'agent_snapshot', payload: structuredClone(payload) }),
        subscribe: () => () => {}, async fetchTimeline() { throw new Error('Unexpected history read'); }, async respondToInteraction(requestId) { payload.pendingInteractions = payload.pendingInteractions.filter(request => request.requestId !== requestId); },
        async sendMessage(text, options) { deliveries.push({ text, delivery: options?.delivery }); lastOptions = options; return { disposition: acceptance }; },
      };
      agents.set(id, value);
    }
    return value;
  }
  let state: SavedTeam[] = [], runtime: TeamRuntime, changeOnAdmission: 'connection' | 'route' | undefined, current = true;
  const broker = new TeamBroker({ read: () => state, now: Date.now, assertHost() {}, resolveSession: (_host, _provider, id) => ref(id),
    tasks: { capable: () => true, assertHost() {} }, assistants: { groups: () => [], capable: () => true },
    async change(update) { const draft = structuredClone(state), result = structuredClone(update(draft)); state = draft; return result; },
    async createSeat(_host, seat) { return runtime.create(seat); },
  });
  const access: TeamRuntimeAccess = {
    controllerId: 'controller', available: () => true, supportedProviders: () => ['fixture'], tasks: () => true,
    sessionRouting: { resolve: anchor => ({ anchor, target: anchor, operationIds: [] }), assertCurrent: (anchor, target) => { if (!current || anchor.nativeSessionId !== target.nativeSessionId) throw new Error('Wrong recipient'); } },
    async create() { return 'worker'; }, async acquire(_provider, id) { acquired.push(id); return { agent: agent(id), release() {} }; },
    ...(options.observe ? { liveSnapshot: () => options.resident?.() ? payload : undefined } : {}),
    ...(options.resident ? { resident: options.resident } : {}),
    ...(options.teamDeltas ? { teamDeltas: () => true } : {}),
    ...(options.workspace ? { workspace: async () => options.workspace!(directory) } : {}),
    execute: createOperationExecutor(cache, 'team-test', { admit: () => { if (changeOnAdmission === 'connection') payload.runtimeInfo.connection = { state: 'reconnecting' }; if (changeOnAdmission === 'route') current = false; } }),
  };
  // The Relay as the Host reaches it: a claim's answer can be lost after the Relay made the claim, and a Relay before repeated claims refuses one.
  let lostClaimAnswers = 0, blockedSettlements = false, refusal: string | undefined;
  const polls: Array<{ cursor?: string; answer: unknown }> = [];
  const request = async (call: Parameters<TeamBroker['hostCall']>[1]) => {
    if (call.action === 'settle' && blockedSettlements) throw new Error('Team transport disconnected.');
    if (call.action === 'claim' && refusal && state.some(team => team.messages.some(item => item.id === call.messageId && item.status === 'dispatching'))) throw new TeamRequestRefused(409, refusal);
    const value = await broker.hostCall('host', call);
    if (call.action === 'claim' && lostClaimAnswers > 0) { lostClaimAnswers--; throw new Error('Team request timed out; query its operation before retrying.'); }
    if (call.action === 'claim' && options.claim) return options.claim(value as TeamMessage);
    if (call.action === 'poll') polls.push({ ...(call.cursor !== undefined ? { cursor: call.cursor } : {}), answer: value });
    return call.action === 'poll' && options.poll ? options.poll(value as unknown[]) : value;
  };
  runtime = new TeamRuntime(directory, access, request, 1000000);
  // A bot's inbox: its main session is the only seat, and what reaches the bot waits there between turns.
  const member = { id: 'bot', hostId: 'host', providerId: 'fixture', nativeSessionId: 'worker', role: 'requester' as const, name: 'Worker', responsibility: '', cwd: directory,
    creation: 'ready' as const, activity: 'idle' as const, summary: '', updatedAt: 1 };
  const source = { hostId: 'host', providerId: 'fixture', nativeSessionId: 'worker', title: 'Work' };
  const message: TeamMessage = { id: 'task', from: member.id, to: member.id, text: 'Read the result while working.', status: 'queued', createdAt: 1 };
  state = [{ id: 'team', operationId: 'inbox', revision: 1, source, title: 'Worker', status: 'active', members: [member], messages: [message], createdAt: 1, updatedAt: 1, inbox: { botId: `b_${'0'.repeat(32)}` } }];
  const bound = await runtime.create({ teamId: 'team', source, member: { ...member, creation: 'reserved' }, inbox: { botId: `b_${'0'.repeat(32)}` } });
  const team = state[0]!;
  return { runtime, access, sent: () => lastOptions, payload, deliveries, acquired, message, recipient: ref('worker'), directory, bound, member, source,
    /** The Relay's saved teams, as a test changes them. */
    teams: () => state,
    /** The bot's inbox holds nothing, and the busy its Host last reported stands. */
    lastReportedBusy() { state[0]!.messages = []; state[0]!.members[0]!.activity = 'busy'; acquired.length = 0; },
    acceptAs(value: typeof acceptance) { acceptance = value; },
    withdrawLast() { lastOptions?.onWithdrawn?.({ reason: 'stopped' }); },
    settle: (outcome: 'rejected') => broker.hostCall('host', { action: 'settle', teamId: team.id, memberId: member.id, messageId: message.id, outcome, error: 'late' }),
    raceAdmission(change: 'connection' | 'route') { changeOnAdmission = change; },
    /** The answers of the next claims are lost after the Relay made them, as a claim slower than the Host's deadline is. */
    loseClaimAnswers(count: number) { lostClaimAnswers = count; },
    refuseRepeatedClaims(reason = 'Message is already claimed.') { refusal = reason; },
    resumeClaims() { refusal = undefined; },
    blockSettlements(blocked: boolean) { blockedSettlements = blocked; },
    /** The polls this Host sent, with the cursor each carried and the Relay's answer. */
    polls,
    /** The Controller restarts on the same saved seats. */
    async restart() {
      await runtime.close();
      const peer = process.env.ARC_DELIVERY_PEER;
      const Runtime = peer ? (await import(/* @vite-ignore */ join(peer, 'packages/agent-controller/src/team.ts'))).TeamRuntime : TeamRuntime;
      if (peer) expect(Runtime).not.toBe(TeamRuntime);
      runtime = new Runtime(directory, access, request, 1000000);
      return runtime;
    },
    endTeam() { state[0]!.status = 'archiving'; },
    read: async () => await broker.hostCall('host', { action: 'read', teamId: team.id, memberId: member.id }) as Team & { receipts: TeamMessage[] },
    async close() { await runtime.close(); await cache.close(); await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); },
  };
}

it.each(['direct', 'held', 'during claim'])('protects a streaming answer from both occupancy notices (%s)', async phase => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const start = Date.now();
  const session = new ScriptedSession('fake', 'worker', [boundary()]);
  session.capabilities.steer = true;
  const manager = await attachScripted(session, 'worker');
  const step = () => new Promise<void>(resolve => setImmediate(resolve));
  const beginReply = async () => { session.push(item('live', 'answer', 'The **')); await step(); };
  let claimed = false;
  const c = await fixture({ resident: () => true, async claim(message) {
    if (!claimed && phase === 'during claim') await beginReply();
    claimed = true;
    return message;
  } });
  try {
    c.lastReportedBusy();
    c.access.acquire = async () => ({ agent: manager, release() {} });
    if (phase === 'direct') c.access.liveSnapshot = () => manager.snapshot().payload;
    session.push({ type: 'observation', sourceKey: 'running', occurredAt: Date.now(), delivery: 'live',
      event: { type: 'runtime_updated', provider: 'fake', runtimeInfo: { ...await session.runtimeInfo(), status: 'running' } } });
    session.push({ type: 'observation', sourceKey: 'start', occurredAt: start, delivery: 'live',
      event: { type: 'turn_started', provider: 'fake', turnId: 'turn-1' } });
    await step();
    if (phase !== 'during claim') await beginReply();
    for (const elapsed of [0, 30_000, 60_000, 120_001]) {
      vi.setSystemTime(start + elapsed);
      await c.runtime.tick();
      await c.runtime.tick();
      if (elapsed === 30_000) session.push(item('live', 'answer', 'same'));
      if (elapsed === 60_000) session.push(item('live', 'answer', ' same** answer.', { completes: true }));
      await step();
    }
    expect(session.sent).toEqual([]);
    expect(manager.fetchTimeline({ agentId: 'worker', requestId: 'read', direction: 'tail', limit: 10 }).payload.entries.map(row => row.item))
      .toMatchObject([{ type: 'assistant_message', text: 'The **same same** answer.' }]);
    expect(c.teams()[0]!.inbox!.busyViolations).toEqual([start]);
    c.teams()[0]!.messages.push({ ...c.message, steer: true });
    await c.runtime.tick();
    expect(session.sent).toEqual([c.message.text]);
    session.push({ type: 'observation', sourceKey: 'idle', occurredAt: Date.now(), delivery: 'live',
      event: { type: 'runtime_updated', provider: 'fake', runtimeInfo: { ...await session.runtimeInfo(), status: 'idle' } } });
    session.push({ type: 'observation', sourceKey: 'end', occurredAt: Date.now(), delivery: 'live',
      event: { type: 'turn_completed', provider: 'fake', turnId: 'turn-1' } });
    await step();
    await c.runtime.tick();
    await c.runtime.tick();
    expect(session.sent).toHaveLength(1);
    expect(c.teams()[0]!.messages.filter(m => m.status === 'queued')).toEqual([]);
  } finally { vi.useRealTimers(); await c.close(); await manager.close(); }
});

it.each(['interaction without active turn', 'reconnecting', 'unsupported', 'starting', 'closed'] as const)('keeps %s recipients queued without poisoning the later native operation', async blocked => {
  const context = await fixture();
  try {
    if (blocked === 'interaction without active turn') { context.payload.pendingInteractions = [structuredClone(pendingApproval)]; context.payload.activeTurn = null; context.payload.status = 'waiting'; }
    if (blocked === 'reconnecting') context.payload.runtimeInfo.connection = { state: 'reconnecting' };
    if (blocked === 'unsupported') context.payload.capabilities.sendMessage = false;
    if (blocked === 'closed') context.payload.status = 'closed';
    if (blocked === 'starting') context.payload.status = 'starting';
    await context.runtime.tick();
    expect((await context.read()).messages.find(message => message.id === context.message.id)?.status).toBe('queued');
    expect(context.deliveries).toEqual([]);
    context.payload.pendingInteractions = []; context.payload.runtimeInfo.connection = { state: 'connected' };
    context.payload.status = 'idle'; context.payload.activeTurn = null; context.payload.capabilities.sendMessage = true;
    await context.runtime.tick();
    expect((await context.read()).receipts.find(receipt => receipt.id === context.message.id)).toMatchObject({ status: 'accepted', acceptance: 'handled' });
    expect(context.deliveries).toEqual([{ text: expect.stringContaining('Read the result while working.'), delivery: 'immediate' }]);
  } finally { await context.close(); }
}, 5000);

it('delivers past a field a newer Relay adds and past a team it cannot read, so neither holds the Host\'s deliveries (item 113)', async () => {
  // A newer Relay's poll: the bot's team carries fields this Controller does not name, at its top and inside a message, and another team is not one it can read.
  const context = await fixture({ poll: teams => [
    ...teams.map(team => ({ ...(team as Team), carry: { run: 28 }, messages: (team as Team).messages.map(message => ({ ...message, heldUntil: 1 })) })),
    { id: 'future', kind: 'something new' }] });
  try {
    await context.runtime.tick();
    expect(context.deliveries).toEqual([{ text: 'Read the result while working.', delivery: 'immediate' }]);
    expect((await context.read()).receipts.find(receipt => receipt.id === context.message.id)).toMatchObject({ status: 'accepted', acceptance: 'handled' });
  } finally { await context.close(); }
}, 5000);

it('delivers the teams it reads while one stays unreadable, and keeps that team\'s seat until it reads it again (W37)', async () => {
  const unreadable = { on: true };
  // The second team is a task this Host holds the owner's seat of; while `unreadable.on`, the Relay sends it in a shape this Controller cannot read.
  const context = await fixture({ poll: teams => teams.map(team => unreadable.on && (team as Team).id === 'task' ? { ...(team as Team), title: '' } : team) });
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
  try {
    const leader = { ...context.member, id: 'leader', nativeSessionId: 'helper', role: 'leader' as const, name: 'Helper' }, owner = { ...context.member, id: 'owner' };
    const brief: TeamMessage = { id: 'task-result', from: leader.id, to: owner.id, text: 'The helper finished.', status: 'queued', createdAt: 1 };
    context.teams().push({ id: 'task', operationId: 'task', revision: 1, source: context.source, title: 'Help', status: 'active', members: [leader, owner], messages: [], createdAt: 1, updatedAt: 1,
      task: { title: 'Help', brief: 'Help out.', state: 'working', createdAt: 1, updatedAt: 1 } } as SavedTeam);
    await context.runtime.create({ teamId: 'task', source: context.source, member: { ...owner, creation: 'reserved' }, task: { title: 'Help' } });
    // The inbox's input is delivered beside the team it cannot read.
    await context.runtime.tick();
    expect(context.deliveries.map(item => item.text)).toEqual([expect.stringContaining('Read the result while working.')]);
    // Long past the time after which a team the Relay no longer lists is forgotten, the unreadable one is still listed: its seat stays.
    vi.setSystemTime(Date.now() + 11 * 60_000);
    await context.runtime.tick();
    unreadable.on = false;
    context.teams().find(team => team.id === 'task')!.messages.push(brief);
    await context.runtime.tick();
    expect(context.deliveries.map(item => item.text)).toContainEqual(expect.stringContaining('The helper finished.'));
  } finally { vi.useRealTimers(); await context.close(); }
}, 5000);

it.each(['running', 'waiting'] as const)('leaves input queued while the bot\'s turn is %s, and delivers between turns without answering its pending interaction', async status => {
  const context = await fixture();
  try {
    context.payload.status = status; context.payload.activeTurn = { turnId: 'active' };
    context.payload.capabilities.steer = true; context.payload.capabilities.queueMessage = true;
    context.payload.pendingInteractions = [structuredClone(pendingApproval)];
    await context.runtime.tick();
    expect(context.deliveries).toEqual([]);
    expect((await context.read()).messages.find(message => message.id === context.message.id)?.status).toBe('queued');
    context.payload.status = 'idle'; context.payload.activeTurn = null; context.payload.pendingInteractions = [];
    await context.runtime.tick();
    expect(context.deliveries).toEqual([{ text: 'Read the result while working.', delivery: 'immediate' }]);
    expect((await context.read()).receipts.find(receipt => receipt.id === context.message.id)).toMatchObject({ status: 'accepted', acceptance: 'handled' });
  } finally { await context.close(); }
}, 5000);

it.each(['connection', 'route'] as const)('settles a claim rejected by a %s change at cache admission instead of leaving an undeliverable queued message', async change => {
  const context = await fixture();
  try {
    context.raceAdmission(change);
    await context.runtime.tick();
    expect(context.deliveries).toEqual([]);
    const result = await context.read();
    expect(result.messages.some(message => message.id === context.message.id)).toBe(false);
    expect(result.receipts.find(receipt => receipt.id === context.message.id)).toMatchObject({ status: 'rejected', resolvedTarget: { nativeSessionId: 'worker' } });
    context.payload.runtimeInfo.connection = { state: 'connected' };
    await context.runtime.tick();
    expect(context.deliveries).toEqual([]);
  } finally { await context.close(); }
}, 5000);

it('polls with the cursor of the Relay\'s last answer and delivers from the Teams it merged (item 128)', async () => {
  const context = await fixture({ teamDeltas: true });
  try {
    await context.runtime.tick();
    expect(context.deliveries.map(item => item.text)).toEqual([context.message.text]);
    await context.runtime.tick();
    const [first, second] = context.polls.slice(-2) as Array<{ cursor?: string; answer: { cursor: string; full?: true; teams: unknown[] } }>;
    expect(context.polls[0]).toMatchObject({ cursor: '', answer: { full: true } });
    expect(second!.cursor).toBe(first!.answer.cursor);
    expect(second!.answer.full).toBeUndefined();
    expect((await context.read()).receipts.find(receipt => receipt.id === context.message.id)).toMatchObject({ status: 'accepted' });
    // The bot's turn ended: the next answer carries its seat idle, and once nothing changes the answers are empty.
    await context.runtime.tick();
    expect(context.polls.at(-1)!.answer).toMatchObject({ teams: [expect.objectContaining({ members: [expect.objectContaining({ activity: 'idle' })] })], left: [] });
    await context.runtime.tick();
    expect(context.polls.at(-1)!.answer).toMatchObject({ teams: [], left: [] });
    expect(context.deliveries).toHaveLength(1);
  } finally { await context.close(); }
}, 5000);

it.each([{ id: 'other' }, { text: undefined }, { to: 'other' }, { status: 'canceled' }])('holds a mixed-version claim with inconsistent evidence %o without losing its neighbor', async patch => {
  const c = await fixture({ claim: row => row.id === 'task' ? { ...row, ...patch } : row });
  try {
    c.teams()[0]!.messages.push({ ...c.message, id: 'ordinary', text: 'Ordinary.' });
    await c.runtime.tick();
    expect(c.deliveries.map(row => row.text)).toEqual(['Ordinary.']);
    expect((await c.read()).receipts.find(row => row.id === c.message.id)).toMatchObject({ status: 'rejected' });
  } finally { await c.close(); }
});

it('clears a lost claim for a restored delivery on an idle seat without starting the session', async () => {
  const c = await fixture({ observe: true });
  try {
    c.loseClaimAnswers(1);
    await c.runtime.tick();
    expect(c.runtime.hasUnsettledRecipient(c.recipient)).toBe(true);
    const team = c.teams()[0]!;
    team.members[0]!.activity = 'idle';
    Object.assign(team.messages[0]!, { status: 'canceled', error: 'Restore canceled delivery pending receipt verification.' });
    c.acquired.length = 0;
    const runtime = await c.restart();
    await runtime.tick();
    expect(runtime.hasUnsettledRecipient(c.recipient)).toBe(false);
    expect(c.acquired).toEqual([]);
    expect(c.deliveries).toEqual([]);
  } finally { await c.close(); }
});

it('isolates a restored delivery with an unknown local effect without blocking maintenance or clearing the succession fence', async () => {
  const c = await fixture();
  try {
    c.blockSettlements(true);
    await c.runtime.tick();
    await c.runtime.close();
    const path = join(c.directory, 'seats.json');
    const seats = JSON.parse(await readFile(path, 'utf8'));
    seats[0].receipts[c.message.id].status = 'dispatching';
    delete seats[0].receipts[c.message.id].acceptance;
    await writeFile(path, JSON.stringify(seats));
    const team = c.teams()[0]!;
    Object.assign(team.messages[0]!, { status: 'canceled', error: 'Restore canceled delivery pending receipt verification.' });
    team.messages.push({ ...c.message, id: 'ordinary', text: 'Ordinary.' });
    c.blockSettlements(false);
    const runtime = await c.restart();
    await runtime.tick();
    expect(c.deliveries.map(row => row.text)).toEqual([c.message.text, 'Ordinary.']);
    expect(runtime.hasUnsettledRecipient(c.recipient)).toBe(true);
    expect(runtime.maintenanceStatus().seats[0]?.unsettled).toBe(false);
    expect((await c.read()).messages.find(row => row.id === c.message.id)?.status).toBe('canceled');
    const restored = await c.restart();
    await restored.tick();
    expect(restored.maintenanceStatus().seats[0]?.unsettled).toBe(false);
    expect(c.deliveries).toHaveLength(2);
  } finally { await c.close(); }
});

it('reconciles restore overflow when all 200 poll entries belong to active messages', async () => {
  const c = await fixture();
  try {
    c.blockSettlements(true);
    await c.runtime.tick();
    c.blockSettlements(false);
    const team = c.teams()[0]!;
    Object.assign(team.messages[0]!, { status: 'canceled', error: 'Restore canceled delivery pending receipt verification.' });
    for (let i = 0; i < 200; i++) team.messages.push({ ...c.message, id: 'active-' + i });
    c.payload.status = 'waiting';
    c.payload.pendingInteractions = [structuredClone(pendingApproval)];
    const runtime = await c.restart();
    await runtime.tick();
    const result = await c.read();
    expect(result.messages).toHaveLength(200);
    expect(result.messages.every(item => item.status === 'queued')).toBe(true);
    expect(result.receipts.find(item => item.id === c.message.id)).toMatchObject({ status: 'accepted', acceptance: 'handled' });
    expect(c.deliveries).toHaveLength(1);
  } finally { await c.close(); }
});

it('fences a mixed-version Host reclaiming a stale poll after recovery and still delivers ordinary input', async () => {
  const c = await fixture({ poll: teams => {
    const copy = structuredClone(teams) as Team[];
    const row = copy[0]!.messages.find(item => item.id === 'task');
    if (row?.status === 'canceled') Object.assign(row, { status: 'dispatching', text: 'Stale poll.' });
    return copy;
  } });
  try {
    c.loseClaimAnswers(1);
    await c.runtime.tick();
    const team = c.teams()[0]!;
    Object.assign(team.messages[0]!, { status: 'canceled', error: 'Restore canceled delivery pending receipt verification.' });
    team.messages.push({ ...c.message, id: 'ordinary', text: 'Ordinary.' });
    const runtime = await c.restart();
    await runtime.tick();
    await runtime.tick();
    expect(c.deliveries.map(row => row.text)).toEqual(['Ordinary.']);
    expect((await c.read()).messages.find(row => row.id === c.message.id)?.status).toBe('canceled');
  } finally { await c.close(); }
});

it('uses the verified claim body after a lost answer and restart with a stale poll', async () => {
  const c = await fixture({ poll: teams => {
    const copy = structuredClone(teams) as Team[];
    for (const row of copy[0]!.messages) row.text = 'Stale poll.';
    return copy;
  } });
  try {
    c.loseClaimAnswers(1);
    await c.runtime.tick();
    const runtime = await c.restart();
    await runtime.tick();
    await runtime.tick();
    expect(c.deliveries.map(row => row.text)).toEqual([c.message.text]);
    const seats = JSON.parse(await readFile(join(c.directory, 'seats.json'), 'utf8'));
    expect(seats[0].receipts[c.message.id].text).toBe(c.message.text);
  } finally { await c.close(); }
});

it('settles a post-backup receipt across repeated restores without replay or blocking ordinary input', async () => {
  const c = await fixture();
  try {
    const backup = { ...c.message, status: 'canceled' as const, text: 'Filtered input.', error: 'Restore canceled delivery pending receipt verification.' };
    c.blockSettlements(true);
    await c.runtime.tick();
    c.blockSettlements(false);
    for (let i = 0; i < 2; i++) {
      const team = c.teams()[0]!;
      delete team.deliveryReceipts;
      team.messages = [{ ...backup }, { ...c.message, id: 'ordinary' + i, text: 'Ordinary ' + i }];
      const runtime = await c.restart();
      await runtime.tick();
      expect((await c.read()).receipts.find(row => row.id === backup.id)).toMatchObject({ status: 'accepted', acceptance: 'handled' });
    }
    expect(c.deliveries.map(row => row.text)).toEqual([c.message.text, 'Ordinary 0', 'Ordinary 1']);
  } finally { await c.close(); }
});

it('claims a message again when the answer to its claim was lost, and delivers it once (item 128)', async () => {
  const context = await fixture();
  try {
    context.loseClaimAnswers(1);
    await context.runtime.tick();
    expect(context.deliveries).toEqual([]);
    expect((await context.read()).messages.find(message => message.id === context.message.id)).toMatchObject({ status: 'dispatching' });
    await context.runtime.tick();
    await context.runtime.tick();
    expect(context.deliveries.map(item => item.text)).toEqual([context.message.text]);
    expect((await context.read()).receipts.find(receipt => receipt.id === context.message.id)).toMatchObject({ status: 'accepted' });
  } finally { await context.close(); }
}, 5000);

it('claims a message again after a Controller restart cut the claim\'s answer, and delivers it once (item 128)', async () => {
  const context = await fixture();
  try {
    context.loseClaimAnswers(1);
    await context.runtime.tick();
    const restarted = await context.restart();
    await restarted.tick();
    await restarted.tick();
    expect(context.deliveries.map(item => item.text)).toEqual([context.message.text]);
    expect((await context.read()).receipts.find(receipt => receipt.id === context.message.id)).toMatchObject({ status: 'accepted' });
  } finally { await context.close(); }
}, 5000);

it.each(['unknown', 'dispatching'] as const)('never resends a legacy %s delivery without durable pre-dispatch evidence', async status => {
  const context = await fixture({ teamDeltas: true });
  try {
    Object.assign(context.teams()[0]!.messages[0]!, { status, resolvedTarget: context.recipient });
    const runtime = await context.restart();
    await runtime.tick();
    await runtime.tick();
    expect(context.deliveries).toEqual([]);
    expect((await context.read()).messages.find(message => message.id === context.message.id)?.status).toBe('unknown');
  } finally { await context.close(); }
}, 5000);

it('replays only settlement after the native recipient accepted and the Controller restarted offline', async () => {
  const context = await fixture({ teamDeltas: true });
  try {
    context.blockSettlements(true);
    await context.runtime.tick();
    expect(context.deliveries).toHaveLength(1);
    expect((await context.read()).messages.find(message => message.id === context.message.id)?.status).toBe('dispatching');
    const runtime = await context.restart();
    context.blockSettlements(false);
    await runtime.tick();
    await runtime.tick();
    expect(context.deliveries).toHaveLength(1);
    expect((await context.read()).receipts.find(receipt => receipt.id === context.message.id)).toMatchObject({ status: 'accepted', acceptance: 'handled' });
  } finally { await context.close(); }
}, 5000);

it('retains the pending claim during a maintenance hold and delivers it once after release and restart', async () => {
  const context = await fixture({ teamDeltas: true });
  try {
    context.loseClaimAnswers(1);
    await context.runtime.tick();
    expect(context.runtime.maintenanceStatus().seats[0]?.unsettled).toBe(true);
    context.refuseRepeatedClaims('Team delivery is paused for maintenance.');
    await context.runtime.tick();
    expect(context.deliveries).toEqual([]);
    expect((await context.read()).messages.find(message => message.id === context.message.id)?.status).toBe('dispatching');
    const restarted = await context.restart();
    context.resumeClaims();
    await restarted.tick();
    await restarted.tick();
    expect(context.deliveries.map(item => item.text)).toEqual([context.message.text]);
    expect(restarted.maintenanceStatus().seats[0]?.unsettled).toBe(false);
  } finally { await context.close(); }
}, 5000);

it('reports a message undelivered, never unknown, when a Relay that takes no repeated claim refuses it again (item 128)', async () => {
  const context = await fixture();
  try {
    context.loseClaimAnswers(1);
    await context.runtime.tick();
    context.refuseRepeatedClaims();
    await context.runtime.tick();
    expect(context.deliveries).toEqual([]);
    expect((await context.read()).receipts.find(receipt => receipt.id === context.message.id)).toMatchObject({ status: 'rejected', error: expect.stringContaining('not delivered') });
  } finally { await context.close(); }
}, 5000);

it('reports a claimed message that was never sent undelivered once its Team is ending (item 128)', async () => {
  const context = await fixture();
  try {
    context.loseClaimAnswers(1);
    await context.runtime.tick();
    context.endTeam();
    await context.runtime.tick();
    expect(context.deliveries).toEqual([]);
    expect((await context.read()).receipts.find(receipt => receipt.id === context.message.id)).toMatchObject({ status: 'rejected', error: expect.stringContaining('before its Team ended') });
  } finally { await context.close(); }
}, 5000);

it('reports a queued message withdrawn by stopping its recipient as undelivered and releases the recipient', async () => {
  const context = await fixture();
  try {
    context.acceptAs('queued');
    await context.runtime.tick();
    expect((await context.read()).messages.find(message => message.id === context.message.id)).toMatchObject({ status: 'accepted', acceptance: 'queued' });
    expect(context.runtime.hasUnsettledRecipient(context.recipient)).toBe(true);
    context.withdrawLast();
    await expect.poll(async () => (await context.read()).receipts.find(receipt => receipt.id === context.message.id)?.status).toBe('rejected');
    expect((await context.read()).receipts.find(receipt => receipt.id === context.message.id)).toMatchObject({ error: expect.stringContaining('stopped before this message ran') });
    expect(context.runtime.hasUnsettledRecipient(context.recipient)).toBe(false);
    await context.runtime.tick();
    expect(context.deliveries).toHaveLength(1);
  } finally { await context.close(); }
}, 5000);

it.each(['started', 'handled'] as const)('keeps a message %s by its recipient delivered when a withdrawal arrives late', async disposition => {
  const context = await fixture();
  try {
    context.acceptAs(disposition);
    await context.runtime.tick();
    context.withdrawLast();
    await context.runtime.tick();
    expect((await context.read()).receipts.find(receipt => receipt.id === context.message.id)).toMatchObject({ status: 'accepted', acceptance: disposition });
    await expect(context.settle('rejected')).rejects.toThrow(/already settled/);
  } finally { await context.close(); }
}, 5000);

it.each([[false, 'is reported idle and not opened again (let sleep)'], [true, 'is held to watch its turn']] as const)('a bot whose last report was busy, with nothing to deliver, resident %s, %s', async (resident, _outcome) => {
  const context = await fixture({ resident: () => resident });
  try {
    context.lastReportedBusy();
    await context.runtime.tick();
    expect(context.acquired).toEqual(resident ? ['worker'] : []);
    expect((await context.read()).members[0]!.activity).toBe('idle');
  } finally { await context.close(); }
}, 5000);

it('clears an old approval without waking a released inbox and delivers new work exactly once', async () => {
  const context = await fixture({ observe: true, resident: () => false });
  try {
    context.lastReportedBusy();
    context.teams()[0]!.inbox!.waiting = true;
    await context.runtime.tick();
    expect(context.acquired).toEqual([]);
    expect(context.teams()[0]!.inbox!.waiting).toBeUndefined();
    context.teams()[0]!.messages.push(context.message);
    await context.runtime.tick();
    await context.runtime.tick();
    expect(context.acquired).toEqual(['worker']);
    expect(context.deliveries).toEqual([{ text: context.message.text, delivery: 'immediate' }]);
    expect((await context.read()).receipts).toContainEqual(expect.objectContaining({ id: context.message.id, acceptance: 'handled' }));
  } finally { await context.close(); }
}, 5000);

it('observes maintenance on a resident session and stops reporting idle when it leaves memory', async () => {
  let resident = true;
  const c = await fixture({ observe: true, resident: () => resident });
  try {
    expect(c.runtime.maintenanceStatus().seats[0]?.live).toMatchObject({ active: false, pending: 0 });
    c.payload.pendingInteractions = [structuredClone(pendingApproval)];
    expect(c.runtime.maintenanceStatus().seats[0]?.live).toMatchObject({ pending: 1 });
    resident = false;
    expect(c.runtime.maintenanceStatus().seats[0]?.live).toBeNull();
    expect(c.acquired).toEqual([]);
    expect(c.polls).toEqual([]);
  } finally { await c.close(); }
});

it.each([true, false])('live observation binds an inbox without acquiring a runtime (resident %s)', async resident => {
  const context = await fixture({ observe: true, resident: () => resident, workspace: () => undefined });
  try {
    expect(context.acquired).toEqual([]);
    expect(context.bound.creation).toBe('ready');
    expect(context.bound.cwd).toBe(resident ? context.directory : undefined);
  } finally { await context.close(); }
}, 5000);

it.each([[false, 'is not opened: its working directory is the one its provider recorded'], [true, 'is read where it runs']] as const)('binding a bot\'s inbox seat whose runtime is resident %s %s', async (resident, _outcome) => {
  const context = await fixture({ resident: () => resident, workspace: directory => join(directory, 'recorded') });
  try {
    expect(context.acquired).toEqual(resident ? ['worker'] : []);
    expect(context.bound.cwd).toBe(resident ? context.directory : join(context.directory, 'recorded'));
  } finally { await context.close(); }
}, 5000);

it('binding a bot\'s inbox seat whose runtime sleeps opens it only when its provider recorded no working directory', async () => {
  const context = await fixture({ resident: () => false, workspace: () => undefined });
  try {
    expect(context.acquired).toEqual(['worker']);
    expect(context.bound.cwd).toBe(context.directory);
  } finally { await context.close(); }
}, 5000);

it('retires the persisted inbox seat only after a sustained absence from the Relay', async () => {
  const context = await fixture();
  const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
  try {
    const saved = async () => JSON.parse(await readFile(join(context.directory, 'seats.json'), 'utf8'));
    context.teams()[0]!.status = 'archived';
    context.teams()[0]!.messages = [];
    await context.runtime.tick();
    expect(await saved()).toHaveLength(1);
    now.mockReturnValue(1000 + 11 * 60_000);
    await context.runtime.tick();
    expect(await saved()).toEqual([]);
  } finally { now.mockRestore(); await context.close(); }
});

it('reacquires the native session before claiming input when the held runtime disappeared during reconnect', async () => {
  let resident = true;
  const context = await fixture({ resident: () => resident });
  try {
    context.payload.runtimeInfo.connection = { state: 'reconnecting' };
    await context.runtime.tick();
    const before = context.acquired.length;
    resident = false;
    context.payload.runtimeInfo.connection = { state: 'connected' };
    await context.runtime.tick();
    expect(context.acquired.length).toBe(before + 1);
    expect(context.deliveries).toHaveLength(1);
  } finally { await context.close(); }
}, 5000);

it.each([false, true])('retries the same native receipt after restart only with original idle evidence (handoff: %s)', async handoff => {
  const c = await fixture();
  let runtime: TeamRuntime | undefined;
  try {
    await c.runtime.close();
    const providerId = 'codex', target = { ...c.recipient, providerId }, chain = 'c_0123456789abcdef';
    const source = { ...c.source, providerId }, member = { ...c.member, id: 'codex-seat', providerId };
    const message: TeamMessage = { ...c.message, from: member.id, to: member.id, chain, routineTurn: true,
      text: routineText({ name: 'Inspection', detail: 'run 1', quiet: true }) };
    const team = { ...c.teams()[0]!, id: 'codex-inbox', source, members: [member], messages: [message] };
    let idle = false, delivered = false, supported = true, cleanups = 0;
    const previous = { id: 'before', tokens: 90, parts: { input: 90 } };
    const current = { id: 'native-turn', tokens: 100, parts: { input: 96, output: 4 } };
    let available = false, moved = false, detached = false;
    const access = { ...c.access, sessionRouting: { ...c.access.sessionRouting, assertCurrent: () => {
      if (moved) throw new Error('The session moved before settlement.');
    } }, turnCounters: async () => available ? [previous, current] : undefined,
      supportedProviders: () => [providerId], routineIdle: async (ref: NativeSessionRef) => detached ? undefined : idle && ref.nativeSessionId === target.nativeSessionId };
    const reports: TeamHostCall[] = [];
    const start = () => new TeamRuntime(c.directory, access, async call => {
      if (call.action === 'poll') return [{ ...team, ...(supported ? { routineReports: true } : {}), messages: delivered ? [] : [message] }];
      if (call.action === 'claim') return { ...message, status: 'dispatching', routineInputId: call.routineInputId, resolvedTarget: target };
      if (call.action === 'settle') delivered = true;
      if (call.action === 'routine_ack') {
        if (++cleanups === 1) throw new Error('lost cleanup reply');
        return 'cleared';
      }
      if (call.action === 'routine_turn') {
        reports.push(call);
        if (reports.length === 1) throw new Error('lost acknowledgement');
        return 'duplicate';
      }
      return {};
    }, 1000000);
    runtime = start();
    await runtime.create({ teamId: team.id, source, member: { ...member, creation: 'reserved' }, inbox: { botId: team.inbox!.botId } });
    c.acceptAs('started');
    await runtime.tick();
    const inputId = c.sent()?.inputId;
    expect(inputId).toBeTruthy();
    const turn = { cause: { kind: 'framed' }, tokens: 100, native: { session: target.nativeSessionId, id: current.id, cumulative: current }, routineEnd: { inputId: inputId!, turnId: 'native-turn', endedAt: 1000 } } as const;
    expect(runtime.reportRoutine({ ...target, nativeSessionId: 'another' }, turn)).toBe(false);
    expect(runtime.reportRoutine(target, { ...turn, cause: { kind: 'person', messageId: 'steer' } })).toBe(true);
    await runtime.tick();
    expect(reports).toEqual([]);
    await runtime.close();
    runtime = start();
    moved = true;
    idle = true; supported = false;
    await runtime.tick();
    expect(reports).toEqual([]);
    supported = true;
    await runtime.tick();
    expect(reports).toEqual([]);
    expect(runtime.maintenanceStatus().seats.flatMap(row => row.routineReceipts)).toEqual([
      { chain, messageId: message.id, endedAt: 1000, stage: 'counter' },
    ]);
    if (handoff) await runtime.observeRoutineIdle(target);
    available = true; idle = false;
    await runtime.tick();
    expect(reports).toEqual([]);
    detached = true;
    if (!handoff) {
      await runtime.tick();
      expect(reports).toEqual([]);
      detached = false;
      idle = true;
    }
    await runtime.tick();
    expect(reports).toHaveLength(1);
    available = false; detached = true;
    await runtime.close();
    runtime = start();
    await runtime.tick();
    await runtime.close();
    runtime = start();
    await runtime.tick(); await runtime.tick();
    expect(runtime.maintenanceStatus().seats.flatMap(row => row.routineReceipts)).toEqual([]);
    expect(cleanups).toBe(2);
    expect(reports).toHaveLength(2);
    expect(reports[0]).toEqual(reports[1]);
    expect(reports[0]).toMatchObject({ messageId: message.id, chain, target, inputId, turnId: 'native-turn', idle: true, tokens: 10, usage: { input: 6, output: 4 } });
    expect(c.deliveries).toHaveLength(1);
  } finally { await runtime?.close(); await c.close(); }
}, 5000);

it('delivers a result once after accounting recovers and the streaming reply finishes', async () => {
  const context = await fixture();
  try {
    const blocked = vi.spyOn(context.runtime.chainReports, 'blocked').mockReturnValue(true);
    await context.runtime.tick();
    expect(context.deliveries).toEqual([]);
    expect(blocked).toHaveBeenCalledWith(context.recipient);
    context.payload.status = 'running';
    context.payload.activeTurn = { turnId: 'reply' };
    context.payload.capabilities.steer = true;
    context.payload.capabilities.queueMessage = true;
    blocked.mockRestore();
    await context.runtime.tick();
    expect(context.deliveries).toEqual([]);
    context.payload.status = 'idle';
    context.payload.activeTurn = null;
    await context.runtime.tick();
    await context.runtime.tick();
    expect(context.deliveries).toEqual([{ text: context.message.text, delivery: 'immediate' }]);
  } finally { await context.close(); }
}, 5000);
