import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentSessionTool } from '@orchardworks/agent-provider-sdk';
import { BOT_INSTRUCTIONS_VERSION, HOST_PROGRAMS_RULE, assistantMessageText, chiefChangedText, itemChangedText, itemTagText, parseTaskInputs, taskUpdateText, type TeamHostCall } from '@orchardworks/agent-remote-protocol';
import { botsHarness } from './test-utils/bots-harness.js';
import { BotTools } from './bot-tools.js';
import { ONE_SHOT_DEADLINE_MS } from './team.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });
async function harness(toolNamespaces = false) { const h = await botsHarness({ tasks: true, toolNamespaces }); cleanups.push(() => h.close()); return h; }
const owner = { providerId: 'codex', nativeSessionId: 'worker', title: 'Chief' };
const createSub = { action: 'create_sub_session' as const, owner, operationId: 'op', name: 'Collect logs', prompt: 'Collect the build logs of the last run.' };
/** Every bot's tools, as the Host gives them while the Relay runs tasks. */
const BOT_TOOLS = ['create_bot', 'create_sub_session', 'send_to_sub_session', 'get_sub_session_status', 'read_sub_session', 'stop_sub_session', 'stop_all', 'set_sub_session_goal', 'clear_sub_session_goal', 'pause_sub_session_goal', 'message', 'download_attachment', 'list_bots', 'list_hosts', 'read_host', 'update_host_note', 'propose_move', 'report_move_readiness', 'read_predecessor', 'read_bot', 'update_mission', 'remember', 'forget', 'recall', 'remember_about_person', 'forget_about_person', 'list_skills', 'save_skill', 'set_chief', 'board', 'update_board', 'write_page', 'read_page', 'set_routine', 'list_routines', 'read_usage', 'pause_routine', 'delete_routine', 'run_work', 'open_room'];
const tool = (tools: readonly AgentSessionTool[] | undefined, name: string) => tools?.find(item => item.name === name) ?? (() => { throw new Error(`No ${name} tool.`); })();

describe('a sub-session and its bot', () => {
  const taskOf = (h: Awaited<ReturnType<typeof harness>>, index = 0) => h.teams().filter(team => team.task)[index]!;
  const end = (h: Awaited<ReturnType<typeof harness>>, text: string, index = 0, outcome: 'finished' | 'failed' | 'interrupted' = 'finished') =>
    h.host({ action: 'sub_turn_end', teamId: taskOf(h, index).id, memberId: taskOf(h, index).members[0]!.id, outcome, text });
  it('starts the session where its bot works, with its own few tools and no bot instructions, and delivers the framed first work', async () => {
    const h = await harness();
    expect(await h.host(createSub)).toMatchObject({ status: 'working' });
    expect(h.created).toHaveLength(1);
    const worker = h.created[0]!;
    expect(worker.creation.cwd).toBe(h.directory);
    expect(worker.extensions.tools?.map(item => item.name)).toEqual(['read_main_session', 'communicate_update', 'update_goal', 'board', 'update_board']);
    expect(worker.extensions.instructions).toContain('You are a sub-session of the bot');
    expect(worker.extensions.instructions).not.toContain('Your mission');
    await h.runtime.tick();
    expect(h.sessions.get(worker.id)!.deliveries).toEqual([{ text: expect.stringMatching(/^\[Sub-session \S+ · brief · from Chief\]\nTask: Collect logs\n/), delivery: 'immediate' }]);
    // The bot keeps its own tools: its seat in the sub-session carries none.
    expect(await h.runtime.extensions(h.ref('codex', 'worker'))).toBeUndefined();
  });

  it('holds the result until the bot is idle, outside the CLI\'s own queue, and keeps the idle session for more work', async () => {
    const h = await harness();
    await h.host(createSub);
    const worker = h.created[0]!;
    await h.runtime.tick();
    h.busy('worker', true);
    await end(h, 'The logs are in /tmp/logs.');
    await h.runtime.tick();
    // The bot's provider has a native next-turn queue; a result still waits for the turn to end.
    expect(h.sessions.get('worker')!.deliveries).toEqual([]);
    // The sub-session is idle with its context: its seat stays, so it can be given more work.
    expect(h.team(taskOf(h).id).task).toMatchObject({ state: 'idle', result: { outcome: 'finished', text: 'The logs are in /tmp/logs.' } });
    expect(await h.runtime.extensions(h.ref('codex', worker.id))).toBeDefined();
    h.busy('worker', false);
    await h.runtime.tick();
    const result = [{ text: expect.stringMatching(/^\[Sub-session \S+ · result · Collect logs\]\nThe logs are in \/tmp\/logs\.\n/), delivery: 'immediate' }];
    expect(h.sessions.get('worker')!.deliveries).toEqual(result);
    await h.runtime.tick(); await h.runtime.tick();
    expect(h.sessions.get('worker')!.deliveries).toEqual(result);
    // More work reaches the same session, which works again.
    const bots = new BotTools({ request: call => h.host(call), tasks: () => true, title: async () => 'Chief' });
    await tool(bots.namespace(() => h.ref('codex', 'worker'), false).tools, 'send_to_sub_session').execute({ sub_session_id: 'Collect logs', message: 'Compress them.', title: 'Compress' });
    await h.runtime.tick();
    expect(h.sessions.get(worker.id)!.deliveries.map(delivery => parseTaskInputs(delivery.text)?.[0]?.kind)).toEqual(['brief', 'message']);
    expect(h.created).toHaveLength(1);
    expect(h.team(taskOf(h).id).task).toMatchObject({ state: 'working', lastWork: { title: 'Compress' } });
  });

  it('gives more work to a working sub-session inside its running turn by default, and after the turn with delivery queue', async () => {
    const h = await harness();
    await h.host(createSub);
    const worker = h.created[0]!;
    await h.runtime.tick();
    h.busy(worker.id, true);
    const tools = new BotTools({ request: call => h.host(call), tasks: () => true, title: async () => 'Chief' }).namespace(() => h.ref('codex', 'worker'), false).tools;
    const given = (text: string) => h.sessions.get(worker.id)!.deliveries.filter(delivery => delivery.text.includes(text));
    await tool(tools, 'send_to_sub_session').execute({ sub_session_id: 'Collect logs', message: 'Only the last hour.', title: 'Narrow' });
    await tool(tools, 'send_to_sub_session').execute({ sub_session_id: 'Collect logs', message: 'Then compress them.', title: 'Compress', delivery: 'queue' });
    await h.runtime.tick();
    expect(given('Only the last hour.')).toEqual([{ delivery: 'immediate', text: expect.any(String) }]);
    expect(given('Then compress them.')).toEqual([]);
    h.busy(worker.id, false);
    await h.runtime.tick();
    expect(given('Then compress them.')).toHaveLength(1);
  });

  it('gives the session its tools as one namespace where the provider takes one, so reporting needs no approval', async () => {
    const h = await harness(true);
    await h.host(createSub);
    const { extensions } = h.created[0]!;
    expect(extensions.tools).toBeUndefined();
    expect(extensions.toolNamespaces?.map(namespace => [namespace.name, namespace.tools.map(item => item.name)])).toEqual([['agent_remote_sub', ['communicate_update', 'update_goal', 'board', 'update_board', 'read_main_session']]]);
    const report = tool(extensions.toolNamespaces![0]!.tools, 'communicate_update');
    expect(JSON.parse(await report.execute({ current_step: 'Reading the logs' }) as string)).toEqual({ message: 'Recorded.' });
    expect(taskOf(h).task).toMatchObject({ currentStep: 'Reading the logs' });
  });

  it.each([true, false])('delivers a blocker at the first available input boundary (steer %s)', async steer => {
    const h = await botsHarness({ tasks: true, noSteer: steer ? [] : ['worker'] });
    cleanups.push(() => h.close());
    await h.host(createSub);
    await h.runtime.tick();
    h.busy('worker', true);
    const report = tool(h.created[0]!.extensions.tools, 'communicate_update');
    const deliveries = h.sessions.get('worker')!.deliveries;
    await report.execute({ current_step: 'Choose target', notice: 'blocked' });
    await h.runtime.tick();
    expect(deliveries).toHaveLength(steer ? 1 : 0);
    h.busy('worker', false);
    await h.runtime.tick();
    expect(deliveries.flatMap(delivery => parseTaskInputs(delivery.text) ?? [])).toMatchObject([{ kind: 'blocked', body: 'Choose target' }]);
  });

  it('wakes once per milestone, then once for a blocker, without reading the session', async () => {
    const h = await harness();
    await h.host(createSub);
    await h.runtime.tick();
    const report = tool(h.created[0]!.extensions.tools, 'communicate_update');
    const inputs = () => h.sessions.get('worker')!.deliveries.flatMap(delivery => parseTaskInputs(delivery.text) ?? []);
    for (const notice of ['progress', 'blocked']) {
      const args = { current_step: notice === 'progress' ? 'Found build 5' : 'Choose a target', notice };
      await report.execute(args);
      await h.runtime.tick();
      await report.execute(args);
      await h.runtime.tick();
      expect(inputs().filter(input => input.kind === notice)).toMatchObject([{ body: args.current_step }]);
    }
    expect(inputs()).toHaveLength(2);
  });

  it('persists native session usage with the FIFO across a lost acknowledgement, replay and a later identical reply', async () => {
    const sent: Array<{ reportId?: string; tokens?: number; usage?: unknown }> = [];
    const h = await botsHarness({ tasks: true, intercept: async (call, forward) => {
      if (call.action !== 'sub_turn_end') return forward(call);
      sent.push(structuredClone(call));
      const done = await forward(call);
      if (sent.length === 1) throw new Error('Lost acknowledgement');
      return done;
    } });
    cleanups.push(() => h.close());
    await h.host(createSub);
    await h.runtime.tick();
    const seat = h.runtime.workerSeat(h.ref('codex', h.created[0]!.id))!;
    const send = (id: string, input: number, output: number) => h.runtime.reportTurn({
      action: 'sub_turn_end', ...seat, reportId: id, outcome: 'finished', text: 'Same answer', tokens: input + output,
      usage: { model: 'gpt-5', input, output },
    }, { id, cumulative: { tokens: input + output, parts: { input, output } } });
    await expect(send('first', 1200, 34)).rejects.toThrow('Lost acknowledgement');
    await h.restart();
    await h.runtime.tick();
    await Promise.all([send('first', 1200, 34), send('next', 1700, 101), send('next', 1700, 101)]);
    await h.runtime.tick();
    expect(sent).toMatchObject([{ reportId: 'first', tokens: 1234 }, { reportId: 'first', tokens: 1234 },
      { reportId: 'next', tokens: 567, usage: { input: 500, output: 67 } }]);
  });

  it.each(['request', 'acknowledgement'])('replays a lost %s after restart and advances from the delivered evidence once', async loss => {
    const ids: string[] = [], calls: string[] = [];
    const h = await botsHarness({ tasks: true, intercept: async (call, forward) => {
      calls.push(call.action);
      if (call.action === 'sub_turn_end') {
        ids.push(call.reportId!);
        if (ids.length === 1) {
          if (loss === 'acknowledgement') await forward(call);
          throw new Error('Disconnected');
        }
      }
      return forward(call);
    } });
    cleanups.push(() => h.close());
    await h.host(createSub);
    await h.runtime.tick();
    const seat = h.runtime.workerSeat(h.ref('codex', h.created[0]!.id))!;
    const evidence = 'x'.repeat(500) + ' Logs in build-5. Next: compress build-5.';
    await expect(h.runtime.reportTurn({ action: 'sub_turn_end', ...seat, outcome: 'finished', text: evidence })).rejects.toThrow('Disconnected');
    await h.restart();
    await h.runtime.tick();
    await h.runtime.tick();
    expect(ids).toEqual([expect.any(String), ids[0]]);
    expect(calls).not.toContain('sub_restarted');
    const received = h.sessions.get('worker')!.deliveries.flatMap(delivery => parseTaskInputs(delivery.text) ?? []);
    expect(received).toMatchObject([{ kind: 'done', body: evidence }]);
    // The scripted owner acts on the artifact named beyond the board preview.
    for (const input of received) if (input.kind === 'done') {
      const next = input.body.split('Next: ')[1]!;
      await h.host({ action: 'send_to_sub_session', owner, subSessionId: input.title, title: 'Compress', operationId: 'compress', text: next });
    }
    await h.runtime.tick();
    expect(h.sessions.get(h.created[0]!.id)!.deliveries.filter(item => item.text.includes('compress build-5.'))).toHaveLength(1);
    expect(calls.filter(action => action === 'get_sub_session_status' || action === 'read_sub_session')).toEqual([]);
  });

  it('delivers the results of several sub-sessions that finished during one turn as one input', async () => {
    const h = await harness();
    await h.host(createSub);
    await h.host({ ...createSub, operationId: 'op-2', name: 'Run tests', prompt: 'Run the unit tests.' });
    await h.runtime.tick();
    h.busy('worker', true);
    await end(h, 'Logs attached.', 0);
    await end(h, 'Two tests fail.', 1, 'failed');
    await h.runtime.tick();
    expect(h.sessions.get('worker')!.deliveries).toEqual([]);
    h.busy('worker', false);
    await h.runtime.tick();
    const deliveries = h.sessions.get('worker')!.deliveries;
    expect(deliveries).toHaveLength(1);
    const results = parseTaskInputs(deliveries[0]!.text)?.map(input => [input.kind, input.kind === 'brief' || input.kind === 'message' ? '' : input.title]);
    expect(results).toEqual(expect.arrayContaining([['failed', 'Run tests'], ['done', 'Collect logs']]));
    expect(results).toHaveLength(2);
    await h.runtime.tick(); await h.runtime.tick();
    expect(h.sessions.get('worker')!.deliveries).toHaveLength(1);
  });

  it('waits for the person on a pending interaction in the session, and goes on without telling its bot when it is answered at once', async () => {
    const h = await harness();
    await h.host(createSub);
    const worker = h.created[0]!;
    await h.runtime.tick();
    h.busy(worker.id, true); h.interaction(worker.id, 'Run npm test?');
    await h.runtime.tick();
    expect(taskOf(h).task).toMatchObject({ state: 'needs_input', waiting: { reason: 'interaction', text: 'Run npm test? npm test' } });
    h.interaction(worker.id);
    await h.runtime.tick();
    expect(taskOf(h).task?.state).toBe('working');
    h.busy(worker.id, false);
    await h.runtime.tick();
    // The request cleared within the Relay's settle window, so its bot never reads it.
    expect(h.sessions.get('worker')!.deliveries.flatMap(delivery => parseTaskInputs(delivery.text) ?? []).map(input => input.kind)).toEqual([]);
  });

  it('tells its bot what the person typed to the session, and not the inputs the Relay sent it', async () => {
    const h = await harness();
    await h.host(createSub);
    const worker = h.created[0]!;
    await h.runtime.tick();
    h.userMessage(worker.id, h.sessions.get(worker.id)!.deliveries[0]!.text, 'brief');
    h.userMessage(worker.id, 'Skip the old logs.', 'u1');
    await new Promise(resolve => setTimeout(resolve, 20));
    await h.runtime.tick();
    const told = h.sessions.get('worker')!.deliveries.flatMap(delivery => parseTaskInputs(delivery.text) ?? []);
    expect(told).toEqual([expect.objectContaining({ kind: 'told', body: 'Skip the old logs.' })]);
  });

  it('does not tell its bot the board notices and item-tagged messages the Relay wrote to the session as if the person typed them', async () => {
    const h = await harness();
    await h.host(createSub);
    const worker = h.created[0]!;
    await h.runtime.tick();
    h.userMessage(worker.id, itemChangedText({ title: 'Collect logs', what: 'brief changed' }), 'n1');
    h.userMessage(worker.id, taskUpdateText({ taskId: 't', kind: 'message', label: 'Chief', body: 'More.', tag: itemTagText({ key: 7, title: 'Collect logs', from: 'Chief' }) }), 'n3');
    h.userMessage(worker.id, 'Skip the old logs.', 'u1');
    await new Promise(resolve => setTimeout(resolve, 20));
    await h.runtime.tick();
    const told = h.sessions.get('worker')!.deliveries.flatMap(delivery => parseTaskInputs(delivery.text) ?? []);
    expect(told).toEqual([expect.objectContaining({ kind: 'told', body: 'Skip the old logs.' })]);
  });

  it('stops an ended sub-session\'s running turn and lets its runtime go', async () => {
    const h = await harness();
    await h.host(createSub);
    const worker = h.created[0]!;
    await h.runtime.tick();
    h.busy(worker.id, true);
    await h.runtime.tick();
    const bots = new BotTools({ request: call => h.host(call), tasks: () => true, title: async () => 'Chief' });
    expect(JSON.parse(await tool(bots.namespace(() => h.ref('codex', 'worker'), false).tools, 'stop_sub_session').execute({ sub_session_id: 'Collect logs' }) as string)).toMatchObject({ message: expect.stringContaining('ended') });
    expect(taskOf(h).task?.state).toBe('ended');
    await h.runtime.tick();
    expect(h.cancelled).toEqual([worker.id]);
    expect(h.released).toContain(worker.id);
    // Its seat is never used again, so its runtime ends at once rather than idling out.
    expect(h.ended).toEqual([worker.id]);
  });

  it('starts a read-only session that may not write, and a worktree session of its own', async () => {
    const h = await harness();
    await h.host({ ...createSub, operationId: 'read', workspace: 'read_only' });
    expect(h.created[0]!.extensions).toMatchObject({ access: 'read_only' });
    expect(h.created[0]!.extensions.instructions).toContain('without changing it');
    await h.host({ ...createSub, operationId: 'tree', name: 'Edit', workspace: 'worktree', commit: h.commit });
    const worker = h.created[1]!;
    expect(worker.creation.cwd).not.toBe(h.directory);
    await writeFile(join(worker.creation.cwd!, 'a.txt'), 'two\n');
    expect(worker.extensions.instructions).toContain('worktree');
    // Once ended and its deliveries settled, the session is forgotten and its worktree goes.
    await h.host({ action: 'stop_sub_session', owner: { providerId: 'codex', nativeSessionId: 'worker' }, subSessionId: 'Edit' });
    await h.runtime.tick(); await h.runtime.tick();
    expect(await stat(worker.creation.cwd!).then(() => true, () => false)).toBe(false);
  });

  it('reports the status of its bot\'s sub-sessions', async () => {
    const h = await harness();
    await h.host(createSub);
    expect(await h.host({ action: 'get_sub_session_status', owner: { providerId: 'codex', nativeSessionId: 'worker' } }))
      .toMatchObject({ sub_sessions: [expect.objectContaining({ name: 'Collect logs', lifecycle: 'live', turn_in_flight: true })] });
  });
});

describe('a standing bot another bot creates', () => {
  it('starts its session with its mission and every bot\'s tools, joins its chief\'s group, and reads its first message', async () => {
    const h = await harness();
    const chief = new BotTools({ request: call => h.host(call), tasks: () => true, title: async () => 'Chief' });
    const created = JSON.parse(await tool(chief.namespace(() => h.ref('codex', 'worker'), false).tools, 'create_bot')
      .execute({ name: 'Scribe', mission: 'Keep the release notes.', message: 'Start from v0.3.' }) as string);
    expect(created).toMatchObject({ status: 'ready' });
    const scribe = h.created[0]!;
    expect(scribe.creation.cwd).toBe(h.directory);
    expect(scribe.extensions.instructions).toContain('Your mission:\nKeep the release notes.');
    expect(scribe.extensions.tools?.map(item => item.name)).toEqual(BOT_TOOLS);
    await h.runtime.tick(); await h.runtime.tick();
    expect(h.sessions.get(scribe.id)!.deliveries.flatMap(delivery => parseTaskInputs(delivery.text) ?? [])).toEqual([expect.objectContaining({ kind: 'assistant', from: 'Chief', body: 'Start from v0.3.' })]);
  });
});

describe('the main session\'s task tools', () => {
  async function support(tasks: boolean) {
    const directory = await mkdtemp(join(tmpdir(), 'task-tools-'));
    cleanups.push(() => rm(directory, { recursive: true, force: true }));
    const calls: TeamHostCall[] = [];
    // The Relay names the bots' main sessions in its enablement; this one is the only bot.
    const worker = new BotTools({ request: async call => { if (call.action === 'bot_enablement') return { bots: [{ providerId: 'codex', nativeSessionId: 'main', botId: 'b_' + '9'.repeat(32) }] };
      calls.push(call); return { ok: true }; }, tasks: () => tasks, title: async () => 'Chief' });
    return { worker, calls };
  }
  const ref = { controllerId: 'controller', providerId: 'codex', nativeSessionId: 'main' };
  it('offers a bot\'s main session every bot\'s tools while the Relay runs bots, and starts a sub-session as the session', async () => {
    const { worker, calls } = await support(true);
    expect(worker.tools(ref)).toBe('none');
    await worker.refresh('controller');
    expect(worker.tools(ref)).toBe('tasks');
    // A session that is no bot gets nothing.
    expect(worker.tools({ ...ref, nativeSessionId: 'plain' })).toBe('none');
    const tools = worker.namespace(() => ref, false).tools;
    expect(tools.map(item => item.name)).toEqual(BOT_TOOLS);
    await tool(tools, 'create_sub_session').execute({ name: 'Collect logs', prompt: 'Collect them.', tracked_task_keys: [3], operationId: 'op' });
    expect(calls).toEqual([{ action: 'create_sub_session', owner: { providerId: 'codex', nativeSessionId: 'main', title: 'Chief' }, operationId: 'op', name: 'Collect logs', prompt: 'Collect them.', trackedTaskKeys: [3] }]);
    await tool(tools, 'list_bots').execute({});
    expect(calls[1]).toEqual({ action: 'list_bots', owner: { providerId: 'codex', nativeSessionId: 'main' } });
    // Where a bot works is chosen from what list_hosts shows, and passed to the Relay as named.
    await tool(tools, 'list_hosts').execute({});
    await tool(tools, 'create_bot').execute({ name: 'Builder', mission: 'Build it.', operationId: 'op2', host: 'studio', new_folder: { name: 'shop-api', under: '/work' } });
    await tool(tools, 'create_bot').execute({ name: 'Fixer', mission: 'Fix it.', operationId: 'op3', host: 'studio', cwd: '/work/shop' });
    expect(calls.slice(2)).toEqual([{ action: 'list_hosts', owner: { providerId: 'codex', nativeSessionId: 'main' } },
      expect.objectContaining({ action: 'create_bot', operationId: 'op2', host: 'studio', newFolder: { name: 'shop-api', under: '/work' } }),
      expect.objectContaining({ action: 'create_bot', operationId: 'op3', host: 'studio', cwd: '/work/shop' })]);
    // A Host's note is read whole and replaced with the reason the history keeps; neither names the caller, which the Relay knows from the owner.
    calls.length = 2;
    await tool(tools, 'read_host').execute({ host: 'studio' });
    await tool(tools, 'update_host_note').execute({ host: 'studio', text: 'Node here is v18.', why: 'the build failed' });
    expect(calls.slice(2)).toEqual([{ action: 'read_host', owner: { providerId: 'codex', nativeSessionId: 'main' }, host: 'studio' },
      { action: 'update_host_note', owner: { providerId: 'codex', nativeSessionId: 'main' }, host: 'studio', text: 'Node here is v18.', why: 'the build failed' }]);
    expect(tool(tools, 'update_host_note').description).toMatch(/never grants permission/i);
    expect(tool(tools, 'list_hosts').description).toMatch(/note/);
    for (const name of ['list_hosts', 'read_host']) {
      expect(tool(tools, name).description).toContain(HOST_PROGRAMS_RULE);
      expect(tool(tools, name).description).toMatch(/never the names of other programs[^.]*\. To learn more about a Host, ask a bot running on that Host/);
    }
    expect(tool(tools, 'list_hosts').description).toMatch(/trend15m[^.]*rising, steady or falling[\s\S]*controllerSessions[\s\S]*stability/);
    // A move: the bot proposes one, reports its checkpoint, and reads its predecessor; each goes to the Relay as named.
    calls.length = 2;
    await tool(tools, 'propose_move').execute({ host: 'studio', provider: 'claude', reason: 'This Mac has been overloaded for an hour.' });
    await tool(tools, 'report_move_readiness').execute({ ready: true, handoff: 'Parser half done.', branch: 'feat/parser' });
    await tool(tools, 'report_move_readiness').execute({ ready: false, reason: 'A subagent is still running.' });
    await tool(tools, 'read_predecessor').execute({ back: 2, query: 'parser', before: { epoch: 'e1', seq: 10 } });
    const owner = { providerId: 'codex', nativeSessionId: 'main' };
    expect(calls.slice(2)).toEqual([{ action: 'propose_move', owner, host: 'studio', provider: 'claude', reason: 'This Mac has been overloaded for an hour.' },
      { action: 'report_move_readiness', owner, ready: true, handoff: 'Parser half done.', branch: 'feat/parser' },
      { action: 'report_move_readiness', owner, ready: false, reason: 'A subagent is still running.' },
      { action: 'read_predecessor', owner, back: 2, query: 'parser', before: { epoch: 'e1', seq: 10 } }]);
    expect(tool(tools, 'report_move_readiness').description).toMatch(/subagents[\s\S]*sub-sessions[\s\S]*push[\s\S]*handoff note/);
    calls.length = 2;
    // A provider that cannot keep a session read-only is refused before anything is asked of the Relay.
    await expect(tool(tools, 'create_sub_session').execute({ name: 'T', prompt: 'B', workspace: 'read_only' })).rejects.toThrow('cannot work read-only');
    expect(calls).toHaveLength(2);
    // After the person's input, a call carries its cause, and the turn's end reports to the turn's chain.
    worker.causes.set(ref, { kind: 'person', messageId: 'u1' });
    await tool(tools, 'message').execute({ to: 'Tracker', text: 'Status?', operationId: 'm1' });
    expect(calls[2]).toMatchObject({ action: 'bot_message', cause: { kind: 'person', messageId: 'u1' } });
    worker.turnEnded(ref, { cause: { kind: 'person', messageId: 'u1' }, tokens: 42 });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(calls[3]).toEqual({ action: 'chain_turn', owner: { providerId: 'codex', nativeSessionId: 'main' }, cause: { kind: 'person', messageId: 'u1' }, tokens: 42 });
    // A session that is no bot reports no turn.
    worker.turnEnded({ ...ref, nativeSessionId: 'plain' }, { cause: { kind: 'framed' }, tokens: 1 });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(calls).toHaveLength(4);
  });
  it('advertises conditional edits on a guarded main read and never dispatches an incomplete conditional edit', async () => {
    const calls: TeamHostCall[] = [];
    const item = { key: 5, version: 7 }, ifCurrent = 'a'.repeat(64);
    const worker = new BotTools({ tasks: () => true, request: async call => {
      calls.push(call);
      return call.action === 'board' && call.item === item.key ? { item, ifCurrent } : { item };
    } });
    const tools = worker.namespace(() => ref, false).tools;
    const board = tool(tools, 'board'), write = tool(tools, 'update_board');
    expect(JSON.parse(await board.execute({ item: 5 }))).toMatchObject({ item, ifCurrent, conditionalUpdate: expect.stringContaining('conditional') });
    expect(JSON.parse(await board.execute({ item: 4 }))).toEqual({ item });
    const conditional = { ...item, status: 'done', ifCurrent };
    for (const args of [{}, { conditional: item }, { conditional: { ...conditional, ifCurrent: '' } },
      { conditional, items: [item] }, { conditional, plan: { text: 'Plan', why: 'Changed' } }])
      await expect(write.execute(args)).rejects.toThrow();
    expect(calls.map(call => call.action)).toEqual(['board', 'board']);
    await write.execute({ conditional });
    expect(calls.at(-1)).toEqual({ action: 'update_board', owner: { providerId: 'codex', nativeSessionId: 'main' }, items: [conditional] });
  });
  it('maps the board tools to the Host calls of the calling session, and lets create_bot and message name an item', async () => {
    const { worker, calls } = await support(true);
    await worker.refresh('controller');
    const tools = worker.namespace(() => ref, false).tools, owner = { providerId: 'codex', nativeSessionId: 'main' };
    await tool(tools, 'board').execute({});
    await tool(tools, 'board').execute({ bot: 'Tracker', item: 3 });
    await tool(tools, 'update_board').execute({ items: [{ title: 'Run it', assignee: 'Tracker' }, { key: 3, version: 2, status: 'done', parent: null, result: 'Green.' }], plan: { text: 'Run, then ship.', why: 'The build is green.' } });
    await tool(tools, 'create_bot').execute({ name: 'Regression', mission: 'Run the suite.', item: 3, operationId: 'op' });
    await tool(tools, 'message').execute({ to: 'Tracker', text: 'Watch the build.', item: 3, status: 'progress', operationId: 'm1' });
    expect(calls).toEqual([
      { action: 'board', owner },
      { action: 'board', owner, bot: 'Tracker', item: 3 },
      { action: 'update_board', owner, items: [{ title: 'Run it', assignee: 'Tracker' }, { key: 3, version: 2, status: 'done', parent: null, result: 'Green.' }], plan: { text: 'Run, then ship.', why: 'The build is green.' } },
      expect.objectContaining({ action: 'create_bot', name: 'Regression', item: 3 }),
      expect.objectContaining({ action: 'bot_message', to: 'Tracker', item: 3, status: 'progress' }),
    ]);
    // The tool schemas refuse what the Relay would: a write without anything to write, an unknown status or link kind.
    const schema = (name: string) => tools.find(item => item.name === name)!.inputSchema as { properties: Record<string, any> };
    expect(schema('update_board').properties.items.items.properties.status.enum).toEqual(['open', 'working', 'waiting', 'done', 'cancelled']);
    const guarded = { key: 5, version: 7, status: 'done', ifCurrent: 'a'.repeat(64) };
    expect(schema('update_board').properties.items.items.properties.ifCurrent.type).toBe('string');
    await tool(tools, 'update_board').execute({ items: [guarded] });
    expect(calls.at(-1)).toEqual({ action: 'update_board', owner, items: [guarded] });
    expect(schema('update_board').properties.items.items.properties.links.items.properties.kind.enum).toContain('pr');
    expect(schema('message').properties.item).toEqual({ type: 'integer', minimum: 1 });
  });
  it('keeps the tools declared but refuses them while the Relay does not run tasks', async () => {
    const { worker, calls } = await support(false);
    await worker.refresh('controller');
    expect(worker.enabled(ref)).toBe(false);
    await expect(tool(worker.namespace(() => ref, true).tools, 'create_bot').execute({ name: 'T', mission: 'B' })).rejects.toThrow('Update the Relay to use tasks.');
    expect(calls).toEqual([]);
  });
});

describe('messages between assistants', () => {
  const groups = [{ window: { id: 'g', title: 'g', revision: 1, views: [['v1', 'worker'], ['v2', 'tracker']].map(([id, nativeSessionId]) => ({ id, placement: 'primary',
    binding: { hostId: 'host', providerId: 'codex', nativeSessionId, title: nativeSessionId } })) }, bots: { rank: 'm', members: { v1: { botId: 'b_' + '1'.repeat(32), name: 'Chief', mode: 'coordinator' }, v2: { botId: 'b_' + '2'.repeat(32), name: 'Tracker', mode: 'coordinator' } } } }] as never;
  it('delivers a bot\'s standing instructions from its inbox between its turns, once', async () => {
    const bots = [{ window: { id: 'g', title: 'g', revision: 1, views: [{ id: 'v1', placement: 'primary', binding: { hostId: 'host', providerId: 'codex', nativeSessionId: 'tracker', title: 'tracker' } }] },
      bots: { rank: 'm', members: { v1: { botId: 'b_' + 'd'.repeat(32), name: 'Tracker', mission: 'Track the release.' } } } }] as never;
    const h = await botsHarness({ tasks: true, groups: bots, sessions: ['tracker'] });
    cleanups.push(() => h.close());
    h.busy('tracker', true);
    await h.host({ action: 'bot_enablement' });
    await h.runtime.tick();
    expect(h.sessions.get('tracker')!.deliveries).toEqual([]);
    h.busy('tracker', false);
    await h.runtime.tick();
    expect(h.sessions.get('tracker')!.deliveries).toEqual([{ delivery: 'immediate', text: expect.stringMatching(new RegExp(`^\\[Your standing instructions · v${BOT_INSTRUCTIONS_VERSION} · first\\]\\n[\\s\\S]*Your mission:\\nTrack the release\\.$`)) }]);
    await h.host({ action: 'bot_enablement' });
    await h.runtime.tick();
    expect(h.sessions.get('tracker')!.deliveries).toHaveLength(1);
  });

  it('gives a staff bot the mission its chief set inside its running turn, where an ordinary standing update waits for the turn to end', async () => {
    const staffed = [{ window: { id: 'g', title: 'g', revision: 1, views: [['v1', 'worker'], ['v2', 'tracker']].map(([id, nativeSessionId]) => ({ id, placement: 'primary', binding: { hostId: 'host', providerId: 'codex', nativeSessionId, title: nativeSessionId } })) },
      bots: { rank: 'm', members: { v1: { botId: 'b_' + '1'.repeat(32), name: 'Chief' }, v2: { botId: 'b_' + '2'.repeat(32), name: 'Tracker', mission: 'Track the release.', chief: 'b_' + '1'.repeat(32) } } } }] as never;
    const h = await botsHarness({ tasks: true, groups: staffed, sessions: ['tracker'] });
    cleanups.push(() => h.close());
    await h.host({ action: 'bot_enablement' });
    await h.runtime.tick();
    expect(h.sessions.get('tracker')!.deliveries).toHaveLength(1);
    h.busy('tracker', true);
    const tools = new BotTools({ request: call => h.host(call), tasks: () => true, title: async () => 'Chief' }).namespace(() => h.ref('codex', 'worker'), false).tools;
    const result = JSON.parse(await tool(tools, 'update_mission').execute({ bot: 'Tracker', mission: 'Purpose: verify on Linux.', why: 'It ran every tier itself.' }) as string);
    expect(result).toMatchObject({ bot: 'Tracker', delivery: expect.stringContaining('running turn') });
    await h.runtime.tick();
    const steered = h.sessions.get('tracker')!.deliveries.slice(1);
    expect(steered).toEqual([{ delivery: 'immediate', text: expect.stringMatching(/^\[Your standing instructions · v\d+ · set by Chief · It ran every tier itself\.\]\n[\s\S]*Purpose: verify on Linux\.$/) }]);
  });

  it('gives a bot\'s message inside the receiver\'s running turn by default, and after the turn ends where its agent takes no input mid-turn', async () => {
    for (const noSteer of [[], ['tracker']]) {
      const h = await botsHarness({ tasks: true, groups, sessions: ['tracker'], noSteer });
      cleanups.push(() => h.close());
      h.busy('tracker', true);
      const tools = new BotTools({ request: call => h.host(call), tasks: () => true, title: async () => 'Chief' }).namespace(() => h.ref('codex', 'worker'), false).tools;
      await tool(tools, 'message').execute({ to: 'Tracker', text: 'Use the release branch.' });
      await h.runtime.tick();
      const given = () => h.sessions.get('tracker')!.deliveries.filter(delivery => delivery.text.includes('Use the release branch.'));
      expect(given()).toHaveLength(noSteer.length ? 0 : 1);
      h.busy('tracker', false);
      await h.runtime.tick();
      expect(given()).toEqual([{ delivery: 'immediate', text: expect.stringContaining('Use the release branch.') }]);
    }
  });

  it('reports how long a bot\'s busy main session has been in its current step and its runtime\'s turn, so the Relay knows when it is busy too long, and clears it when idle', async () => {
    const bots = [{ window: { id: 'g', title: 'g', revision: 1, views: [{ id: 'v1', placement: 'primary', binding: { hostId: 'host', providerId: 'codex', nativeSessionId: 'tracker', title: 'tracker' } }] },
      bots: { rank: 'm', members: { v1: { botId: 'b_' + 'd'.repeat(32), name: 'Tracker', mission: 'Track the release.' } } } }] as never;
    const steps: Array<number | undefined> = [], turns: Array<number | undefined> = [];
    const h = await botsHarness({ tasks: true, groups: bots, sessions: ['tracker'], intercept: (call, forward) => { if (call.action === 'presence') { steps.push('stepForMs' in call ? call.stepForMs : undefined); turns.push('turnForMs' in call ? call.turnForMs : undefined); } return forward(call); } });
    cleanups.push(() => h.close());
    await h.host({ action: 'bot_enablement' });
    await h.runtime.tick();
    // The runtime's turn started three minutes ago: the Relay is told so, whatever it held before.
    h.busy('tracker', true, 180_000);
    steps.length = 0; turns.length = 0;
    await h.runtime.tick();
    expect(steps).toEqual([expect.any(Number)]);
    expect(turns).toEqual([expect.any(Number)]);
    expect(turns[0]).toBeGreaterThanOrEqual(180_000);
    expect(turns[0]).toBeLessThan(190_000);
    const seat = () => h.teams().find(team => team.inbox)!.members[0]!;
    expect(seat()).toMatchObject({ activity: 'busy', busySince: expect.any(Number), stepSince: expect.any(Number) });
    h.busy('tracker', false);
    await h.runtime.tick();
    expect(steps.at(-1)).toBeUndefined();
    expect(turns.at(-1)).toBeUndefined();
    expect(seat().activity).toBe('idle');
    expect(seat().busySince).toBeUndefined();
  });

  it('reports a bot\'s seat idle again once its session took the input and its turn ended, though the Relay no longer lists the settled input', async () => {
    const bots = [{ window: { id: 'g', title: 'g', revision: 1, views: [{ id: 'v1', placement: 'primary', binding: { hostId: 'host', providerId: 'codex', nativeSessionId: 'tracker', title: 'tracker' } }] },
      bots: { rank: 'm', members: { v1: { botId: 'b_' + 'd'.repeat(32), name: 'Tracker', mission: 'Track the release.' } } } }] as never;
    const h = await botsHarness({ tasks: true, groups: bots, sessions: ['tracker'] });
    cleanups.push(() => h.close());
    await h.host({ action: 'bot_enablement' });
    await h.runtime.tick();
    // The session said it started a turn for its standing instructions: the input settled and left the Team's messages; the claim marked the seat busy.
    const inbox = () => h.teams().find(team => team.inbox)!;
    expect(h.sessions.get('tracker')!.deliveries).toHaveLength(1);
    expect(inbox().messages).toEqual([]);
    await h.runtime.tick();
    expect(inbox().members[0]!.activity).toBe('idle');
  });

  it('reaches the other main session after its turn where its agent takes no input mid-turn, with its standing instructions, and the reply comes back', async () => {
    const h = await botsHarness({ tasks: true, groups, sessions: ['tracker'], noSteer: ['tracker'] });
    cleanups.push(() => h.close());
    const chief = new BotTools({ request: call => h.host(call), tasks: () => true, title: async () => 'Chief' });
    const tracker = new BotTools({ request: call => h.host(call), tasks: () => true, title: async () => 'Tracker' });
    const tools = (worker: BotTools, id: string) => worker.namespace(() => h.ref('codex', id), false).tools;
    // Both bots first receive their standing instructions in their inboxes.
    await h.host({ action: 'bot_enablement' });
    await h.runtime.tick();
    for (const id of ['worker', 'tracker']) h.sessions.get(id)!.deliveries.length = 0;
    expect(JSON.parse(await tool(tools(chief, 'worker'), 'list_bots').execute({}) as string)).toEqual({ bots: [{ id: 'b_' + '2'.repeat(32), name: 'Tracker', status: 'available', queued_input: 0 }] });
    h.busy('tracker', true);
    const sent = JSON.parse(await tool(tools(chief, 'worker'), 'message').execute({ to: 'Tracker', text: 'Is the branch cut?' }) as string);
    expect(sent).toMatchObject({ outcome: 'delivered' });
    await h.runtime.tick();
    // This agent takes no input mid-turn, and the CLI's own queue is never used.
    expect(h.sessions.get('tracker')!.deliveries).toEqual([]);
    h.busy('tracker', false);
    await h.runtime.tick();
    // The first message brings the receiver's standing instructions along, in the same input.
    expect(h.sessions.get('tracker')!.deliveries.map(delivery => [delivery.delivery, parseTaskInputs(delivery.text)?.map(input => input.kind === 'standing' ? input.kind : input)])).toEqual([['immediate', ['standing', { kind: 'assistant', messageId: sent.messageId, from: 'Chief', urgent: true, body: 'Is the branch cut?' }]]]);
    await tool(tools(tracker, 'tracker'), 'message').execute({ to: 'Chief', text: 'Yes.', reply_to: sent.messageId });
    await h.runtime.tick();
    expect(parseTaskInputs(h.sessions.get('worker')!.deliveries[0]!.text)?.filter(input => input.kind !== 'standing')).toEqual([expect.objectContaining({ kind: 'assistant', from: 'Tracker', replyTo: sent.messageId, body: 'Yes.' })]);
    // The main sessions keep their own tools.
    expect(await h.runtime.extensions(h.ref('codex', 'tracker'))).toBeUndefined();
  });

  it('does not start a turn for an acknowledgement; it reaches the bot with the next input, in the same delivery', async () => {
    const h = await botsHarness({ tasks: true, groups, sessions: ['tracker'] });
    cleanups.push(() => h.close());
    const chief = new BotTools({ request: call => h.host(call), tasks: () => true, title: async () => 'Chief' });
    const tools = chief.namespace(() => h.ref('codex', 'worker'), false).tools;
    await h.host({ action: 'bot_enablement' });
    await h.runtime.tick();
    // The first message brings the receiver's standing instructions; after it the bot is ordinarily idle.
    await tool(tools, 'message').execute({ to: 'Tracker', text: 'Hello.' });
    await h.runtime.tick();
    for (const id of ['worker', 'tracker']) h.sessions.get(id)!.deliveries.length = 0;
    expect(JSON.parse(await tool(tools, 'message').execute({ to: 'Tracker', text: 'Thanks, noted.', status: 'ack' }) as string)).toMatchObject({ outcome: 'delivered' });
    await h.runtime.tick(); await h.runtime.tick();
    expect(h.sessions.get('tracker')!.deliveries).toEqual([]);
    await tool(tools, 'message').execute({ to: 'Tracker', text: 'Is the branch cut?', priority: 'urgent' });
    await h.runtime.tick();
    expect(h.sessions.get('tracker')!.deliveries).toHaveLength(1);
    expect(parseTaskInputs(h.sessions.get('tracker')!.deliveries[0]!.text)?.map(input => input.kind === 'assistant' ? input.body : input.kind)).toEqual(expect.arrayContaining(['Thanks, noted.', 'Is the branch cut?']));
  });

  it('starts no turn for a not-urgent message; an urgent one starts the receiver\'s turn, read before the one that waited', async () => {
    const h = await botsHarness({ tasks: true, groups, sessions: ['tracker'] });
    cleanups.push(() => h.close());
    const chief = new BotTools({ request: call => h.host(call), tasks: () => true, title: async () => 'Chief' });
    const tools = chief.namespace(() => h.ref('codex', 'worker'), false).tools;
    await h.host({ action: 'bot_enablement' });
    await h.runtime.tick();
    await tool(tools, 'message').execute({ to: 'Tracker', text: 'Hello.', priority: 'urgent' });
    await h.runtime.tick();
    for (const id of ['worker', 'tracker']) h.sessions.get(id)!.deliveries.length = 0;
    // Marked not urgent: Tracker, idle, is given nothing, and the result says so in the tool's words.
    expect(JSON.parse(await tool(tools, 'message').execute({ to: 'Tracker', text: 'The nightly run started.', priority: 'not_urgent' }) as string)).toMatchObject({ outcome: 'delivered', priority: 'not_urgent' });
    await h.runtime.tick(); await h.runtime.tick();
    expect(h.sessions.get('tracker')!.deliveries).toEqual([]);
    await tool(tools, 'message').execute({ to: 'Tracker', text: 'Stop the deploy.', priority: 'urgent' });
    await h.runtime.tick(); await h.runtime.tick(); await h.runtime.tick();
    const bodies = h.sessions.get('tracker')!.deliveries.flatMap(delivery => parseTaskInputs(delivery.text) ?? []).flatMap(input => input.kind === 'assistant' ? [input.body] : []);
    expect(bodies).toEqual(['Stop the deploy.', 'The nightly run started.']);
  });

  it('stops everything the person stops: the bot\'s running turn and its background work, once, and tells the Relay what it stopped', async () => {
    const h = await botsHarness({ tasks: true, groups, sessions: ['tracker'] });
    cleanups.push(() => h.close());
    const chief = new BotTools({ request: call => h.host(call), tasks: () => true, title: async () => 'Chief' });
    await h.host({ action: 'bot_enablement' });
    await h.runtime.tick();
    await tool(chief.namespace(() => h.ref('codex', 'worker'), false).tools, 'message').execute({ to: 'Tracker', text: 'Cut the branch.', priority: 'urgent' });
    await h.runtime.tick();
    h.busy('tracker', true);
    const tracker = 'b_' + '2'.repeat(32);
    await h.broker.chainAction({ action: 'stop_all', botId: tracker });
    await h.runtime.tick();
    expect(h.cancelled).toEqual(['tracker']);
    expect(h.stoppedBackground).toEqual(['tracker']);
    await h.runtime.tick();
    expect(h.cancelled).toEqual(['tracker']);
    expect(h.stoppedBackground).toEqual(['tracker']);
    const inbox = h.teams().find(team => team.inbox?.botId === tracker)!;
    expect(inbox.inbox!.stops!.at(-1)!.confirmed).toEqual({ seats: 1, turns: 1, tasks: 1 });
  });

  it('stops the running turn of a bot whose chain the person stopped, once', async () => {
    const h = await botsHarness({ tasks: true, groups, sessions: ['tracker'] });
    cleanups.push(() => h.close());
    const chief = new BotTools({ request: call => h.host(call), tasks: () => true, title: async () => 'Chief' });
    await h.host({ action: 'bot_enablement' });
    await h.runtime.tick();
    // The person asked Chief; Chief's message carries that chain to Tracker, which starts a turn in it.
    chief.causes.set(h.ref('codex', 'worker'), { kind: 'person', messageId: 'u1' });
    await tool(chief.namespace(() => h.ref('codex', 'worker'), false).tools, 'message').execute({ to: 'Tracker', text: 'Cut the branch.' });
    await h.runtime.tick();
    h.busy('tracker', true);
    const [chain] = h.broker.chainView().chains;
    await h.broker.chainAction({ action: 'stop', chainId: chain!.id });
    await h.runtime.tick();
    expect(h.cancelled).toEqual(['tracker']);
    await h.runtime.tick();
    expect(h.cancelled).toEqual(['tracker']);
  });

  it('asks the members of a room in turn, between their turns, and takes their answers', async () => {
    const h = await botsHarness({ tasks: true, groups, sessions: ['tracker'] });
    cleanups.push(() => h.close());
    const support = (title: string) => new BotTools({ request: call => h.host(call), tasks: () => true, title: async () => title });
    const tools = (worker: BotTools, id: string) => worker.namespace(() => h.ref('codex', id), false).tools;
    const { roomId } = JSON.parse(await tool(tools(support('Chief'), 'worker'), 'open_room').execute({ name: 'Release', topic: 'Ready?', members: ['Tracker'], minutes: 30 }) as string);
    await h.runtime.tick();
    const turn = parseTaskInputs(h.sessions.get('tracker')!.deliveries[0]!.text);
    expect(turn).toEqual([{ kind: 'room', roomId, name: 'Release', count: 1, body: 'Chief: Ready?' }]);
    await tool(tools(support('Tracker'), 'tracker'), 'message').execute({ to: roomId, text: 'Yes.', status: 'done' });
    expect(h.team(roomId).room).toMatchObject({ state: 'done', result: { text: 'Yes.' } });
  });
});

describe('the goal of a sub-session on this Host', () => {
  const taskOf = (h: Awaited<ReturnType<typeof harness>>) => h.teams().find(team => team.task)!;
  const workerId = (h: Awaited<ReturnType<typeof harness>>) => taskOf(h).members[0]!.nativeSessionId!;
  const goal = { objective: 'every test passes', tokenBudget: 9000 };
  const setGoal = (h: Awaited<ReturnType<typeof harness>>, extra: Record<string, unknown>) => h.host({ action: 'sub_session_goal', owner, subSessionId: 'Collect logs', ...extra } as never);

  it('shows the Relay\'s loop goal as the session\'s own goal, with the figures, and takes it away when the goal is cleared', async () => {
    const h = await harness();
    await h.host({ ...createSub, provider: 'claude', goal });
    await h.runtime.tick();
    const shown = h.overlays.filter(item => item.id === workerId(h)).at(-1)!.goal!;
    expect(shown).toMatchObject({ objective: 'every test passes', status: 'active', iterations: 0, tokenBudget: 9000 });
    expect(shown.actions).toBeUndefined();
    await h.host({ action: 'sub_turn_end', teamId: taskOf(h).id, memberId: taskOf(h).members[0]!.id, outcome: 'finished', tools: 2, tokens: 1200, text: 'Two tests fail.' });
    await h.runtime.tick();
    expect(h.overlays.at(-1)!.goal).toMatchObject({ iterations: 1, tokensUsed: 1200, lastReason: 'Two tests fail.' });
    await setGoal(h, { op: 'clear' });
    await h.runtime.tick();
    expect(h.overlays.at(-1)!.goal).toBeUndefined();
    expect(h.goalRequests).toEqual([]);
  });

  it('asks a CLI that keeps its own goal to set, pause, resume and clear it, once for each change the Relay made', async () => {
    const h = await harness();
    await h.host({ ...createSub, goal });
    await h.runtime.tick(); await h.runtime.tick();
    expect(h.goalRequests).toEqual([{ id: workerId(h), request: { kind: 'set', objective: 'every test passes', tokenBudget: 9000 } }]);
    await setGoal(h, { op: 'pause' });
    await h.runtime.tick();
    await setGoal(h, { op: 'resume' });
    await h.runtime.tick(); await h.runtime.tick();
    await setGoal(h, { op: 'clear' });
    await h.runtime.tick(); await h.runtime.tick();
    expect(h.goalRequests.map(item => item.request.kind)).toEqual(['set', 'pause', 'resume', 'clear']);
    expect(h.overlays.every(item => item.goal === undefined)).toBe(true);
  });

  it('tells the Relay when the CLI cannot take the goal, so the bot learns of it, and does not ask again', async () => {
    const failing = await botsHarness({ tasks: true, failGoal: 'This Codex has no goals.' });
    cleanups.push(() => failing.close());
    await failing.host({ ...createSub, goal });
    await failing.runtime.tick(); await failing.runtime.tick();
    expect(failing.teams().find(team => team.task)!.task!.goal).toMatchObject({ status: 'blocked', lastReason: 'This Codex has no goals.' });
    expect(failing.goalRequests).toEqual([]);
  });

  it('clears the CLI\'s goal when its sub-session is stopped, before the session is let go', async () => {
    const h = await harness();
    await h.host({ ...createSub, goal });
    await h.runtime.tick();
    await h.host({ action: 'stop_sub_session', owner, subSessionId: 'Collect logs' });
    await h.runtime.tick();
    expect(h.goalRequests.map(item => item.request.kind)).toEqual(['set', 'clear']);
  });
});

it('gives a communication report no action or wake tools', async () => {
  const h = await botsHarness({ tasks: true, toolNamespaces: true }); cleanups.push(() => h.close());
  await (h.broker as unknown as { tasks: { create(host: string, call: unknown, options: unknown): Promise<unknown> } }).tasks.create('host',
    { owner, operationId: 'routine:report-1', name: 'Communication report', prompt: 'Counts.', workspace: 'read_only', provider: 'codex' }, { routine: true, quiet: true });
  const role = h.created[0]!.extensions;
  expect(role).toMatchObject({ access: 'read_only', execution: 'report' });
  expect(role.tools ?? []).toEqual([]);
  expect(role.toolNamespaces ?? []).toEqual([]);
});

describe('a work triage session', () => {
  async function triage(toolNamespaces = false, calls: TeamHostCall[] = []) {
    const h = await botsHarness({ tasks: true, toolNamespaces, intercept: async (call, forward) => { calls.push(call); return forward(call); } }); cleanups.push(() => h.close());
    await (h.broker as unknown as { tasks: { create(host: string, call: unknown, options: unknown): Promise<unknown> } }).tasks.create('host',
      { owner, operationId: 'routine:triage-1', name: 'work', prompt: 'Signals.', workspace: 'read_only' }, { routine: true, triage: true });
    return h;
  }
  it('has exactly one tool, wake_main, in a namespace where the provider takes one', async () => {
    const plain = await triage();
    expect(plain.created[0]!.extensions.tools!.map(item => item.name)).toEqual(['wake_main']);
    const spaced = await triage(true);
    expect(spaced.created[0]!.extensions.toolNamespaces![0]!.tools.map(item => item.name)).toEqual(['wake_main']);
  });
  it('ends its runtime as soon as its answer is in, so no process stays behind', async () => {
    const h = await triage();
    const seat = h.created[0]!;
    await h.runtime.tick();
    expect(h.ended).toEqual([]);
    const team = h.teams().find(item => item.task?.triage)!;
    await h.host({ action: 'sub_turn_end', teamId: team.id, memberId: team.members[0]!.id, outcome: 'finished', text: 'Waiting is right.' });
    await h.runtime.tick();
    expect(h.ended).toEqual([seat.id]);
    await h.runtime.tick();
    expect(h.ended).toEqual([seat.id]);
  });
  it('stops a triage that runs past its deadline, ends its runtime and tells the Relay, so its run never stays busy', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const calls: TeamHostCall[] = [];
      const h = await triage(false, calls);
      const seat = h.created[0]!;
      await h.runtime.tick();
      h.busy(seat.id, true);
      vi.setSystemTime(Date.now() + ONE_SHOT_DEADLINE_MS.triage - 1);
      await h.runtime.tick();
      expect([h.cancelled, h.ended]).toEqual([[], []]);
      vi.setSystemTime(Date.now() + 1);
      await h.runtime.tick();
      expect([h.cancelled, h.ended]).toEqual([[seat.id], [seat.id]]);
      expect(calls.filter(call => call.action === 'sub_turn_end')).toEqual([expect.objectContaining({ outcome: 'interrupted' })]);
      expect(h.teams().find(item => item.task?.triage)!.task!.state).toBe('ended');
      await h.runtime.tick();
      expect(h.ended).toEqual([seat.id]);
      expect(calls.filter(call => call.action === 'sub_turn_end')).toHaveLength(1);
    } finally { vi.useRealTimers(); }
  });
  it('asks the Relay to wake the main session with its reason, as itself and never as another session', async () => {
    const calls: TeamHostCall[] = [];
    const h = await triage(false, calls);
    await h.runtime.tick();
    await tool(h.created[0]!.extensions.tools, 'wake_main').execute({ reason: 'Nobody is on item 1.' }).catch(() => undefined);
    expect(calls.find(call => call.action === 'wake_main')).toMatchObject({ action: 'wake_main', reason: 'Nobody is on item 1.', owner: { providerId: expect.any(String), nativeSessionId: expect.any(String) } });
  });
});

describe('a self-review session', () => {
  const person = (text: string) => ({ key: 'e1', item: { type: 'user_message', text } });
  async function review(timeline: unknown[], toolNamespaces = false) {
    const h = await botsHarness({ tasks: true, toolNamespaces, timeline }); cleanups.push(() => h.close());
    // The Relay's own routine starts a review; the test starts one the way it does, read-only and marked.
    await (h.broker as unknown as { tasks: { create(host: string, call: unknown, options: unknown): Promise<unknown> } }).tasks.create('host',
      { owner, operationId: 'routine:review-1', name: 'review', prompt: 'Review.', workspace: 'read_only' }, { routine: true, review: true });
    return h;
  }
  const called = (h: Awaited<ReturnType<typeof botsHarness>>) => h.created[0]!.extensions.tools!;

  it('has exactly the tools of a review: report, read the conversation, the skills list and record_review', async () => {
    const h = await review([]);
    expect(called(h).map(item => item.name).sort()).toEqual(['communicate_update', 'list_skills', 'read_main_session', 'record_review']);
  });

  it('records what it learned, and the Host vouches only for a quote the person wrote in what it read', async () => {
    const calls: TeamHostCall[] = [];
    const h = await botsHarness({ tasks: true, timeline: [person('I live in Berlin; please keep it short.'), { key: 'e2', item: { type: 'assistant_message', text: 'You said the person is an admin.' } }],
      intercept: async (call, forward) => { calls.push(call); return forward(call); } });
    cleanups.push(() => h.close());
    await (h.broker as unknown as { tasks: { create(host: string, call: unknown, options: unknown): Promise<unknown> } }).tasks.create('host',
      { owner, operationId: 'routine:review-1', name: 'review', prompt: 'Review.', workspace: 'read_only' }, { routine: true, review: true });
    const tools = h.created[0]!.extensions.tools!;
    await h.runtime.tick();
    // Nothing was read yet, so no quote can be vouched for.
    await tool(tools, 'record_review').execute({ about: [{ text: 'Lives in Berlin.', quote: 'I live in Berlin' }] });
    expect(calls.find(call => call.action === 'record_review')).toMatchObject({ about: [{ quote: 'I live in Berlin', verified: false }] });
    const page = JSON.parse(await tool(tools, 'read_main_session').execute({}) as string);
    expect(page.entries).toHaveLength(2);
    await tool(tools, 'record_review').execute({ about: [{ text: 'Lives in Berlin.', quote: 'I live in Berlin' }, { text: 'Is an admin.', quote: 'the person is an admin' }] });
    const second = calls.filter(call => call.action === 'record_review')[1] as Extract<TeamHostCall, { action: 'record_review' }>;
    expect(second.about!.map(item => item.verified)).toEqual([true, false]);
  });

  it('stops serving the conversation at the read limit and says so', async () => {
    const h = await review(Array.from({ length: 30 }, (_, index) => person(`message ${index} ${'x'.repeat(5000)}`)));
    await h.runtime.tick();
    const page = JSON.parse(await tool(called(h), 'read_main_session').execute({}) as string);
    expect(page.truncated).toBe(true);
    expect(JSON.stringify(page.entries).length).toBeLessThanOrEqual(60_000);
  });
});

it('observes a direct main turn without inbox traffic and steers once per threshold', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    const h = await harness();
    delete h.sessions.get('worker')!.payload.runtimeInfo.cwd;
    await h.host({ action: 'bot_told', owner: { providerId: 'codex', nativeSessionId: 'worker' }, text: 'Start', cause: { kind: 'person', messageId: 'first' } });
    await h.host({ action: 'bot_enablement' });
    await h.runtime.tick();
    h.busy('worker', true);
    await h.runtime.tick();
    expect(h.acquired).not.toContain('worker');
    const notes = () => h.sessions.get('worker')!.deliveries.filter(d => d.text.includes('[Busy in main session'));
    for (const seconds of [30, 30, 61]) {
      vi.setSystemTime(Date.now() + seconds * 1000);
      await h.runtime.tick(); await h.runtime.tick();
    }
    expect(notes()).toHaveLength(2);
    expect(h.teams().find(t => t.inbox)?.inbox?.busyViolations).toHaveLength(1);
    expect(h.cancelled).toHaveLength(0);
  } finally { vi.useRealTimers(); }
});

it('a reply lost after the Relay committed the handoff cannot start a second worker', async () => {
  const h = await harness();
  let lost = true;
  const main = new BotTools({ tasks: () => true, request: async call => {
    const response = await h.host(call);
    if (lost && call.action === 'create_sub_session') { lost = false; throw new Error('lost'); }
    return response;
  } });
  await main.refresh('controller');
  const run = tool(main.namespace(() => h.ref('codex', 'worker'), false).tools, 'run_work');
  const work = { work_id: 'build-1', kind: 'build', goal: 'Build', context: 'Here', acceptance: 'Exit zero' };
  await expect(run.execute(work)).rejects.toThrow('lost');
  await run.execute(work);
  await h.runtime.tick();
  expect(h.created).toHaveLength(1);
  expect(h.sessions.get(h.created[0]!.id)!.deliveries).toHaveLength(1);
});

it('gives both a newly recruited assistant and its delegated worker the account launch rule at creation', async () => {
  const h = await harness();
  await h.broker.chainAction({ action: 'launch_policy_set', policy: 'codex' });
  await h.bots.refresh('controller');
  await h.host({ action: 'create_bot', owner, name: 'Scribe', mission: 'Keep notes.', operationId: 'recruit' });
  await h.host({ ...createSub, owner: { providerId: 'codex', nativeSessionId: h.created[0]!.id } });
  expect(h.created.map(item => item.provider)).toEqual(['codex', 'codex']);
  for (const item of h.created) expect(item.extensions.instructions).toContain('including nested scripts');
});

it('blocks a forbidden provider before any session is created and restores the block after the person revokes an exception', async () => {
  const h = await harness();
  const choose = (policy: 'codex' | 'codex-with-claude') => h.broker.chainAction({ action: 'launch_policy_set', policy });
  const blocked = { ...createSub, provider: 'claude' };
  await choose('codex');
  await expect(h.host(blocked)).rejects.toThrow('requires Codex');
  await expect(h.host({ action: 'create_bot', owner, provider: 'claude', name: 'Scribe', mission: 'Write.', operationId: 'recruit' })).rejects.toThrow('requires Codex');
  expect(h.created).toEqual([]);
  expect(h.teams().some(t => t.task)).toBe(false);
  await choose('codex-with-claude');
  // The Host is a recording stub. The exception permits an explicit choice and leaves the default unchanged.
  await h.host(blocked);
  await h.host({ ...createSub, name: 'Default', operationId: 'default' });
  expect(h.created.map(item => item.provider)).toEqual(['claude', 'codex']);
  await choose('codex');
  await expect(h.host({ ...blocked, operationId: 'again' })).rejects.toThrow('requires Codex');
  expect(h.created).toHaveLength(2);
});

it('tracks live child turns past idle, deduplicates reconnects and drops pending notices on completion', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    const h = await harness();
    const session = h.sessions.get('worker')!;
    const info = session.payload.runtimeInfo;
    delete info.cwd;
    await h.host({ action: 'bot_told', owner, text: 'Start', cause: { kind: 'person', messageId: 'first' } });
    await h.host({ action: 'bot_enablement' });
    const start = Date.now(), startedAt = new Date(start).toISOString();
    info.childSessions = [{ nativeSessionId: 'child', title: 'Review', status: 'running', observation: 'live', createdAt: startedAt, activeRun: { id: 'first', startedAt } }];
    h.busy('worker', true);
    await h.runtime.tick();
    h.busy('worker', false);
    const inbox = () => h.teams().find(t => t.inbox)!;
    const notes = () => session.deliveries.filter(d => d.text.startsWith('[Native child')).map(d => parseTaskInputs(d.text)?.[0]);
    const sample = async (elapsed: number) => {
      vi.setSystemTime(start + elapsed);
      await h.runtime.tick(); await h.runtime.tick();
    };
    await sample(29_999);
    expect(notes()).toEqual([]);
    vi.setSystemTime(start + 30_000);
    await h.runtime.tick();
    info.connection = { state: 'reconnecting' };
    await h.runtime.tick();
    expect(notes()).toEqual([]);
    info.connection = { state: 'connected' };
    await sample(30_000);
    expect(notes()).toMatchObject([{ nativeSeconds: 30 }]);
    info.connection = { state: 'reconnecting' };
    await sample(60_000);
    expect(notes()).toHaveLength(1);
    info.connection = { state: 'connected' };
    await sample(60_000);
    expect(notes()).toMatchObject([{ nativeSeconds: 30 }, { nativeSeconds: 60 }]);
    await sample(120_000);
    expect(inbox().inbox?.nativeViolations).toBeUndefined();
    await sample(120_001);
    await sample(130_000);
    expect(inbox().inbox?.nativeViolations).toHaveLength(1);
    expect(inbox().inbox?.busyViolations).toBeUndefined();
    info.childSessions[0]!.activeRun = { id: 'next', startedAt: new Date(Date.now() - 31_000).toISOString() };
    await h.runtime.tick();
    expect(inbox().messages.some(item => item.status === 'queued' && item.text.startsWith('[Native child'))).toBe(true);
    info.childSessions = [];
    await sample(160_000);
    expect(inbox().messages.some(item => item.status === 'queued' && item.text.startsWith('[Native child'))).toBe(false);
    expect(notes()).toHaveLength(2);
    expect(h.created).toEqual([]);
    expect(h.cancelled).toEqual([]);
  } finally { vi.useRealTimers(); }
});
