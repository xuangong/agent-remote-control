import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { Options } from '@anthropic-ai/claude-agent-sdk';
import type { ProviderStreamItem } from '@orchardworks/agent-provider-sdk';
import { ClaudeAgentSession } from './session.js';

function runtime() {
  const pending: any[] = [];
  let release: (() => void) | undefined;
  let closed = false;
  let held = false;
  let input!: AsyncIterator<any>;
  let options!: Options;
  const push = (frame: any) => { pending.push(frame); release?.(); };
  const interrupts: unknown[] = [];
  let cancelled: string[] = [];
  const query = {
    async *[Symbol.asyncIterator]() { while (!closed) { if (pending.length) { const value = pending.shift(); if (value instanceof Error) throw value; yield value; }
      else await new Promise<void>((resolve) => { release = resolve; }); } },
    async initializationResult() { return {}; },
    async interrupt(options?: unknown) {
      interrupts.push(options);
      push({ type: 'result', subtype: 'success', is_error: false, session_id: 'native', uuid: `cancel-result-${interrupts.length}`, usage: {} });
      return { still_queued: [], cancelled };
    },
    async setPermissionMode() {},
    stopped: [] as string[],
    async stopTask(id: string) { (query.stopped as string[]).push(id); },
    close() { if (!held) closed = true; release?.(); },
  };
  return { hold() { held = true; }, push, interrupts, stopped: query.stopped, cancelOnInterrupt(ids: string[]) { cancelled = ids; }, get options() { return options; }, get closed() { return closed; },
    /** The Claude Code process ends: the SDK's message stream finishes. */
    end() { closed = true; release?.(); },
    nextInput: () => input.next(),
    factory(args: any) { input = args.prompt[Symbol.asyncIterator](); options = args.options; return query as any; } };
}

async function nextEvent(iterator: AsyncIterator<ProviderStreamItem>, type: string) {
  for (;;) { const next = await iterator.next(); if (next.done) throw new Error('Observation ended');
    if (next.value.type === 'observation' && next.value.event.type === type) return next.value.event; }
}

describe('stopping background work', () => {
  it('asks Claude Code to stop each background task it runs, by id, and none of its housekeeping', async () => {
    const native = runtime();
    const session = await ClaudeAgentSession.open({ sessionId: 'native' }, { query: native.factory });
    native.push({ type: 'system', subtype: 'background_tasks_changed', session_id: 'native', uuid: 'b1', tasks: [{ task_id: 'task-1' }, { task_id: 'watch', ambient: true }, { task_id: 'task-2' }] });
    await expect.poll(async () => (await session.stopBackground()).tasks).toBe(2);
    expect(native.stopped).toEqual(expect.arrayContaining(['task-1', 'task-2']));
    expect(native.stopped).not.toContain('watch');
    native.push({ type: 'system', subtype: 'background_tasks_changed', session_id: 'native', uuid: 'b2', tasks: [] });
    await expect.poll(async () => (await session.stopBackground()).tasks).toBe(0);
    await session.dispose();
  });
  it('is not quiet between turns while background tasks run, so nothing releases its runtime and ends them', async () => {
    const native = runtime();
    const session = await ClaudeAgentSession.open({ sessionId: 'native' }, { query: native.factory });
    await expect.poll(() => session.nativeState().quiet).toBe(true);
    native.push({ type: 'system', subtype: 'background_tasks_changed', session_id: 'native', uuid: 'b1', tasks: [{ id: 'task-1' }, { id: 'watch', ambient: true }] });
    await expect.poll(() => session.nativeState().quiet).toBe(false);
    native.push({ type: 'system', subtype: 'background_tasks_changed', session_id: 'native', uuid: 'b2', tasks: [{ id: 'watch', ambient: true }] });
    await expect.poll(() => session.nativeState().quiet).toBe(true);
    await session.dispose();
  });
});

describe('background work in the runtime info', () => {
  it('reports each background command as it starts and ends, in a runtime update and in the runtime info, never a subagent', async () => {
    const native = runtime();
    const session = await ClaudeAgentSession.open({ sessionId: 'native' }, { query: native.factory });
    const events = session.observe()[Symbol.asyncIterator]();
    native.push({ type: 'system', subtype: 'task_started', session_id: 'native', uuid: 't1', task_id: 'b1', task_type: 'local_bash', description: 'npx playwright test --repeat-each 30' });
    native.push({ type: 'system', subtype: 'task_started', session_id: 'native', uuid: 't2', task_id: 'a1', task_type: 'local_agent', description: 'Explore' });
    native.push({ type: 'system', subtype: 'background_tasks_changed', session_id: 'native', uuid: 'b1', tasks: [{ task_id: 'b1', task_type: 'local_bash', description: 'npx playwright test --repeat-each 30' }, { task_id: 'a1', task_type: 'local_agent', description: 'Explore' }] });
    let update: { runtimeInfo: { backgroundTasks?: Array<{ id: string; status: string }> } };
    do update = await nextEvent(events, 'runtime_updated') as typeof update; while (!update.runtimeInfo.backgroundTasks?.length);
    expect(update.runtimeInfo.backgroundTasks?.map(task => [task.id, task.status])).toEqual([['b1', 'running']]);
    native.push({ type: 'system', subtype: 'background_tasks_changed', session_id: 'native', uuid: 'b2', tasks: [] });
    native.push({ type: 'system', subtype: 'task_notification', session_id: 'native', uuid: 'n1', task_id: 'b1', status: 'failed', output_file: '', summary: '' });
    await expect.poll(async () => (await session.runtimeInfo()).backgroundTasks?.map(task => [task.id, task.status])).toEqual([['b1', 'failed']]);
    await session.dispose();
  });
});

describe('a turn Claude Code starts itself', () => {
  // After a turn ends with a background command still running, Claude Code wakes the session itself when the command finishes (a user row the stream
  // never shows, origin task-notification). Its reply and result are a turn like any other, so a sub-session's result reaches its bot.
  const assistant = (uuid: string, text: string) => ({ type: 'assistant', session_id: 'native', uuid, parent_tool_use_id: null, message: { id: uuid, role: 'assistant', model: 'claude', content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: {} } });
  it('is reported as a turn: it starts with its first reply and ends with its result', async () => {
    const native = runtime();
    const session = await ClaudeAgentSession.open({ sessionId: 'native' }, { query: native.factory });
    const output = session.observe()[Symbol.asyncIterator]();
    await session.sendMessage('Run the check in the background.');
    native.push({ type: 'system', subtype: 'background_tasks_changed', session_id: 'native', uuid: 'b1', tasks: [{ task_id: 'task-1' }] });
    native.push({ type: 'result', subtype: 'success', is_error: false, session_id: 'native', uuid: 'r1', usage: {} });
    await nextEvent(output, 'turn_completed');
    expect((await session.runtimeInfo()).status).toBe('idle');
    native.push({ type: 'system', subtype: 'task_notification', session_id: 'native', uuid: 'n1', task_id: 'task-1', status: 'completed', output_file: '/tmp/out', summary: 'done' });
    native.push({ type: 'system', subtype: 'background_tasks_changed', session_id: 'native', uuid: 'b2', tasks: [] });
    native.push(assistant('a2', 'The check passed.'));
    const started = await nextEvent(output, 'turn_started') as { turnId?: string };
    expect(started.turnId).toEqual(expect.any(String));
    expect((await session.runtimeInfo()).status).toBe('running');
    native.push({ type: 'result', subtype: 'success', is_error: false, session_id: 'native', uuid: 'r2', usage: { input_tokens: 5, output_tokens: 2 }, origin: { kind: 'task-notification' } });
    const completed = await nextEvent(output, 'turn_completed') as { turnId?: string };
    expect(completed.turnId).toBe(started.turnId);
    expect((await session.runtimeInfo()).status).toBe('idle');
    await session.dispose();
  });

  it('is reported for a turn that gives only its result, and never twice for one result', async () => {
    const native = runtime();
    const session = await ClaudeAgentSession.open({ sessionId: 'native' }, { query: native.factory });
    const output = session.observe()[Symbol.asyncIterator]();
    native.push({ type: 'result', subtype: 'success', is_error: false, session_id: 'native', uuid: 'r1', usage: {}, origin: { kind: 'task-notification' } });
    native.push({ type: 'result', subtype: 'success', is_error: false, session_id: 'native', uuid: 'r1', usage: {}, origin: { kind: 'task-notification' } });
    await nextEvent(output, 'turn_started');
    await nextEvent(output, 'turn_completed');
    // A later turn of its own input works as before.
    await session.sendMessage('Next.');
    await native.nextInput();
    native.push({ type: 'result', subtype: 'success', is_error: false, session_id: 'native', uuid: 'r3', usage: {} });
    const kinds: string[] = [];
    for (;;) { const next = await output.next(); if (next.value.type === 'observation' && next.value.event.type.startsWith('turn_')) kinds.push(next.value.event.type); if (kinds.at(-1) === 'turn_completed') break; }
    expect(kinds).toEqual(['turn_started', 'turn_completed']);
    await session.dispose();
  });

  // Claude Code 2.1.335's own order when a background command ends between turns (native-assumptions.local.test.ts): the notification, the level
  // that no task runs, its state `running`, then the turn. One job ends once: no update between its end and its report reads finished (N24).
  const wake = (task: string, status: string) => [
    { type: 'system', subtype: 'task_updated', session_id: 'native', uuid: `u-${task}`, task_id: task, patch: { status } },
    { type: 'system', subtype: 'task_notification', session_id: 'native', uuid: `n-${task}`, task_id: task, status, output_file: '/tmp/out', summary: 'done' },
    { type: 'system', subtype: 'background_tasks_changed', session_id: 'native', uuid: `b-${task}`, tasks: [] },
  ];
  const state = (event: any) => event.activeTurnId || event.runtimeInfo.status !== 'idle' ? 'working'
    : event.runtimeInfo.backgroundTasks?.some((task: { status: string }) => task.status === 'running') ? 'background' : 'finished';
  async function backgroundTurn(native: ReturnType<typeof runtime>) {
    const session = await ClaudeAgentSession.open({ sessionId: 'native' }, { query: native.factory });
    const output = session.observe()[Symbol.asyncIterator]();
    await session.sendMessage('Run the check in the background.');
    native.push({ type: 'system', subtype: 'task_started', session_id: 'native', uuid: 's1', task_id: 'task-1', task_type: 'local_bash', description: 'sleep 3' });
    native.push({ type: 'system', subtype: 'background_tasks_changed', session_id: 'native', uuid: 'b1', tasks: [{ task_id: 'task-1', task_type: 'local_bash' }] });
    native.push({ type: 'result', subtype: 'success', is_error: false, session_id: 'native', uuid: 'r1', usage: {} });
    await nextEvent(output, 'turn_completed');
    native.push({ type: 'system', subtype: 'session_state_changed', session_id: 'native', uuid: 'i1', state: 'idle' });
    return { session, output };
  }
  async function statesUntil(output: AsyncIterator<ProviderStreamItem>, last: string) {
    const states: string[] = [];
    for (;;) {
      const next = await output.next();
      if (next.done) throw new Error('Observation ended');
      if (next.value.type !== 'observation') continue;
      if (next.value.event.type === 'runtime_updated' && states.at(-1) !== state(next.value.event)) states.push(state(next.value.event));
      if (next.value.event.type === last) return states;
    }
  }

  it('starts when Claude Code is told a background command completed, so the job never reads finished before its report (N24)', async () => {
    const native = runtime();
    const { session, output } = await backgroundTurn(native);
    for (const frame of wake('task-1', 'completed')) native.push(frame);
    native.push({ type: 'system', subtype: 'session_state_changed', session_id: 'native', uuid: 'i2', state: 'running' });
    native.push({ type: 'system', subtype: 'init', session_id: 'native', uuid: 'init-2', model: 'claude' });
    native.push(assistant('a2', 'The check passed.'));
    native.push({ type: 'result', subtype: 'success', is_error: false, session_id: 'native', uuid: 'r2', usage: {}, origin: { kind: 'task-notification' } });
    const states = await statesUntil(output, 'turn_completed');
    expect(states).not.toContain('finished');
    expect((await session.runtimeInfo()).status).toBe('idle');
    await session.dispose();
  });

  it('starts none for a task that was stopped, which Claude Code does not report', async () => {
    const native = runtime();
    const { session, output } = await backgroundTurn(native);
    for (const frame of wake('task-1', 'stopped')) native.push(frame);
    native.push({ type: 'system', subtype: 'session_state_changed', session_id: 'native', uuid: 'i2', state: 'idle' });
    await expect.poll(() => session.nativeState().quiet).toBe(true);
    expect((await session.runtimeInfo()).status).toBe('idle');
    const kinds: string[] = [];
    for (;;) { const next = await output.next(); if (next.value.type !== 'observation') continue; kinds.push(next.value.event.type); if (next.value.event.type === 'runtime_updated' && state(next.value.event) === 'finished') break; }
    expect(kinds).not.toContain('turn_started');
    await session.dispose();
  });

  it('ends a wake Claude Code gave up before any reply when it says it is idle again', async () => {
    const native = runtime();
    const { session, output } = await backgroundTurn(native);
    for (const frame of wake('task-1', 'failed')) native.push(frame);
    native.push({ type: 'system', subtype: 'session_state_changed', session_id: 'native', uuid: 'i2', state: 'idle' });
    await nextEvent(output, 'turn_started');
    await nextEvent(output, 'turn_completed');
    await expect.poll(() => session.nativeState().quiet).toBe(true);
    await session.dispose();
  });

  it('does not take the reply of a subagent for a turn of its own', async () => {
    const native = runtime();
    const session = await ClaudeAgentSession.open({ sessionId: 'native' }, { query: native.factory });
    native.push({ ...assistant('s1', 'Subagent reply.'), parent_tool_use_id: 'tool-1' });
    native.push({ type: 'system', subtype: 'status', session_id: 'native', status: null });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect((await session.runtimeInfo()).status).toBe('idle');
    await session.dispose();
  });
});

describe('Claude persistent session', () => {
  it('tracks native plan-mode transitions in runtime information and persistence', async () => {
    const native = runtime();
    const session = await ClaudeAgentSession.open({ sessionId: 'native' }, { query: native.factory });
    native.push({ type: 'system', subtype: 'init', session_id: 'native', model: 'native-model', permissionMode: 'plan' });
    await expect.poll(async () => (await session.runtimeInfo()).planning?.active).toBe(true);
    native.push({ type: 'system', subtype: 'status', session_id: 'native', status: null, permissionMode: 'default' });
    await expect.poll(async () => (await session.runtimeInfo()).planning?.active).toBe(false);
    expect(JSON.parse((await session.runtimeInfo()).persistence!.opaque).planning).toBe(false);
    await session.dispose();
  });

  it('drains accepted observations then fails the iterator when the native stream fails', async () => {
    const native = runtime();
    const session = await ClaudeAgentSession.open({ sessionId: 'native' }, { query: native.factory });
    await session.sendMessage('Hello');
    native.push(new Error('native transport disconnected'));
    const output = session.observe()[Symbol.asyncIterator]();
    await nextEvent(output, 'turn_failed');
    await expect.poll(() => native.closed).toBe(true);
    expect((await session.runtimeInfo()).status).toBe('failed');
    const drain = async () => { for (;;) { const next = await output.next(); if (next.done) return; } };
    await expect(drain()).rejects.toThrow('native transport disconnected');
    await session.dispose();
  });

  it('uses native streaming input across turns', async () => {
    const native = runtime();
    const session = await ClaudeAgentSession.open({ sessionId: 'native', cwd: '/workspace' }, { query: native.factory });
    const output = session.observe()[Symbol.asyncIterator]();
    expect((await output.next()).value).toEqual({ type: 'history_boundary' });
    await session.sendMessage('First');
    expect((await native.nextInput()).value).toMatchObject({ type: 'user', session_id: 'native', message: { content: 'First' } });
    native.push({ type: 'result', subtype: 'success', is_error: false, session_id: 'native', uuid: 'done', usage: { input_tokens: 7, output_tokens: 3 } });
    await nextEvent(output, 'turn_completed');
    await session.sendMessage('Second');
    expect((await native.nextInput()).value).toMatchObject({ message: { content: 'Second' } });
    expect((await session.runtimeInfo()).status).toBe('running');
    await session.dispose();
    expect(native.closed).toBe(true);
  });

  it('interrupts the active native turn without closing the persistent query', async () => {
    const native = runtime();
    const session = await ClaudeAgentSession.open({ sessionId: 'native' }, { query: native.factory });
    const output = session.observe()[Symbol.asyncIterator]();
    await session.sendMessage('Wait');
    await session.cancel();
    await nextEvent(output, 'turn_canceled');
    expect((await session.runtimeInfo()).status).toBe('idle');
    expect(native.closed).toBe(false);
    await session.dispose();
  });

  it('ends the streamed text of an interrupted turn with an empty body before the turn is announced canceled, and keys its input', async () => {
    const native = runtime();
    const session = await ClaudeAgentSession.open({ sessionId: 'native' }, { query: native.factory });
    const observations: any[] = [];
    void (async () => { for await (const item of session.observe()) if (item.type === 'observation') observations.push(item); })().catch(() => {});
    await session.sendMessage('Wait');
    const input = (await native.nextInput()).value;
    native.push({ type: 'stream_event', session_id: 'native', event: { type: 'message_start', message: { id: 'msg-1' } } });
    native.push({ type: 'stream_event', session_id: 'native', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } });
    native.push({ type: 'stream_event', session_id: 'native', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Half' } } });
    await expect.poll(() => observations.some(({ itemIdentity }) => itemIdentity?.key === 'assistant:msg-1:0')).toBe(true);
    await session.cancel();
    await expect.poll(() => observations.some(({ event }) => event.type === 'turn_canceled')).toBe(true);
    const rows = observations.filter(({ event }) => event.type === 'timeline').map(({ event, itemIdentity }) => [itemIdentity.key, event.item.text, itemIdentity.completes === true]);
    expect(rows).toEqual([[`user:${input.uuid}`, 'Wait', true], ['assistant:msg-1:0', 'Half', false], ['assistant:msg-1:0', '', true]]);
    expect(observations.findIndex(({ event }) => event.type === 'timeline' && event.item.text === '' )).toBeLessThan(observations.findIndex(({ event }) => event.type === 'turn_canceled'));
    await session.dispose();
  });

  it('resolves a permission request as a live-only item keyed by its request id', async () => {
    const native = runtime();
    const session = await ClaudeAgentSession.open({ sessionId: 'native' }, { query: native.factory });
    const observations: any[] = [];
    void (async () => { for await (const item of session.observe()) if (item.type === 'observation') observations.push(item); })().catch(() => {});
    await session.sendMessage('Run it');
    void native.options.canUseTool!('Bash', { command: 'pwd' }, { signal: new AbortController().signal, toolUseID: 'tool-1' } as any);
    await expect.poll(() => observations.some(({ event }) => event.type === 'interaction_requested')).toBe(true);
    const request = observations.find(({ event }) => event.type === 'interaction_requested').event.request;
    await session.respondToInteraction(request.requestId, { kind: 'tool_approval', decision: 'allow', scope: 'once' });
    await expect.poll(() => observations.some(({ event }) => event.type === 'interaction_resolved')).toBe(true);
    const resolved = observations.find(({ event }) => event.type === 'interaction_resolved');
    expect(resolved.itemIdentity).toEqual({ key: `interaction:${request.requestId}`, completes: true, liveOnly: true });
    await session.dispose();
  });

  it('emits saved history before the boundary and preserves resume identity', async () => {
    const native = runtime();
    const session = await ClaudeAgentSession.open({ sessionId: 'native', cwd: '/workspace' }, { query: native.factory,
      catalog: { list: async () => [], info: async () => undefined, messages: async () => [], childStates: async () => [] } }, [
      { type: 'assistant', uuid: 'old', session_id: 'native', parent_tool_use_id: null, parent_agent_id: null,
        message: { id: 'old-msg', content: [{ type: 'text', text: 'Saved text' }] } },
    ], true);
    const output = session.observe()[Symbol.asyncIterator]();
    expect((await output.next()).value).toMatchObject({ delivery: 'history', event: { item: { text: 'Saved text' } } });
    expect((await output.next()).value).toEqual({ type: 'history_boundary' });
    expect(native.options).toMatchObject({ resume: 'native', cwd: '/workspace' });
    expect(native.options.sessionId).toBeUndefined();
    expect((await session.runtimeInfo()).persistence).toMatchObject({ providerId: 'claude', sessionId: 'native' });
    await session.dispose();
  });

  it('reports how full a reopened conversation is before its next turn', async () => {
    for (const resume of [true, false]) {
      const native = runtime();
      let asked = 0;
      const factory = (args: any) => Object.assign(native.factory(args), { getContextUsage: async () => { asked++; return { totalTokens: 824_541, rawMaxTokens: 1_000_000 }; } });
      const session = await ClaudeAgentSession.open({ sessionId: 'native', cwd: '/workspace' }, { query: factory,
        catalog: { list: async () => [], info: async () => undefined, messages: async () => [], childStates: async () => [] } }, [], resume);
      const output = session.observe()[Symbol.asyncIterator]();
      if (resume) expect(await nextEvent(output, 'usage_updated')).toMatchObject({ usage: { contextScope: 'current', contextWindowUsedTokens: 824_541, contextWindowMaxTokens: 1_000_000 } });
      else { await new Promise(resolve => setTimeout(resolve, 20)); expect(asked).toBe(0); }
      await session.dispose();
    }
  });

  it('replays saved history with the turn each entry belongs to, so reopened prompts stay editable', async () => {
    const native = runtime();
    const row = (uuid: string, type: 'user' | 'assistant', content: unknown, turnId?: string) => ({ type, uuid, session_id: 'native', parent_tool_use_id: null,
      parent_agent_id: null, message: { role: type, id: `${uuid}-msg`, content }, ...(turnId ? { turnId } : {}) });
    const session = await ClaudeAgentSession.open({ sessionId: 'native', cwd: '/workspace' }, { query: native.factory,
      catalog: { list: async () => [], info: async () => undefined, messages: async () => [], childStates: async () => [] } }, [
      row('summary', 'user', 'Compaction summary'),
      row('prompt', 'user', 'Saved prompt', 'prompt'),
      row('reply', 'assistant', [{ type: 'text', text: 'Saved reply' }], 'prompt'),
    ] as never, true);
    const items: Array<{ text?: string; turnId?: string }> = [];
    for await (const item of session.observe()) {
      if (item.type === 'history_boundary') break;
      if (item.type === 'observation' && item.event.type === 'timeline') items.push({ text: (item.event.item as { text?: string }).text, turnId: item.event.turnId });
    }
    expect(items).toEqual([{ text: 'Compaction summary', turnId: undefined }, { text: 'Saved prompt', turnId: 'prompt' }, { text: 'Saved reply', turnId: 'prompt' }]);
    await session.dispose();
  });

  it('fails and cleans up a query that never finishes initialization', async () => {
    const native = runtime();
    const factory = (args: any) => ({ ...native.factory(args), initializationResult: () => new Promise(() => undefined) });
    await expect(ClaudeAgentSession.open({ sessionId: 'native' }, { query: factory, requestTimeoutMs: 20 })).rejects.toThrow(/timed out/);
    expect(native.closed).toBe(true);
  });
});

describe('Claude input during an active turn', () => {
  const lifecycle = (command_uuid: string, state: string) => ({ type: 'command_lifecycle', session_id: 'native', uuid: `${command_uuid}-${state}`, command_uuid, state });
  const result = (user_message_uuid: string) => ({ type: 'result', subtype: 'success', is_error: false, session_id: 'native', uuid: `result-${user_message_uuid}`, user_message_uuid, usage: {} });

  it('folds a message into the running turn when the native runtime starts it before the turn ends', async () => {
    const native = runtime();
    const session = await ClaudeAgentSession.open({ sessionId: 'native' }, { query: native.factory });
    const output = session.observe()[Symbol.asyncIterator]();
    try {
      await session.sendMessage('First');
      const first = (await native.nextInput()).value;
      const acceptances: string[] = [];
      await session.sendMessage('Steer', { onAcceptance: ({ disposition }) => acceptances.push(disposition) });
      const steered = (await native.nextInput()).value;
      expect(steered).toMatchObject({ type: 'user', message: { content: 'Steer' } });
      expect(steered.uuid).not.toBe(first.uuid);
      native.push(lifecycle(steered.uuid, 'queued'));
      native.push(lifecycle(steered.uuid, 'started'));
      await expect.poll(() => acceptances).toEqual(['queued', 'handled']);
      native.push(lifecycle(steered.uuid, 'completed'));
      native.push(result(first.uuid));
      const completed = await nextEvent(output, 'turn_completed');
      expect(completed).toMatchObject({ turnId: first.uuid });
      expect((await session.runtimeInfo()).status).toBe('idle');
    } finally { await session.dispose(); }
  });

  it('ends a turn whose result names steered input folded into it', async () => {
    const native = runtime();
    const session = await ClaudeAgentSession.open({ sessionId: 'native' }, { query: native.factory });
    const output = session.observe()[Symbol.asyncIterator]();
    try {
      await session.sendMessage('First');
      const first = (await native.nextInput()).value;
      await session.sendMessage('Busy prompt');
      const steered = (await native.nextInput()).value;
      native.push(lifecycle(steered.uuid, 'queued'));
      native.push(lifecycle(steered.uuid, 'started'));
      native.push(result(steered.uuid));
      expect(await nextEvent(output, 'turn_completed')).toMatchObject({ turnId: first.uuid });
      expect((await session.runtimeInfo()).status).toBe('idle');
    } finally { await session.dispose(); }
  });

  it('ends a turn whose result names input the native runtime queued itself and ran with ours (a background task\'s notification)', async () => {
    const native = runtime();
    const session = await ClaudeAgentSession.open({ sessionId: 'native' }, { query: native.factory });
    const output = session.observe()[Symbol.asyncIterator]();
    try {
      await session.sendMessage('[Controller restarted · …]');
      const input = (await native.nextInput()).value;
      native.push(result('task-notification-row'));
      expect(await nextEvent(output, 'turn_completed')).toMatchObject({ turnId: input.uuid });
      expect((await session.runtimeInfo()).status).toBe('idle');
    } finally { await session.dispose(); }
  });

  it('after a resume, keeps the turn of our input running through the turn Claude Code runs first for a background command the earlier process left', async () => {
    const native = runtime();
    const session = await ClaudeAgentSession.open({ sessionId: 'native' }, { query: native.factory });
    const events = collect(session);
    try {
      await session.sendMessage('Does the sleep still run?');
      const input = (await native.nextInput()).value;
      native.push(lifecycle(input.uuid, 'queued'));
      native.push({ type: 'result', subtype: 'success', is_error: false, session_id: 'native', uuid: 'notification-result', usage: {} });
      await new Promise(resolve => setTimeout(resolve, 20));
      expect((await session.runtimeInfo()).status).toBe('running');
      native.push(lifecycle(input.uuid, 'started'));
      native.push(result(input.uuid));
      await expect.poll(() => events.filter(event => event.type === 'turn_completed')).toEqual([expect.objectContaining({ turnId: input.uuid })]);
      expect((await session.runtimeInfo()).status).toBe('idle');
    } finally { await session.dispose(); }
  });

  it('ends a turn Claude Code started itself (a background task woke it) when steered input folded into it names the result (item 57)', async () => {
    // 2026-12-10 19:01: a release sub-session woken by a task notification took its bot's message into that turn; the result named the message, the
    // turn was never seen to end, and 15 minutes later the turn watchdog released the runtime and ended the gate it ran in the background.
    const native = runtime();
    const session = await ClaudeAgentSession.open({ sessionId: 'native' }, { query: native.factory });
    const events = collect(session);
    try {
      native.push({ type: 'assistant', session_id: 'native', uuid: 'wake-1', parent_tool_use_id: null, message: { id: 'wake-1', role: 'assistant', model: 'claude', content: [{ type: 'text', text: 'Reading the gate log.' }], stop_reason: 'tool_use', usage: {} } });
      await expect.poll(async () => (await session.runtimeInfo()).status).toBe('running');
      await session.sendMessage('The Chromium half passed.');
      const steered = (await native.nextInput()).value;
      native.push(lifecycle(steered.uuid, 'queued'));
      native.push(lifecycle(steered.uuid, 'started'));
      native.push(result(steered.uuid));
      await expect.poll(() => events.filter(event => event.type === 'turn_completed')).toHaveLength(1);
      expect((await session.runtimeInfo()).status).toBe('idle');
    } finally { await session.dispose(); }
  });

  it('ends our turn canceled when its input is stopped while it waits in the native queue, so the next input starts a turn of its own (IM audit N27)', async () => {
    // 2026-12-16 01:27: after a restart, the person's message stopped the bot's restart turn while its input still waited behind Claude Code's own
    // turn; no result ever named it, the person's message was folded into it, and the bot read "working" for six minutes with an idle CLI.
    for (const notice of ['lifecycle', 'receipt'] as const) {
      const native = runtime();
      const session = await ClaudeAgentSession.open({ sessionId: 'native' }, { query: native.factory });
      const events = collect(session);
      try {
        const withdrawals: string[] = [];
        await session.sendMessage('[Controller restarted · …]', { onWithdrawn: ({ reason }) => withdrawals.push(reason) });
        const queued = (await native.nextInput()).value;
        native.push(lifecycle(queued.uuid, 'queued'));
        await new Promise(resolve => setTimeout(resolve, 5));
        if (notice === 'receipt') native.cancelOnInterrupt([queued.uuid]);
        await session.cancel();
        if (notice === 'lifecycle') native.push(lifecycle(queued.uuid, 'cancelled'));
        await expect.poll(() => events.filter(event => event.type === 'turn_canceled').map(event => event.turnId), { message: notice }).toEqual([queued.uuid]);
        expect(withdrawals).toEqual(['stopped']);
        await expect.poll(async () => (await session.runtimeInfo()).status).toBe('idle');

        await session.sendMessage('Please continue.');
        const next = (await native.nextInput()).value;
        await expect.poll(() => events.filter(event => event.type === 'turn_started').map(event => event.turnId)).toContain(next.uuid);
        native.push(lifecycle(next.uuid, 'started'));
        native.push(result(next.uuid));
        await expect.poll(() => events.filter(event => event.type === 'turn_completed').map(event => event.turnId)).toContain(next.uuid);
        expect((await session.runtimeInfo()).status).toBe('idle');
        expect((await session.runtimeInfo()).activeTurnId ?? null).toBeNull();
      } finally { await session.dispose(); }
    }
  });

  it('ends no turn with a second result for an input of ours whose turn already ended', async () => {
    const native = runtime();
    const session = await ClaudeAgentSession.open({ sessionId: 'native' }, { query: native.factory });
    const output = session.observe()[Symbol.asyncIterator]();
    try {
      await session.sendMessage('First');
      const first = (await native.nextInput()).value;
      native.push(result(first.uuid));
      await nextEvent(output, 'turn_completed');
      await session.sendMessage('Second');
      const second = (await native.nextInput()).value;
      native.push({ ...result(first.uuid), uuid: 'late-result-for-first' });
      native.push(result(second.uuid));
      expect(await nextEvent(output, 'turn_completed')).toMatchObject({ turnId: second.uuid });
      expect((await session.runtimeInfo()).status).toBe('idle');
    } finally { await session.dispose(); }
  });

  it('runs a message as the next turn when the native runtime starts it after the turn ends', async () => {
    const native = runtime();
    const session = await ClaudeAgentSession.open({ sessionId: 'native' }, { query: native.factory });
    const output = session.observe()[Symbol.asyncIterator]();
    try {
      await session.sendMessage('First');
      const first = (await native.nextInput()).value;
      const acceptances: string[] = [];
      await session.steer('Next', { onAcceptance: ({ disposition }) => acceptances.push(disposition) });
      const steered = (await native.nextInput()).value;
      native.push(lifecycle(steered.uuid, 'queued'));
      native.push(result(first.uuid));
      await nextEvent(output, 'turn_completed');
      await session.sendMessage('Behind');
      expect((await native.nextInput()).value).toMatchObject({ message: { content: 'Behind' } });
      native.push(lifecycle(steered.uuid, 'started'));
      expect(await nextEvent(output, 'turn_started')).toMatchObject({ turnId: steered.uuid });
      expect(acceptances).toEqual(['queued', 'started']);
      expect((await session.runtimeInfo()).status).toBe('running');
      native.push(result(steered.uuid));
      expect(await nextEvent(output, 'turn_completed')).toMatchObject({ turnId: steered.uuid });
    } finally { await session.dispose(); }
  });

  function collect(session: ClaudeAgentSession) {
    const events: any[] = [];
    void (async () => { for await (const item of session.observe()) if (item.type === 'observation') events.push(item.event); })().catch(() => {});
    return events;
  }
  const withdrawnItems = (events: any[]) => events.filter(event => event.type === 'timeline' && event.item.type === 'user_message' && event.item.withdrawn);

  it('stops queued input with the running turn and reports it withdrawn once', async () => {
    const native = runtime();
    const session = await ClaudeAgentSession.open({ sessionId: 'native' }, { query: native.factory });
    const events = collect(session);
    try {
      await session.sendMessage('First');
      const first = (await native.nextInput()).value;
      const acceptances: string[] = [], withdrawals: string[] = [];
      await session.sendMessage('Queued', { onAcceptance: ({ disposition }) => acceptances.push(disposition), onWithdrawn: ({ reason }) => withdrawals.push(reason) });
      const steered = (await native.nextInput()).value;
      native.push(lifecycle(steered.uuid, 'queued'));
      await expect.poll(() => acceptances).toEqual(['queued']);
      native.cancelOnInterrupt([steered.uuid]);
      await session.cancel();
      expect(native.interrupts).toEqual([{ cancelQueued: true }]);
      native.push(lifecycle(steered.uuid, 'cancelled'));
      await expect.poll(() => events.some(event => event.type === 'turn_canceled')).toBe(true);
      await expect.poll(() => withdrawnItems(events).length).toBe(1);
      expect(withdrawnItems(events)[0].item).toMatchObject({ text: 'Queued', withdrawn: { reason: 'stopped' } });
      expect(withdrawnItems(events)).toHaveLength(1);
      expect(withdrawals).toEqual(['stopped']);
      expect(events.filter(event => event.type === 'turn_started').map(event => event.turnId)).toEqual([first.uuid]);
      expect((await session.runtimeInfo()).status).toBe('idle');
    } finally { await session.dispose(); }
  });

  it('withdraws queued input reported only by its cancelled lifecycle and never input that already ran', async () => {
    const native = runtime();
    const session = await ClaudeAgentSession.open({ sessionId: 'native' }, { query: native.factory });
    const events = collect(session);
    try {
      await session.sendMessage('First');
      await native.nextInput();
      const withdrawals: string[] = [];
      await session.sendMessage('Folded', { onWithdrawn: ({ reason }) => withdrawals.push(reason) });
      const folded = (await native.nextInput()).value;
      await session.sendMessage('Queued', { onWithdrawn: ({ reason }) => withdrawals.push(`queued:${reason}`) });
      const queued = (await native.nextInput()).value;
      native.push(lifecycle(folded.uuid, 'queued'));
      native.push(lifecycle(folded.uuid, 'started'));
      native.push(lifecycle(queued.uuid, 'queued'));
      await session.cancel();
      native.push(lifecycle(folded.uuid, 'cancelled'));
      native.push(lifecycle(queued.uuid, 'cancelled'));
      await expect.poll(() => withdrawals).toEqual(['queued:stopped']);
      expect(withdrawnItems(events).map(event => event.item.text)).toEqual(['Queued']);
    } finally { await session.dispose(); }
  });

  it('stops queued input that waits between turns and keeps planning unchanged until it is resolved', async () => {
    const native = runtime();
    const session = await ClaudeAgentSession.open({ sessionId: 'native' }, { query: native.factory });
    const events = collect(session);
    try {
      await session.sendMessage('First');
      const first = (await native.nextInput()).value;
      const withdrawals: string[] = [];
      await session.sendMessage('Next', { onWithdrawn: ({ reason }) => withdrawals.push(reason) });
      const steered = (await native.nextInput()).value;
      native.push(lifecycle(steered.uuid, 'queued'));
      native.push(result(first.uuid));
      await expect.poll(() => events.some(event => event.type === 'turn_completed')).toBe(true);
      await expect(session.setPlanning(true)).rejects.toThrow(/only change while idle/);
      native.cancelOnInterrupt([steered.uuid]);
      await session.cancel();
      expect(native.interrupts).toEqual([{ cancelQueued: true }]);
      expect(withdrawals).toEqual(['stopped']);
      expect(events.some(event => event.type === 'turn_canceled')).toBe(false);
      await expect(session.cancel()).resolves.toBeUndefined();
      expect(native.interrupts).toHaveLength(1);
    } finally { await session.dispose(); }
  });

  it.each([[['msg_lifecycle_v1', 'interrupt_cancel_queued_v1'], true], [['msg_lifecycle_v1'], false], [[], false]] as const)(
    'accepts input during a turn only when Claude Code reports %j', async (capabilities, accepted) => {
      const native = runtime();
      const session = await ClaudeAgentSession.open({ sessionId: 'native' }, { query: native.factory });
      try {
        await session.sendMessage('First');
        await native.nextInput();
        native.push({ type: 'system', subtype: 'init', session_id: 'native', model: 'native-model', permissionMode: 'default', capabilities });
        await expect.poll(async () => (await session.runtimeInfo()).model).toBe('native-model');
        if (accepted) {
          await session.sendMessage('During');
          expect((await native.nextInput()).value).toMatchObject({ message: { content: 'During' } });
        } else await expect(session.sendMessage('During')).rejects.toThrow(/cannot accept input while a turn is running/);
      } finally { await session.dispose(); }
    });

  it('rejects steering without an active turn and keeps next-turn delivery unsupported', async () => {
    const native = runtime();
    const session = await ClaudeAgentSession.open({ sessionId: 'native' }, { query: native.factory });
    try {
      expect(session.capabilities.steer).toBe(true);
      await expect(session.steer('nothing to steer')).rejects.toThrow(/no active turn/);
      await expect(session.sendMessage('First', { delivery: 'next_turn' })).rejects.toThrow(/queued delivery/);
    } finally { await session.dispose(); }
  });
});

it('does not finish a later turn on duplicate results and reports the latest query accounting', async () => {
  const native = runtime();
  const session = await ClaudeAgentSession.open({ sessionId: 'native', model: 'root' }, { query: native.factory });
  const output = session.observe()[Symbol.asyncIterator]();
  try {
    await session.sendMessage('First');
    const first = (await native.nextInput()).value;
    const completed = { type: 'result', subtype: 'success', is_error: false, session_id: 'native', uuid: 'result-one', user_message_uuid: first.uuid,
      usage: { input_tokens: 10, output_tokens: 2 }, total_cost_usd: 2,
      modelUsage: { root: { inputTokens: 10, outputTokens: 2, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, contextWindow: 200000 } } };
    native.push(completed);
    const firstResult = await nextEvent(output, 'turn_completed');
    expect(firstResult).toMatchObject({ turnId: first.uuid, usage: { tokenScope: 'runtime', inputTokens: 10, totalCostUsd: 2 } });
    expect(firstResult).not.toHaveProperty('usage.contextWindowMaxTokens');
    await session.sendMessage('Second');
    const second = (await native.nextInput()).value;
    native.push(completed);
    native.push({ ...completed, uuid: 'replayed-other-envelope' });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect((await session.runtimeInfo()).status).toBe('running');
    native.push({ ...completed, uuid: 'result-two', user_message_uuid: second.uuid, total_cost_usd: 3,
      modelUsage: { root: { inputTokens: 20, outputTokens: 5, cacheReadInputTokens: 4, cacheCreationInputTokens: 3 } } });
    expect(await nextEvent(output, 'turn_completed')).toMatchObject({ turnId: second.uuid,
      usage: { tokenScope: 'runtime', inputTokens: 20, outputTokens: 5, cachedInputTokens: 4, cacheCreationInputTokens: 3, totalTokens: 32, totalCostUsd: 3 } });
  } finally { await session.dispose(); }
});

it('keeps native inline context usage and final accounting in the same turn', async () => {
  const native = runtime();
  const session = await ClaudeAgentSession.open({ sessionId: 'native', model: 'root' }, { query: native.factory });
  const output = session.observe()[Symbol.asyncIterator]();
  try {
    await session.sendMessage('/context');
    const input = (await native.nextInput()).value;
    native.push({ type: 'assistant', session_id: 'native', uuid: 'context-result', context_usage: { model: 'root', total_tokens: 123, raw_max_tokens: 200000 },
      message: { id: 'context-message', content: [{ type: 'text', text: 'Context table' }] } });
    native.push({ type: 'result', subtype: 'success', session_id: 'native', uuid: 'context-done', user_message_uuid: input.uuid, usage: {}, total_cost_usd: 0 });
    expect(await nextEvent(output, 'usage_updated')).toMatchObject({ turnId: input.uuid, usage: { contextScope: 'current', contextWindowUsedTokens: 123, contextWindowMaxTokens: 200000 } });
    expect(await nextEvent(output, 'turn_completed')).toMatchObject({ turnId: input.uuid, usage: { contextScope: 'current', contextWindowUsedTokens: 123, contextWindowMaxTokens: 200000 } });
  } finally { await session.dispose(); }
});

it('holds the permission mutation gate until a canceled plan approval settles natively', async () => {
  const native = runtime();
  let confirm!: () => void;
  const session = await ClaudeAgentSession.open({ sessionId: 'native', planning: true }, { query: (args) => ({
    ...native.factory(args), setPermissionMode: () => new Promise<void>((resolve) => { confirm = resolve; }),
  }) });
  const output = session.observe()[Symbol.asyncIterator]();
  try {
    await session.sendMessage('Plan a change');
    const decision = native.options.canUseTool!('ExitPlanMode', { plan: 'Make the change.' }, {
      signal: new AbortController().signal, toolUseID: 'exit-plan',
    });
    const request = await nextEvent(output, 'interaction_requested');
    if (request.type !== 'interaction_requested') throw new Error('Missing plan request');
    const approval = session.respondToInteraction(request.request.requestId, { kind: 'plan_approval', action: 'approve_and_resume' });
    const settled = approval.catch((error: unknown) => error);
    await session.cancel();
    await nextEvent(output, 'turn_canceled');
    expect((await session.runtimeInfo()).status).toBe('idle');
    await expect(session.sendMessage('Racing work')).rejects.toThrow(/setting change/);
    await expect(session.setSessionSetting('permissions', 'dontAsk')).resolves.toEqual({ status: 'deferred' });
    await expect(session.setPlanning(false)).rejects.toThrow(/idle/);
    await expect(decision).resolves.toMatchObject({ behavior: 'deny', interrupt: true });
    confirm(); expect(await settled).toMatchObject({ message: expect.stringMatching(/no longer active/) });
    expect((await session.runtimeInfo()).planning?.active).toBe(false);
    await session.sendMessage('After confirmation');
  } finally { confirm?.(); await session.dispose(); }
});

it('revokes native image reads after transport failure', async () => {
  const native = runtime();
  const session = await ClaudeAgentSession.open({ sessionId: 'native' }, { query: native.factory }, [{
    type: 'user', uuid: 'image-result', session_id: 'native', parent_tool_use_id: null, parent_agent_id: null,
    message: { content: [{ type: 'tool_result', tool_use_id: 'read', content: [{ type: 'image', source: {
      type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZ1kAAAAASUVORK5CYII=',
    } }] }] },
  }]);
  try {
    expect(session.capabilities.readResource).toBe(true);
    let locator = '';
    for await (const item of session.observe()) {
      if (item.type === 'history_boundary') break;
      if (item.type === 'observation' && item.resourceReferences?.length) locator = item.resourceReferences[0]!.readLocator;
    }
    expect(await session.readResource(locator)).toMatchObject({ status: 'available' });
    native.push(new Error('Transport ended'));
    await expect.poll(async () => (await session.runtimeInfo()).status).toBe('failed');
    expect(await session.readResource(locator)).toMatchObject({ status: 'unavailable' });
  } finally { await session.dispose(); }
});

it('sends ordered base64 image blocks and forwards rich input during an active turn', async () => {
  const root = await mkdtemp(join(tmpdir(), 'claude-input-'));
  const native = runtime();
  const session = await ClaudeAgentSession.open({ sessionId: 'native' }, { query: native.factory });
  try {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZ1kAAAAASUVORK5CYII=', 'base64');
    const jpg = Buffer.from([255, 216, 255, 224]);
    const paths = [join(root, 'one.png'), join(root, 'two.jpg')];
    await writeFile(paths[0]!, png); await writeFile(paths[1]!, jpg);
    const parts = [
      { type: 'text', text: 'before ' },
      { type: 'image', path: paths[0]!, mediaType: 'image/png', sha256: createHash('sha256').update(png).digest('hex'), label: 'image #1' },
      { type: 'text', text: ' between ' },
      { type: 'image', path: paths[1]!, mediaType: 'image/jpeg', sha256: createHash('sha256').update(jpg).digest('hex'), label: 'image #2' },
      { type: 'text', text: ' after' },
    ] as const;
    await session.sendMessageContent(parts);
    const sent = (await native.nextInput()).value;
    expect(sent.message.content.map((part: any) => part.type)).toEqual(['text', 'image', 'text', 'image', 'text']);
    expect(sent.message.content[1].source).toEqual({ type: 'base64', media_type: 'image/png', data: png.toString('base64') });
    expect(sent.message.content[3].source.data).toBe(jpg.toString('base64'));
    await session.sendMessageContent([parts[1]]);
    const steered = (await native.nextInput()).value;
    expect(steered.message.content).toHaveLength(1);
    expect(steered.uuid).not.toBe(sent.uuid);
    expect(session.capabilities.imageInput).toMatchObject({ maxImages: 8 });
  } finally { await session.dispose(); await rm(root, { recursive: true, force: true }); }
});

it('reserves submission during image reads and releases it on a failed image preparation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'claude-race-'));
  const native = runtime();
  const session = await ClaudeAgentSession.open({ sessionId: 'native' }, { query: native.factory });
  try {
    const path = join(root, 'missing.png');
    const sending = session.sendMessageContent([{ type: 'image', path, sha256: 'a'.repeat(64), mediaType: 'image/png', label: 'image #1' }]);
    await expect(session.sendMessage('racing')).rejects.toThrow(/submission in progress/);
    await expect(session.setPlanning(true)).rejects.toThrow(/idle/);
    await expect(sending).rejects.toThrow(/ENOENT/);
    expect((await session.runtimeInfo()).status).toBe('idle');
    await session.sendMessage('after failure');
    expect((await native.nextInput()).value.message.content).toBe('after failure');
  } finally { await session.dispose(); await rm(root, { recursive: true, force: true }); }
});



describe('the transcript records a Claude session holds', () => {
  const lifecycle = (command_uuid: string, state: string) => ({ type: 'command_lifecycle', session_id: 'native', uuid: `${command_uuid}-${state}`, command_uuid, state });
  const assistant = (uuid: string, model = 'native-model') => ({ type: 'assistant', uuid, session_id: 'native', parent_tool_use_id: null, message: { id: `${uuid}-msg`, model, role: 'assistant', content: [{ type: 'text', text: uuid }] } });

  it('are the rows it read at load and those it wrote since, newest last, so a reread can tell what something else wrote', async () => {
    const native = runtime();
    const session = await ClaudeAgentSession.open({ sessionId: 'native', cwd: '/workspace' }, { query: native.factory,
      catalog: { list: async () => [], info: async () => undefined, messages: async () => [], childStates: async () => [] } }, [
      { type: 'user', uuid: 'loaded-user', session_id: 'native', parent_tool_use_id: null, parent_agent_id: null, message: { role: 'user', content: 'Saved' } },
      { type: 'assistant', uuid: 'loaded-reply', session_id: 'native', parent_tool_use_id: null, parent_agent_id: null, message: { id: 'old-msg', content: [{ type: 'text', text: 'Saved reply' }] } },
    ] as never, true);
    try {
      await session.sendMessage('First');
      const first = (await native.nextInput()).value;
      native.push(assistant('reply'));
      // A sub-agent's row belongs to its own transcript, and a local command's output is a synthetic row the transcript does not hold.
      native.push({ ...assistant('child-row'), parent_tool_use_id: 'tool-1' });
      native.push(assistant('local-output', '<synthetic>'));
      const queued = await (async () => { await session.sendMessage('Withdrawn'); return (await native.nextInput()).value; })();
      native.push(lifecycle(queued.uuid, 'queued'));
      native.cancelOnInterrupt([queued.uuid]);
      await session.cancel();
      await expect.poll(() => session.nativeState().quiet).toBe(true);
      expect(session.nativeState().records).toEqual(['loaded-user', 'loaded-reply', first.uuid, 'reply']);
    } finally { await session.dispose(); }
  });
});

describe('a Claude Code process that exits under a turn', () => {
  it('fails the turn typed native_exited and ends the stream, so the Controller attaches the session again', async () => {
    const native = runtime();
    const session = await ClaudeAgentSession.open({ sessionId: 'native' }, { query: native.factory });
    const events: any[] = [];
    const reading = (async () => { for await (const item of session.observe()) if (item.type === 'observation') events.push(item.event); })().catch(() => 'ended');
    await session.sendMessage('Working');
    // The process ends: the SDK's message stream finishes with no result for the turn.
    native.end();
    await expect.poll(() => events.find(event => event.type === 'turn_failed')).toMatchObject({ code: 'native_exited', error: 'Claude Code exited.' });
    expect(await reading).toBe('ended');
    await session.dispose();
  });
});

describe('the usage limit Claude Code reports', () => {
  const rateLimit = (status: string, resetsAt?: number) => ({ type: 'rate_limit_event', session_id: 'native', uuid: `limit-${status}`, rate_limit_info: { status, ...(resetsAt === undefined ? {} : { resetsAt }), rateLimitType: 'five_hour' } });

  it('stops the turn it rejects with the typed native_usage_limited, and reports when the limit resets, until the next turn starts', async () => {
    const native = runtime();
    const session = await ClaudeAgentSession.open({ sessionId: 'native' }, { query: native.factory });
    const events: any[] = [];
    void (async () => { for await (const item of session.observe()) if (item.type === 'observation') events.push(item.event); })().catch(() => {});
    try {
      await session.sendMessage('Over the limit');
      const input = (await native.nextInput()).value;
      native.push(rateLimit('rejected', 1_800_000_000));
      native.push({ type: 'result', subtype: 'success', is_error: true, session_id: 'native', uuid: 'limited-result', user_message_uuid: input.uuid, usage: {} });
      await expect.poll(() => events.some(event => event.type === 'turn_failed')).toBe(true);
      expect(events.find(event => event.type === 'turn_failed')).toMatchObject({ code: 'native_usage_limited' });
      expect((await session.runtimeInfo()).usageLimit).toEqual({ resetsAt: 1_800_000_000_000 });
      expect(events.filter(event => event.type === 'runtime_updated').at(-1).runtimeInfo.usageLimit).toEqual({ resetsAt: 1_800_000_000_000 });
      await session.sendMessage('After the reset');
      expect((await session.runtimeInfo()).usageLimit).toBeUndefined();
      native.push(rateLimit('allowed'));
      native.push({ type: 'result', subtype: 'success', is_error: false, session_id: 'native', uuid: 'allowed-result', usage: {} });
      await expect.poll(() => events.filter(event => event.type === 'turn_completed').length).toBe(1);
      expect((await session.runtimeInfo()).usageLimit).toBeUndefined();
    } finally { await session.dispose(); }
  });

  it('fails a turn the limit did not stop without the code', async () => {
    const native = runtime();
    const session = await ClaudeAgentSession.open({ sessionId: 'native' }, { query: native.factory });
    const events: any[] = [];
    void (async () => { for await (const item of session.observe()) if (item.type === 'observation') events.push(item.event); })().catch(() => {});
    try {
      await session.sendMessage('Fails otherwise');
      native.push(rateLimit('allowed_warning', 1_800_000_000));
      native.push({ type: 'result', subtype: 'error_during_execution', is_error: true, session_id: 'native', uuid: 'failed-result', errors: ['Tool crashed'], usage: {} });
      await expect.poll(() => events.some(event => event.type === 'turn_failed')).toBe(true);
      expect(events.find(event => event.type === 'turn_failed')).toEqual(expect.not.objectContaining({ code: expect.anything() }));
      expect((await session.runtimeInfo()).usageLimit).toBeUndefined();
    } finally { await session.dispose(); }
  });
  it('finishes closing within its bounds when the native stream never ends after close, and tells its owner it is closed', async () => {
    vi.useFakeTimers();
    try {
      const native = runtime();
      const disposed = vi.fn();
      const session = await ClaudeAgentSession.open({ sessionId: 'native' }, { query: native.factory, onDispose: disposed });
      // The stream ignores close: the pump stays inside it.
      native.hold();
      let settled: 'resolved' | 'rejected' | undefined;
      const closing = session.dispose().then(() => { settled = 'resolved'; }, () => { settled = 'rejected'; });
      await vi.advanceTimersByTimeAsync(5000);
      await closing;
      expect(settled).toBe('resolved');
      expect(disposed).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });

});
