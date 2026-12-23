import { AgentOperationRejectedError } from '@orchardworks/agent-provider-sdk';
import type {
  AgentCapabilities,
  AgentInteractionResponse,
  AgentProviderAdapter,
  AgentResourceReadResult,
  AgentRuntimeInfo,
  AgentSession,
  ProviderStreamItem,
} from '@orchardworks/agent-provider-sdk';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import type { AgentManagerEvent } from './agent-manager-events.js';
import { AGENT_CLOSE_SETTLE_MS, AgentManager, InteractionResponseError } from './agent-manager.js';
import { InMemoryResourceStore } from './resources/resource-store.js';
import { createSettledSessionWire as createSessionWire } from './session-wire.test-fixture.js';

const capabilities: AgentCapabilities = {
  history: true,
  sendMessage: true,
  steer: false,
  cancel: false,
  readResource: false,
  interactions: { question: true, planApproval: true, toolApproval: true },
};

describe('AgentManager Timeline and Snapshot', () => {
  it('opens files in the conversation\'s folders, says when one is outside them, and allows the folder of a refused file on the owner\'s word', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'agent-manager-conversation-'));
    const worktree = await mkdtemp(join(tmpdir(), 'agent-manager-sub-worktree-'));
    const outside = await mkdtemp(join(tmpdir(), 'agent-manager-outside-'));
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aOioAAAAASUVORK5CYII=', 'base64');
    await writeFile(join(worktree, 'reference.png'), png);
    await writeFile(join(outside, 'notes.png'), png);
    const stream = new ManualProviderStream();
    stream.push({ type: 'history_boundary' });
    const allowed: string[] = [];
    const manager = await AgentManager.attach({
      agentId: 'bot-chat', provider: { providerId: 'codex', displayName: 'Codex' }, epoch: 'e',
      session: sessionFor(stream, { runtimeInfo: async () => ({ providerId: 'codex', sessionId: 'bot', status: 'idle', cwd: workspace }) }),
      conversationRoots: async () => [worktree, ...allowed],
      allowFolder: async folder => { allowed.push(folder); },
    });
    try {
      await manager.ready;
      expect((await manager.resolveResource('sub', join(worktree, 'reference.png'))).payload.state).toMatchObject({ status: 'available' });
      expect((await manager.resolveResource('outside', join(outside, 'notes.png'))).payload.state).toMatchObject({ status: 'unavailable', code: 'outside_conversation' });
      expect(allowed).toEqual([]);
      const opened = await manager.resolveResource('allow', join(outside, 'notes.png'), undefined, undefined, true);
      expect(allowed).toHaveLength(1);
      expect(opened.payload.state).toMatchObject({ status: 'available' });
      // A never-shared place is refused through the same policy, and nothing is allowed.
      const secret = join(outside, ['.', 'env'].join(''));
      await writeFile(secret, 'placeholder');
      await expect(manager.resolveResource('secret', secret, undefined, undefined, true)).rejects.toMatchObject({ code: 'folder_not_allowed' });
      expect(allowed).toHaveLength(1);
      // An image attachment names no folder of the Host.
      await manager.resolveResource('image', 'input-image:00000000-0000-4000-8000-000000000000', undefined, undefined, true);
      expect(allowed).toHaveLength(1);
    } finally {
      await manager.close();
      await Promise.all([workspace, worktree, outside].map(path => rm(path, { recursive: true, force: true })));
    }
  });

  it('resolves Markdown images only inside the session workspace and retains document context', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'agent-manager-local-resource-'));
    const outside = await mkdtemp(join(tmpdir(), 'agent-manager-outside-resource-'));
    const stream = new ManualProviderStream();
    const resourceStore = new InMemoryResourceStore();
    stream.push({ type: 'history_boundary' });
    await mkdir(join(workspace, 'docs', 'images'), { recursive: true });
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aOioAAAAASUVORK5CYII=', 'base64');
    await writeFile(join(workspace, 'docs', 'images', 'result.png'), png);
    await writeFile(join(outside, 'secret.png'), png);
    const manager = await AgentManager.attach({
      agentId: 'local-docs', provider: { providerId: 'codex', displayName: 'Codex' }, epoch: 'e',
      session: sessionFor(stream, {
        runtimeInfo: async () => ({ providerId: 'codex', sessionId: 'session-1', status: 'idle', cwd: workspace }),
      }),
      resourceStore,
    });
    try {
      await manager.ready;
      const resolved = await manager.resolveResource('resolve-one', './images/result.png', join(workspace, 'docs', 'report.md'));
      expect(resolved.payload.binding).toMatchObject({ locator: './images/result.png', status: 'available' });
      expect(resolved.payload).toMatchObject({ state: { status: 'available', imageDimensions: { width: 1, height: 1 } } });
      expect(resolved.payload).not.toHaveProperty('state.contentBase64');
      expect((await manager.readResource('read-one', resolved.payload.binding.resourceId)).payload.state)
        .toMatchObject({ status: 'available', mediaType: 'image/png', contentBase64: Buffer.from(png).toString('base64') });
      const denied = await manager.resolveResource('resolve-two', join(outside, 'secret.png'));
      expect(denied.payload.binding.status).toBe('unavailable');
      expect((await manager.readResource('crafted', join(outside, 'secret.png'))).payload.state.status).toBe('unavailable');
      const foreignStream = new ManualProviderStream();
      foreignStream.push({ type: 'history_boundary' });
      const foreign = await AgentManager.attach({
        agentId: 'foreign-session', provider: { providerId: 'codex', displayName: 'Codex' }, epoch: 'foreign',
        session: sessionFor(foreignStream), resourceStore,
      });
      try {
        await foreign.ready;
        expect((await foreign.readResource('foreign-read', resolved.payload.binding.resourceId)).payload.state.status)
          .toBe('unavailable');
      } finally {
        await foreign.close();
      }
    } finally {
      await manager.close();
      await Promise.all([rm(workspace, { recursive: true, force: true }), rm(outside, { recursive: true, force: true })]);
    }
  });
  it('replaces late native history without losing session state or duplicating subsequent rows', async () => {
    const stream = new ManualProviderStream();
    const row = (sourceKey: string, text: string, type: 'user_message' | 'assistant_message' = 'assistant_message') => ({
      type: 'observation' as const, sourceKey, occurredAt: 1, delivery: 'live' as const,
      event: { type: 'timeline' as const, provider: 'codex', item: { type, text, messageId: sourceKey } },
    });
    stream.push({ type: 'history_boundary' });
    const manager = await AgentManager.attach({ agentId: 'child', provider: { providerId: 'codex', displayName: 'Codex' }, session: sessionFor(stream), epoch: 'before' });
    const events: AgentManagerEvent[] = [];
    manager.subscribe((event) => events.push(event));
    try {
      await manager.ready;
      stream.push(row('answer', 'SECOND'));
      await expect.poll(() => events.filter((event) => event.type === 'agent_stream').length).toBe(1);
      const before = manager.snapshot();
      stream.push({ type: 'timeline_replacement', observations: [row('prompt', 'FOLLOW UP', 'user_message'), row('answer', 'SECOND')] });
      await expect.poll(() => events.some((event) => event.type === 'timeline_replacement')).toBe(true);
      const epoch = events.find((event) => event.type === 'timeline_replacement')!.epoch;
      await expect.poll(() => manager.fetchTimeline({ requestId: 'history', agentId: 'child', epoch, direction: 'tail', limit: 20 }).payload.entries.length).toBe(2);
      stream.push(row('answer', 'SECOND'));
      stream.push(row('third', 'THIRD'));
      await expect.poll(() => manager.fetchTimeline({ requestId: 'history', agentId: 'child', epoch, direction: 'tail', limit: 20 }).payload.entries.map((entry) => entry.item)).toEqual([
        { type: 'user_message', text: 'FOLLOW UP', messageId: 'prompt' },
        { type: 'assistant_message', text: 'SECOND', messageId: 'answer' },
        { type: 'assistant_message', text: 'THIRD', messageId: 'third' },
      ]);
      expect(manager.snapshot().payload.runtimeInfo).toEqual(before.payload.runtimeInfo);
    } finally { await manager.close(); }
  });
  it('publishes native child relationships and refreshed capabilities on the session wire', async () => {
    const stream = new ManualProviderStream();
    stream.push({ type: 'history_boundary' });
    const mutableCapabilities = { ...capabilities };
    const session = sessionFor(stream, { capabilities: mutableCapabilities });
    const manager = await AgentManager.attach({ agentId: 'parent', provider: { providerId: 'codex', displayName: 'Codex' }, session, epoch: 'e' });
    const output: unknown[] = [];
    const wire = createSessionWire(manager, (json) => output.push(JSON.parse(json)));
    try {
      await manager.ready;
      await wire.receive(JSON.stringify({ protocolVersion: '1.8.0', type: 'negotiate' }));
      mutableCapabilities.sendMessage = false;
      const child = { nativeSessionId: 'child', title: 'Review', createdAt: '2026-09-10T00:00:00.000Z', status: 'waiting' as const, observation: 'live' as const };
      stream.push({ type: 'observation', sourceKey: 'children:1', occurredAt: Date.now(), delivery: 'live', event: {
        type: 'runtime_updated', provider: 'codex', runtimeInfo: { providerId: 'codex', sessionId: 'native-parent', status: 'running', childSessions: [child] },
      } });
      await expect.poll(() => manager.snapshot().payload.runtimeInfo.childSessions).toEqual([child]);
      expect(manager.snapshot().payload.capabilities.sendMessage).toBe(false);
      expect(output).toContainEqual(expect.objectContaining({ type: 'agent_update', payload: expect.objectContaining({ capabilities: expect.objectContaining({ sendMessage: false }), runtimeInfo: expect.objectContaining({ childSessions: [child] }) }) }));
      await expect(manager.sendMessage('Disallowed')).rejects.toThrow('send_message');
    } finally { wire.close(); await manager.close(); }
  });
  it('loads command documentation on demand over the resource wire and rejects removed bindings', async () => {
    const stream = new ManualProviderStream();
    stream.push({ type: 'history_boundary' });
    let present = true;
    const reads: string[] = [];
    const session = sessionFor(stream, {
      capabilities: { ...capabilities, commands: true, readResource: true },
      listCommands: async () => present ? [{ id: 'inspect', name: 'inspect', kind: 'skill', description: 'Inspect', documentation: 'skill:inspect' }] : [],
      readResource: async (locator) => { reads.push(locator); return { status: 'available', bytes: new TextEncoder().encode('# Inspect'), mediaType: 'text/plain' }; },
    });
    const manager = await AgentManager.attach({ agentId: 'docs', provider: { providerId: 'codex', displayName: 'Codex' }, session, epoch: 'e' });
    try {
      await manager.ready;
      const command = (await manager.listCommands())[0]!;
      expect(reads).toEqual([]);
      expect(command.documentation).toMatchObject({ locator: 'skill:inspect', status: 'pending' });
      const output: unknown[] = [];
      const wire = createSessionWire(manager, (json) => output.push(JSON.parse(json)));
      await wire.receive(JSON.stringify({ protocolVersion: '1.8.0', type: 'negotiate' }));
      await wire.receive(JSON.stringify({ protocolVersion: '1.8.0', type: 'resource_request', payload: { requestId: 'r', agentId: 'docs', resourceId: command.documentation!.resourceId } }));
      expect(output).toContainEqual(expect.objectContaining({ type: 'resource_response', payload: expect.objectContaining({ resourceId: command.documentation!.resourceId,
        state: expect.objectContaining({ status: 'available', contentBase64: Buffer.from('# Inspect').toString('base64') }) }) }));
      expect(reads).toEqual(['skill:inspect']);
      present = false;
      expect((await manager.readResource('stale', command.documentation!.resourceId)).payload.state.status).toBe('unavailable');
      expect((await manager.readResource('unknown', 'skill:/etc/hosts')).payload.state.status).toBe('unavailable');
      expect(reads).toEqual(['skill:inspect']);
      wire.close();
    } finally { await manager.close(); }
  });
  it.each(['failure', 'cancel'] as const)('rejects sends immediately during a native command and permits sends after %s', async (ending) => {
    const stream = new ManualProviderStream();
    stream.push({ type: 'history_boundary' });
    let fail!: (error: Error) => void;
    const gate = new Promise<never>((_resolve, reject) => { fail = reject; });
    const sent: string[] = [];
    const session = sessionFor(stream, {
      capabilities: { ...capabilities, commands: true, queueMessage: true, cancel: true },
      async listCommands() { return [{ id: 'native:wait', name: 'wait', description: 'Wait natively', kind: 'command' }]; },
      async executeCommand() { return gate; },
      async cancel() { fail(new Error('Native canceled')); },
      async sendMessage(text) { sent.push(text); },
    });
    const manager = await AgentManager.attach({ agentId: 'agent-1', provider: { providerId: 'codex', displayName: 'Codex' }, session, epoch: 'epoch-1' });
    try {
      await manager.ready;
      const command = manager.executeCommand('native:wait', '');
      const rejected = expect(command).rejects.toThrow(ending === 'cancel' ? 'Native canceled' : 'Native failed');
      await expect(manager.sendMessage('Immediate')).rejects.toThrow('busy');
      await expect(manager.sendMessage('Later', { delivery: 'next_turn' })).rejects.toThrow('busy');
      expect(sent).toEqual([]);
      if (ending === 'cancel') await manager.cancel();
      else fail(new Error('Native failed'));
      await rejected;
      await manager.sendMessage('After native settlement');
      expect(sent).toEqual(['After native settlement']);
    } finally { await manager.close(); }
  });

  it.each([undefined, 'immediate', 'next_turn'] as const)('passes %s delivery directly to the native provider', async (delivery) => {
    const stream = new ManualProviderStream();
    stream.push({ type: 'history_boundary' });
    const calls: unknown[][] = [];
    const session = sessionFor(stream, {
      capabilities: { ...capabilities, queueMessage: true },
      async sendMessage(...args) { calls.push(args); },
    });
    const manager = await AgentManager.attach({ agentId: 'agent-1', provider: { providerId: 'codex', displayName: 'Codex' }, session, epoch: 'epoch-1' });
    try {
      await manager.ready;
      const text = '  Keep this\nexact text  ';
      if (delivery === undefined) await manager.sendMessage(text);
      else await manager.sendMessage(text, { delivery });
      expect(calls).toEqual([delivery === undefined ? [text] : [text, { delivery }]]);
    } finally { await manager.close(); }
  });

  it('rejects next-turn delivery when the provider has no native queue', async () => {
    const stream = new ManualProviderStream();
    stream.push({ type: 'history_boundary' });
    const calls: unknown[][] = [];
    const session = sessionFor(stream, { async sendMessage(...args) { calls.push(args); } });
    const manager = await AgentManager.attach({ agentId: 'agent-1', provider: { providerId: 'codex', displayName: 'Codex' }, session, epoch: 'epoch-1' });
    try {
      await manager.ready;
      await expect(manager.sendMessage('Later', { delivery: 'next_turn' })).rejects.toThrow('queue_message');
      expect(calls).toEqual([]);
      await manager.sendMessage('Now', { delivery: 'immediate' });
      expect(calls).toEqual([['Now', { delivery: 'immediate' }]]);
    } finally { await manager.close(); }
  });

  it('refreshes command availability and preserves native arguments and results', async () => {
    const stream = new ManualProviderStream();
    stream.push({ type: 'history_boundary' });
    let available = true;
    const calls: unknown[] = [];
    const command = { id: 'native:inspect', name: 'inspect', description: 'Inspect natively', kind: 'command' as const };
    const session = sessionFor(stream, {
      capabilities: { ...capabilities, commands: true },
      async listCommands() { return available ? [command] : []; },
      async executeCommand(id, args) { calls.push([id, args]); return { text: 'Native result' }; },
    });
    const manager = await AgentManager.attach({ agentId: 'agent-1', provider: { providerId: 'codex', displayName: 'Codex' }, session, epoch: 'epoch-1' });
    try {
      await manager.ready;
      expect(await manager.listCommands()).toEqual([command]);
      const args = '  first "second third"\n  final  ';
      await expect(manager.executeCommand(command.id, args)).resolves.toEqual({ text: 'Native result' });
      expect(calls).toEqual([[command.id, args]]);
      available = false;
      await expect(manager.executeCommand(command.id, '')).rejects.toThrow('no longer available');
      expect(calls).toHaveLength(1);
    } finally { await manager.close(); }
  });

  it('rejects command discovery and execution without the advertised capability', async () => {
    const stream = new ManualProviderStream();
    stream.push({ type: 'history_boundary' });
    const calls: string[] = [];
    const session = sessionFor(stream, {
      async listCommands() { calls.push('list'); return []; },
      async executeCommand() { calls.push('execute'); return {}; },
    });
    const manager = await AgentManager.attach({ agentId: 'agent-1', provider: { providerId: 'codex', displayName: 'Codex' }, session, epoch: 'epoch-1' });
    try {
      await manager.ready;
      await expect(manager.listCommands()).rejects.toThrow('list_commands');
      await expect(manager.executeCommand('native:inspect', '')).rejects.toThrow('execute_command');
      expect(calls).toEqual([]);
    } finally { await manager.close(); }
  });

  it('accepts settings while running without blocking input and publishes native confirmation', async () => {
    const stream = new ManualProviderStream(); stream.push({ type: 'history_boundary' });
    const gate = deferred(); let value = 'first'; const calls: string[] = [];
    const session = sessionFor(stream, {
      capabilities: { ...capabilities, sessionSettings: true },
      async setSessionSetting(_id, next) { calls.push('select'); await gate.promise; value = next; },
      async sendMessage() { calls.push('send'); },
      async runtimeInfo() { return { providerId: 'codex', sessionId: 'session-1', status: 'running', settings: [{ id: 'model', category: 'model', label: 'Model', value, options: [{ value: 'first', label: 'First' }, { value: 'second', label: 'Second' }], mutable: true, scope: 'session' }] }; },
    });
    const manager = await AgentManager.attach({ agentId: 'agent-1', provider: { providerId: 'codex', displayName: 'Codex' }, session, epoch: 'epoch-1' });
    try {
      await manager.ready;
      await expect(manager.setSessionSetting('model', 'invented')).rejects.toThrow();
      await manager.setSessionSetting('model', 'second');
      expect(manager.snapshot().payload.settingChanges).toMatchObject([{ settingId: 'model', targetValue: 'second', confirmedValue: 'first', status: 'pending' }]);
      expect(manager.snapshot().payload.runtimeInfo.settings?.[0]?.value).toBe('first');
      await manager.sendMessage('Hello');
      expect(calls).toEqual(['select', 'send']);
      gate.resolve();
      await expect.poll(() => manager.snapshot().payload.settingChanges).toEqual([]);
      expect(manager.snapshot().payload.runtimeInfo.settings?.[0]?.value).toBe('second');
    } finally { gate.resolve(); await manager.close(); }
  });

  it('serializes planning selection with message submission and publishes authoritative state before acknowledgement', async () => {
    const stream = new ManualProviderStream();
    stream.push({ type: 'history_boundary' });
    const gate = deferred();
    const calls: string[] = [];
    let active = false;
    const session = sessionFor(stream, {
      capabilities: { ...capabilities, planning: true },
      async setPlanning(value) { calls.push('select'); await gate.promise; active = value; },
      async sendMessage() { calls.push(active ? 'send-in-plan' : 'send-in-default'); },
      async runtimeInfo() { return { providerId: 'codex', sessionId: 'session-1', status: 'idle', planning: { active } }; },
    });
    const manager = await AgentManager.attach({ agentId: 'agent-1', provider: { providerId: 'codex', displayName: 'Codex' }, session, epoch: 'epoch-1' });
    await manager.ready;
    const selected = manager.setPlanning(true);
    await nextEventLoopTurn();
    const sent = manager.sendMessage('Inspect this.');
    await nextEventLoopTurn();
    expect(calls).toEqual(['select']);
    expect(manager.snapshot().payload.runtimeInfo.planning).toEqual({ active: false });
    gate.resolve();
    await selected;
    expect(manager.snapshot().payload.runtimeInfo.planning).toEqual({ active: true });
    await sent;
    expect(calls).toEqual(['select', 'send-in-plan']);
    await manager.close();
  });

  it.each(['unsupported', 'running', 'waiting'] as const)('rejects a planning change while %s', async (state) => {
    const stream = new ManualProviderStream();
    stream.push({ type: 'history_boundary' });
    let changed = false;
    const session = sessionFor(stream, {
      capabilities: { ...capabilities, ...(state === 'unsupported' ? {} : { planning: true }) },
      async setPlanning() { changed = true; },
      async runtimeInfo() { return { providerId: 'codex', sessionId: 'session-1', status: state === 'unsupported' ? 'idle' : state }; },
    });
    const manager = await AgentManager.attach({ agentId: 'agent-1', provider: { providerId: 'codex', displayName: 'Codex' }, session, epoch: 'epoch-1' });
    await manager.ready;
    await expect(manager.setPlanning(true)).rejects.toThrow();
    expect(changed).toBe(false);
    await manager.close();
  });

  it('creates and resumes Provider sessions through the same manager contract', async () => {
    const calls: unknown[] = [];
    const createStream = new ManualProviderStream();
    const resumeStream = new ManualProviderStream();
    createStream.push({ type: 'history_boundary' });
    resumeStream.push({ type: 'history_boundary' });
    const adapter: AgentProviderAdapter = {
      descriptor: { providerId: 'codex', displayName: 'Codex' },
      async createSession(config) { calls.push(['create', config]); return sessionFor(createStream); },
      async resumeSession(handle) { calls.push(['resume', handle]); return sessionFor(resumeStream); },
    };

    const created = await AgentManager.create({
      agentId: 'agent-created', adapter, config: { sessionId: 'session-1', cwd: '/workspace' }, epoch: 'epoch-created',
    });
    const resumed = await AgentManager.resume({
      agentId: 'agent-resumed', adapter,
      handle: { providerId: 'codex', sessionId: 'session-1', opaque: 'resume-1' }, epoch: 'epoch-resumed',
    });
    await Promise.all([created.ready, resumed.ready]);

    expect(calls).toEqual([
      ['create', { sessionId: 'session-1', cwd: '/workspace' }],
      ['resume', { providerId: 'codex', sessionId: 'session-1', opaque: 'resume-1' }],
    ]);
    expect(created.snapshot().payload.id).toBe('agent-created');
    expect(resumed.snapshot().payload.id).toBe('agent-resumed');
    await Promise.all([created.close(), resumed.close()]);
  });

  it('disposes a created session that cannot honor explicit planning', async () => {
    const stream = new ManualProviderStream();
    stream.push({ type: 'history_boundary' });
    let disposed = false;
    const adapter: AgentProviderAdapter = {
      descriptor: { providerId: 'codex', displayName: 'Codex' },
      async createSession() { return sessionFor(stream, { async dispose() { disposed = true; } }); },
      async resumeSession() { throw new Error('Unexpected resume.'); },
    };
    await expect(AgentManager.create({
      agentId: 'agent-created', adapter, config: { sessionId: 'session-1', planning: true }, epoch: 'epoch-created',
    })).rejects.toThrow('set_planning');
    expect(disposed).toBe(true);
  });

  it('delegates supported message, steering, and cancellation commands', async () => {
    const providerStream = new ManualProviderStream();
    providerStream.push({ type: 'history_boundary' });
    const calls: unknown[] = [];
    const session = sessionFor(providerStream, {
      capabilities: { ...capabilities, steer: true, cancel: true },
      async sendMessage(text) { calls.push(['message', text]); },
      async steer(text) { calls.push(['steer', text]); },
      async cancel() { calls.push(['cancel']); },
    });
    const manager = await AgentManager.attach({
      agentId: 'agent-1', provider: { providerId: 'codex', displayName: 'Codex' }, session, epoch: 'epoch-1',
    });
    await manager.ready;

    await manager.sendMessage('Continue.');
    await manager.steer('Use the new target.');
    await manager.cancel();

    expect(calls).toEqual([
      ['message', 'Continue.'], ['steer', 'Use the new target.'], ['cancel'],
    ]);
    await manager.close();
  });

  it('protects a live answer until its own turn starts more tool work', async () => {
    const stream = new ManualProviderStream();
    const manager = await AgentManager.attach({ agentId: 'a', provider: { providerId: 'codex', displayName: 'Codex' },
      epoch: 'e', session: sessionFor(stream) });
    try {
      stream.push({ type: 'history_boundary' });
      await manager.ready;
      stream.push({ type: 'observation', sourceKey: 'start', occurredAt: 1, delivery: 'live',
        event: { type: 'turn_started', provider: 'codex', turnId: 'a' } });
      stream.push({ type: 'observation', sourceKey: 'reply', occurredAt: 2, delivery: 'live',
        event: { type: 'timeline', provider: 'codex', item: { type: 'assistant_message', text: 'Checking' } } });
      const tool = (turnId: string, status: 'running' | 'completed'): ProviderStreamItem => ({
        type: 'observation', sourceKey: turnId + status, occurredAt: 3, delivery: 'live',
        event: { type: 'timeline', provider: 'codex', turnId, item: { type: 'tool_call', name: 'read', callId: turnId + status,
          status, error: null, detail: { type: 'other', description: 'Read' } } },
      });
      stream.push(tool('old', 'running'));
      stream.push(tool('a', 'completed'));
      await nextEventLoopTurn();
      expect(manager.isAnswering()).toBe(true);
      stream.push(tool('a', 'running'));
      await nextEventLoopTurn();
      expect(manager.isAnswering()).toBe(false);
    } finally { await manager.close(); }
  });

  it('records a canonical row before broadcast and keeps Timeline state out of Snapshot', async () => {
    const providerStream = new ManualProviderStream();
    const manager = await AgentManager.attach({
      agentId: 'agent-1',
      provider: { providerId: 'codex', displayName: 'Codex' },
      session: sessionFor(providerStream),
      epoch: 'epoch-1',
      clock: () => new Date('2026-09-02T00:00:00.000Z'),
    });
    let visibleDuringBroadcast: unknown;
    manager.subscribe((event) => {
      if (event.type !== 'agent_stream' || event.event.type !== 'timeline') return;
      visibleDuringBroadcast = manager.fetchTimeline({
        requestId: 'tail-during-broadcast', agentId: 'agent-1', direction: 'tail', limit: 10,
      }).payload.entries;
    });

    providerStream.push({
      type: 'observation', sourceKey: 'native-1', occurredAt: 1_725_000_000_000, delivery: 'history',
      event: {
        type: 'timeline', provider: 'codex', turnId: 'turn-1',
        item: { type: 'assistant_message', messageId: 'message-1', text: 'Hello' },
      },
    });
    providerStream.push({ type: 'history_boundary' });
    await manager.ready;

    expect(visibleDuringBroadcast).toEqual([
      expect.objectContaining({ seqStart: 1, seqEnd: 1, item: expect.objectContaining({ text: 'Hello' }) }),
    ]);
    const snapshot = manager.snapshot();
    expect(snapshot).toMatchObject({
      protocolVersion: '1.8.0', type: 'agent_snapshot',
      payload: { id: 'agent-1', providerId: 'codex', pendingInteractions: [] },
    });
    expect(snapshot.payload).not.toHaveProperty('timeline');
    expect(snapshot.payload).not.toHaveProperty('epoch');
    expect(snapshot.payload).not.toHaveProperty('cursor');
    await manager.close();
  });

  it('retires a throwing listener without failing the Agent or later delivery', async () => {
    const providerStream = new ManualProviderStream();
    const manager = await AgentManager.attach({
      agentId: 'agent-1', provider: { providerId: 'codex', displayName: 'Codex' },
      session: sessionFor(providerStream), epoch: 'epoch-1',
    });
    providerStream.push({ type: 'history_boundary' });
    await manager.ready;
    const received: string[] = [];
    manager.subscribe(() => { throw new Error('listener failed'); });
    manager.subscribe((event) => {
      if (event.type === 'agent_stream' && event.event.type === 'timeline'
        && event.event.item.type === 'assistant_message') received.push(event.event.item.text);
    });

    providerStream.push(timelineObservation('listener-row-1', 'First.', 1));
    await nextEventLoopTurn();
    providerStream.push(timelineObservation('listener-row-2', 'Second.', 2));
    await nextEventLoopTurn();

    expect(received).toEqual(['First.', 'Second.']);
    expect(manager.snapshot().payload).toMatchObject({ status: 'idle', runtimeInfo: { status: 'idle' } });
    await manager.close();
  });

  it('deduplicates history/live overlap and converges projected history with accepted live meaning', async () => {
    const providerStream = new ManualProviderStream();
    const manager = await AgentManager.attach({
      agentId: 'agent-1', provider: { providerId: 'codex', displayName: 'Codex' },
      session: sessionFor(providerStream), epoch: 'epoch-1',
    });
    const liveText: string[] = [];
    manager.subscribe((event) => {
      if (event.type === 'agent_stream' && event.event.type === 'timeline'
        && event.event.item.type === 'assistant_message') liveText.push(event.event.item.text);
    });
    const first = timelineObservation('shared-row', 'Hello ', 1);
    if (first.type !== 'observation') throw new Error('Expected an observation fixture.');
    providerStream.push({ ...first, delivery: 'history' });
    providerStream.push(first);
    providerStream.push(timelineObservation('live-row', 'world', 2));
    providerStream.push({ type: 'history_boundary' });
    await manager.ready;

    const history = manager.fetchTimeline({
      requestId: 'tail', agentId: 'agent-1', direction: 'tail', limit: 10,
    }).payload.entries;
    expect(liveText.join('')).toBe('Hello world');
    expect(history).toEqual([
      expect.objectContaining({
        seqStart: 1, seqEnd: 2,
        item: { type: 'assistant_message', messageId: 'message-1', text: 'Hello world' },
      }),
    ]);
    await manager.close();
  });

  it('replaces the Timeline epoch before recording rehydrated Provider rows', async () => {
    const providerStream = new ManualProviderStream();
    const manager = await AgentManager.attach({
      agentId: 'agent-1', provider: { providerId: 'codex', displayName: 'Codex' },
      session: sessionFor(providerStream), epoch: 'epoch-1',
    });
    providerStream.push({ type: 'history_boundary' });
    await manager.ready;
    providerStream.push(timelineObservation('old-row', 'Old output.', 1));
    await nextEventLoopTurn();

    const events: string[] = [];
    manager.subscribe((event) => events.push(event.type));
    manager.replaceTimeline('epoch-2');
    providerStream.push(timelineObservation('new-row', 'Rehydrated output.', 2));
    await nextEventLoopTurn();

    expect(events).toEqual(['timeline_replacement', 'timeline_rebuilt', 'agent_stream']);
    expect(manager.fetchTimeline({
      requestId: 'tail', agentId: 'agent-1', direction: 'tail', limit: 10,
    }).payload).toMatchObject({
      epoch: 'epoch-2',
      entries: [expect.objectContaining({ seqStart: 1, item: expect.objectContaining({ text: 'Rehydrated output.' }) })],
    });
    expect(manager.fetchTimeline({
      requestId: 'old-after', agentId: 'agent-1', direction: 'after',
      cursor: { epoch: 'epoch-1', seq: 1 }, limit: 10,
    }).payload).toMatchObject({ reset: true, staleCursor: true, entries: [] });
    await manager.close();
  });

  it('eagerly ingests a recorded resource and serves it after the Provider reader is disposed', async () => {
    const providerStream = new ManualProviderStream();
    let manager!: AgentManager;
    let recordedBeforeRead = false;
    let disposed = false;
    const session = sessionFor(providerStream, {
      capabilities: { ...capabilities, readResource: true },
      async readResource(locator) {
        expect(locator).toBe('artifacts/chart.png');
        recordedBeforeRead = manager.fetchTimeline({
          requestId: 'during-ingestion', agentId: 'agent-1', direction: 'tail', limit: 10,
        }).payload.entries.some(({ item }) => item.type === 'assistant_message' && item.text.includes(locator));
        return {
          status: 'available', mediaType: 'image/png',
          bytes: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1]),
        };
      },
      async dispose() {
        disposed = true;
        providerStream.finish();
      },
    });
    manager = await AgentManager.attach({
      agentId: 'agent-1', provider: { providerId: 'codex', displayName: 'Codex' }, session, epoch: 'epoch-1',
    });
    const liveResources: unknown[] = [];
    manager.subscribe((event) => {
      if (event.type === 'agent_stream' && event.event.type === 'timeline') {
        liveResources.push(event.row?.resources);
      }
    });

    providerStream.push({
      type: 'observation', sourceKey: 'resource-message', occurredAt: 1, delivery: 'history',
      event: {
        type: 'timeline', provider: 'codex',
        item: { type: 'assistant_message', text: 'Generated ![chart](artifacts/chart.png).' },
      },
    });
    providerStream.push({ type: 'history_boundary' });
    await manager.ready;
    await nextEventLoopTurn();

    const historyResources = manager.fetchTimeline({
      requestId: 'tail', agentId: 'agent-1', direction: 'tail', limit: 10,
    }).payload.entries[0]?.resources;
    expect(recordedBeforeRead).toBe(true);
    expect(liveResources).toEqual([[
      expect.objectContaining({ locator: 'artifacts/chart.png', status: 'pending' }),
    ]]);
    expect(historyResources).toEqual([
      expect.objectContaining({ locator: 'artifacts/chart.png', status: 'available' }),
    ]);
    expect((liveResources[0] as Array<{ resourceId: string }>)[0]?.resourceId).toBe(historyResources?.[0]?.resourceId);

    const resourceId = historyResources?.[0]?.resourceId;
    if (!resourceId) throw new Error('Expected an ingested resource.');
    await manager.close();
    expect(disposed).toBe(true);

    const output: Array<Record<string, unknown>> = [];
    const freshClient = createSessionWire(manager, (json) => output.push(JSON.parse(json) as Record<string, unknown>));
    await freshClient.receive(JSON.stringify({ protocolVersion: '1.8.0', type: 'negotiate' }));
    output.length = 0;
    await freshClient.receive(JSON.stringify({
      protocolVersion: '1.8.0', type: 'resource_request',
      payload: { requestId: 'resource-read', agentId: 'agent-1', resourceId },
    }));

    expect(output).toEqual([expect.objectContaining({
      type: 'resource_response',
      payload: expect.objectContaining({
        requestId: 'resource-read', agentId: 'agent-1', resourceId,
        state: expect.objectContaining({
          status: 'available', mediaType: 'image/png', byteLength: 9, contentBase64: 'iVBORw0KGgoB',
        }),
      }),
    })]);
    freshClient.close();
  });

  it('uses an observation-scoped read locator without exposing it in Timeline bindings', async () => {
    const providerStream = new ManualProviderStream();
    const reads: string[] = [];
    const manager = await AgentManager.attach({
      agentId: 'agent-1',
      provider: { providerId: 'codex', displayName: 'Codex' },
      epoch: 'epoch-1',
      session: sessionFor(providerStream, {
        capabilities: { ...capabilities, readResource: true },
        async readResource(locator) {
          reads.push(locator);
          return {
            status: 'available',
            mediaType: 'image/png',
            bytes: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1]),
          };
        },
      }),
    });
    providerStream.push({
      type: 'observation',
      sourceKey: 'generated-resource-row',
      occurredAt: 1,
      delivery: 'history',
      resourceReferences: [{ locator: 'artifacts/chart.png', readLocator: 'provider-resource:revision-one' }],
      event: {
        type: 'timeline',
        provider: 'codex',
        item: {
          type: 'tool_call',
          callId: 'write-one',
          name: 'write',
          detail: { type: 'write', filePath: 'artifacts/chart.png' },
          status: 'completed',
          error: null,
        },
      },
    });
    providerStream.push({ type: 'history_boundary' });
    await manager.ready;
    await nextEventLoopTurn();

    const binding = manager.fetchTimeline({
      requestId: 'tail-read-locator', agentId: 'agent-1', direction: 'tail', limit: 10,
    }).payload.entries[0]?.resources[0];
    expect(reads).toEqual(['provider-resource:revision-one']);
    expect(binding).toMatchObject({ locator: 'artifacts/chart.png', status: 'available' });
    expect(binding).not.toHaveProperty('readLocator');
    await manager.close();
  });

  it('delivers a pending resource binding without waiting for Provider bytes', async () => {
    const providerStream = new ManualProviderStream();
    const pendingRead = deferred<{ status: 'unavailable'; reason: string }>();
    const manager = await AgentManager.attach({
      agentId: 'agent-1', provider: { providerId: 'codex', displayName: 'Codex' }, epoch: 'epoch-1',
      session: sessionFor(providerStream, {
        capabilities: { ...capabilities, readResource: true },
        readResource: () => pendingRead.promise,
      }),
    });
    providerStream.push({ type: 'history_boundary' });
    await manager.ready;
    const liveResources: unknown[] = [];
    const terminalUpdates: unknown[] = [];
    manager.subscribe((event) => {
      if (event.type === 'agent_stream' && event.event.type === 'timeline') liveResources.push(event.row?.resources);
      if (event.type === 'resource_update') terminalUpdates.push(event);
    });
    const wireOutput: Array<Record<string, unknown>> = [];
    const wire = createSessionWire(manager, (json) => wireOutput.push(JSON.parse(json) as Record<string, unknown>));
    await wire.receive(JSON.stringify({ protocolVersion: '1.8.0', type: 'negotiate' }));
    await wire.receive(JSON.stringify({
      protocolVersion: '1.8.0', type: 'timeline_subscription',
      payload: { requestId: 'subscribe-resource', agentIds: ['agent-1'] },
    }));
    wireOutput.length = 0;

    providerStream.push({
      type: 'observation', sourceKey: 'slow-resource', occurredAt: 2, delivery: 'live',
      event: {
        type: 'timeline', provider: 'codex',
        item: { type: 'assistant_message', text: 'Generated [output](output.png).' },
      },
    });
    await nextEventLoopTurn();

    const pendingBinding = manager.fetchTimeline({
      requestId: 'pending-tail', agentId: 'agent-1', direction: 'tail', limit: 10,
    }).payload.entries[0]?.resources[0];
    expect(liveResources).toEqual([[pendingBinding]]);
    expect(pendingBinding).toMatchObject({ locator: 'output.png', status: 'pending' });
    expect(wireOutput).toEqual([expect.objectContaining({
      type: 'agent_stream',
      payload: expect.objectContaining({
        event: expect.objectContaining({ resources: [pendingBinding] }),
      }),
    })]);
    expect((await manager.readResource('pending-read', pendingBinding!.resourceId)).payload.state)
      .toEqual({ status: 'pending', retryAfterMs: 250 });

    pendingRead.resolve({ status: 'unavailable', reason: 'The generated file expired.' });
    await nextEventLoopTurn();

    expect(terminalUpdates).toEqual([expect.objectContaining({
      type: 'resource_update', agentId: 'agent-1', resourceId: pendingBinding!.resourceId,
      state: { status: 'unavailable', reason: 'The generated file expired.' },
    })]);
    expect(wireOutput.slice(1)).toEqual([expect.objectContaining({
      protocolVersion: '1.8.0',
      type: 'resource_update',
      payload: expect.objectContaining({
        agentId: 'agent-1', resourceId: pendingBinding!.resourceId,
        state: { status: 'unavailable', reason: 'The generated file expired.' },
      }),
    })]);
    expect((wireOutput[1]?.payload as Record<string, unknown>)).not.toHaveProperty('requestId');
    expect((await manager.readResource('unavailable-read', pendingBinding!.resourceId)).payload.state)
      .toEqual({ status: 'unavailable', reason: 'The generated file expired.' });
    expect(manager.fetchTimeline({
      requestId: 'available-tail', agentId: 'agent-1', direction: 'tail', limit: 10,
    }).payload.entries[0]?.resources[0]).toEqual({ ...pendingBinding, status: 'unavailable' });
    wire.close();
    await manager.close();
  });

  it('replaces a provisional same-content binding so live reduction converges with history', async () => {
    const providerStream = new ManualProviderStream();
    const secondRead = deferred<AgentResourceReadResult>();
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1]);
    let readCount = 0;
    const manager = await AgentManager.attach({
      agentId: 'agent-1', provider: { providerId: 'codex', displayName: 'Codex' }, epoch: 'epoch-1',
      session: sessionFor(providerStream, {
        capabilities: { ...capabilities, readResource: true },
        async readResource() {
          readCount += 1;
          if (readCount === 1) return { status: 'available', mediaType: 'image/png', bytes: pngBytes };
          return secondRead.promise;
        },
      }),
    });
    providerStream.push({ type: 'history_boundary' });
    await manager.ready;

    const wireOutput: Array<Record<string, unknown>> = [];
    const wire = createSessionWire(manager, (json) => wireOutput.push(JSON.parse(json) as Record<string, unknown>));
    await wire.receive(JSON.stringify({ protocolVersion: '1.8.0', type: 'negotiate' }));
    await wire.receive(JSON.stringify({
      protocolVersion: '1.8.0', type: 'timeline_subscription',
      payload: { requestId: 'subscribe-resources', agentIds: ['agent-1'] },
    }));
    wireOutput.length = 0;

    providerStream.push({
      type: 'observation', sourceKey: 'first-resource-row', occurredAt: 1, delivery: 'live',
      event: {
        type: 'timeline', provider: 'codex',
        item: { type: 'assistant_message', messageId: 'message-1', text: 'First [output](output.png).' },
      },
    });
    await nextEventLoopTurn();
    providerStream.push({
      type: 'observation', sourceKey: 'second-resource-row', occurredAt: 2, delivery: 'live',
      event: {
        type: 'timeline', provider: 'codex',
        item: {
          type: 'tool_call', callId: 'write-1', name: 'write', status: 'completed', error: null,
          detail: { type: 'other', description: 'Reuse [output](output.png).' },
        },
      },
    });
    await nextEventLoopTurn();

    const streamMessages = wireOutput.filter(({ type }) => type === 'agent_stream');
    const firstBinding = ((((streamMessages[0]?.payload as Record<string, unknown>).event as Record<string, unknown>)
      .resources as Array<Record<string, unknown>>)[0]);
    const provisionalBinding = ((((streamMessages[1]?.payload as Record<string, unknown>).event as Record<string, unknown>)
      .resources as Array<Record<string, unknown>>)[0]);
    expect(firstBinding.status).toBe('pending');
    expect(provisionalBinding).toMatchObject({ locator: 'output.png', status: 'pending' });
    expect(provisionalBinding.resourceId).not.toBe(firstBinding.resourceId);

    secondRead.resolve({ status: 'available', mediaType: 'image/png', bytes: pngBytes });
    await nextEventLoopTurn();
    await wire.receive(JSON.stringify({
      protocolVersion: '1.8.0', type: 'timeline_request',
      payload: { requestId: 'tail-after-settlement', agentId: 'agent-1', direction: 'tail', limit: 10 },
    }));

    const secondStreamIndex = wireOutput.findIndex((message) => message === streamMessages[1]);
    const replacementIndex = wireOutput.findIndex(({ type }) => type === 'timeline_resource_binding_replaced');
    const terminalUpdateIndex = wireOutput.findIndex(
      ({ type }, index) => type === 'resource_update' && index > secondStreamIndex,
    );
    expect(replacementIndex).toBeGreaterThan(secondStreamIndex);
    expect(terminalUpdateIndex).toBeGreaterThan(replacementIndex);

    type ReducedRow = {
      seqStart: number;
      seqEnd: number;
      resources: Array<{ locator: string; resourceId: string; status: string }>;
    };
    const liveRows = new Map<number, ReducedRow>();
    for (const message of wireOutput) {
      const payload = message.payload as Record<string, unknown> | undefined;
      if (message.type === 'agent_stream') {
        const event = payload?.event as Record<string, unknown> | undefined;
        if (event?.type !== 'timeline') continue;
        const seq = payload?.seq as number;
        liveRows.set(seq, {
          seqStart: seq,
          seqEnd: seq,
          resources: structuredClone(event.resources) as ReducedRow['resources'],
        });
      } else if (message.type === 'timeline_resource_binding_replaced') {
        const seq = payload?.seq as number;
        const row = liveRows.get(seq);
        const previous = payload?.previous as ReducedRow['resources'][number];
        const replacement = payload?.replacement as ReducedRow['resources'][number];
        if (row) {
          row.resources = row.resources.map((resource) => (
            resource.locator === previous.locator && resource.resourceId === previous.resourceId
              ? structuredClone(replacement)
              : resource
          ));
        }
      } else if (message.type === 'resource_update') {
        const resourceId = payload?.resourceId;
        const state = payload?.state as { status: string };
        for (const row of liveRows.values()) {
          row.resources = row.resources.map((resource) => (
            resource.resourceId === resourceId ? { ...resource, status: state.status } : resource
          ));
        }
      }
    }
    const historyPage = wireOutput.find(({ type }) => type === 'timeline_page');
    const historyEntries = ((historyPage?.payload as Record<string, unknown>).entries as Array<ReducedRow>)
      .map(({ seqStart, seqEnd, resources }) => ({ seqStart, seqEnd, resources }));

    expect([...liveRows.values()]).toEqual(historyEntries);
    expect(historyEntries[1]?.resources[0]?.resourceId).toBe(firstBinding.resourceId);
    wire.close();
    await manager.close();
  });
});

describe('AgentManager interactions', () => {
  it('invalidates a pending request without fabricating a completed interaction', async () => {
    const stream = new ManualProviderStream();
    stream.push({
      type: 'observation', sourceKey: 'question-request', occurredAt: 1, delivery: 'live',
      event: { type: 'interaction_requested', provider: 'codex', turnId: 'turn-1', request: questionRequest },
    });
    stream.push({ type: 'history_boundary' });
    const manager = await AgentManager.attach({
      agentId: 'agent-1', provider: { providerId: 'codex', displayName: 'Codex' },
      session: sessionFor(stream), epoch: 'epoch-1',
    });
    await manager.ready;
    const events: AgentManagerEvent[] = [];
    manager.subscribe((event) => events.push(event));

    stream.push({
      type: 'observation', sourceKey: 'question-invalidated', occurredAt: 2, delivery: 'live',
      event: {
        type: 'interaction_invalidated', provider: 'codex', turnId: 'turn-1',
        requestId: questionRequest.requestId, reason: 'connection_replaced',
      },
    });
    await nextEventLoopTurn();

    expect(manager.snapshot().payload.pendingInteractions).toEqual([]);
    expect(manager.snapshot().payload.status).toBe('idle');
    expect(manager.fetchTimeline({ requestId: 'reload', agentId: 'agent-1', direction: 'tail', limit: 10 }).payload.entries).toEqual([]);
    expect(events.map(({ type }) => type)).toEqual(['agent_state', 'agent_stream', 'interaction_invalidated']);
    expect(events.at(-1)).toEqual({
      type: 'interaction_invalidated', agentId: 'agent-1', requestId: 'question-1',
      reason: 'connection_replaced', turnId: 'turn-1',
    });
    await manager.close();
  });

  it('stores a completed interaction once across history and live overlap', async () => {
    const stream = new ManualProviderStream();
    const requested: ProviderStreamItem = {
      type: 'observation', sourceKey: 'question-request', occurredAt: 1, delivery: 'history',
      event: { type: 'interaction_requested', provider: 'codex', turnId: 'turn-1', request: questionRequest },
    };
    const response: AgentInteractionResponse = { kind: 'question', answers: [{ questionId: 'channel', selectedValues: ['beta'] }] };
    const resolved: ProviderStreamItem = {
      type: 'observation', sourceKey: 'question-resolution', occurredAt: 2, delivery: 'history',
      event: { type: 'interaction_resolved', provider: 'codex', turnId: 'turn-1', requestId: 'question-1', response },
    };
    stream.push(requested);
    stream.push(resolved);
    stream.push({ ...requested, delivery: 'live' });
    stream.push({ ...resolved, delivery: 'live' });
    stream.push({ type: 'history_boundary' });
    const manager = await AgentManager.attach({ agentId: 'agent-1', provider: { providerId: 'codex', displayName: 'Codex' }, session: sessionFor(stream), epoch: 'epoch-1' });
    await manager.ready;
    await nextEventLoopTurn();
    stream.push({ ...resolved, delivery: 'live', sourceKey: 'duplicate-resolution' });
    await nextEventLoopTurn();
    expect(manager.snapshot().payload.pendingInteractions).toEqual([]);
    const entries = manager.fetchTimeline({ requestId: 'reload', agentId: 'agent-1', direction: 'tail', limit: 10 }).payload.entries;
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ seqStart: 1, seqEnd: 1, turnId: 'turn-1', item: { type: 'interaction', request: questionRequest, response } });
    await manager.close();
  });

  it('does not fabricate history for an unmatched resolution or incompatible response kind', async () => {
    const stream = new ManualProviderStream();
    stream.push({ type: 'observation', sourceKey: 'request', occurredAt: 1, delivery: 'history', event: { type: 'interaction_requested', provider: 'codex', request: questionRequest } });
    stream.push({ type: 'observation', sourceKey: 'wrong-kind', occurredAt: 2, delivery: 'history', event: { type: 'interaction_resolved', provider: 'codex', requestId: questionRequest.requestId, response: { kind: 'plan_approval', action: 'reject' } } });
    stream.push({ type: 'observation', sourceKey: 'missing-request', occurredAt: 3, delivery: 'history', event: { type: 'interaction_resolved', provider: 'codex', requestId: 'missing', response: { kind: 'question', answers: [], dismissed: true } } });
    stream.push({ type: 'history_boundary' });
    const manager = await AgentManager.attach({ agentId: 'agent-1', provider: { providerId: 'codex', displayName: 'Codex' }, session: sessionFor(stream), epoch: 'epoch-1' });
    await manager.ready;
    expect(manager.fetchTimeline({ requestId: 'reload', agentId: 'agent-1', direction: 'tail', limit: 10 }).payload.entries).toEqual([]);
    await manager.close();
  });

  it('preserves revision feedback in completed plan history', async () => {
    const stream = new ManualProviderStream();
    const request = { kind: 'plan_approval' as const, requestId: 'plan-1', plan: '# Plan\n\n1. Read files.', allowedActions: ['reject' as const, 'approve_and_resume' as const] };
    const response: AgentInteractionResponse = { kind: 'plan_approval', action: 'reject', feedback: 'Read only the named file.' };
    stream.push({ type: 'observation', sourceKey: 'plan-request', occurredAt: 1, delivery: 'live', event: { type: 'interaction_requested', provider: 'codex', request } });
    stream.push({ type: 'history_boundary' });
    const session = sessionFor(stream);
    const manager = await AgentManager.attach({ agentId: 'agent-1', provider: { providerId: 'codex', displayName: 'Codex' }, session, epoch: 'epoch-1' });
    await manager.ready;
    await manager.respondToInteraction('plan-1', response);
    expect(manager.snapshot().payload.pendingInteractions).toEqual([request]);
    expect(session.interactionResponses).toEqual([{ requestId: 'plan-1', response }]);
    stream.push({ type: 'observation', sourceKey: 'plan-resolved', occurredAt: 2, delivery: 'live', event: { type: 'interaction_resolved', provider: 'codex', requestId: 'plan-1', response } });
    await nextEventLoopTurn();
    expect(manager.fetchTimeline({ requestId: 'reload', agentId: 'agent-1', direction: 'tail', limit: 10 }).payload.entries[0]?.item).toEqual({ type: 'interaction', request, response });
    await manager.close();
  });

  it('buffers a request during attach and reconciles a later resolution into Snapshot state', async () => {
    const providerStream = new ManualProviderStream();
    const manager = await AgentManager.attach({
      agentId: 'agent-1', provider: { providerId: 'codex', displayName: 'Codex' },
      session: sessionFor(providerStream), epoch: 'epoch-1',
    });
    const events: string[] = [];
    manager.subscribe((event) => events.push(event.type));

    providerStream.push({
      type: 'observation', sourceKey: 'request-1', occurredAt: 1, delivery: 'live',
      event: { type: 'interaction_requested', provider: 'codex', request: questionRequest },
    });
    providerStream.push({ type: 'history_boundary' });
    await manager.ready;

    expect(manager.snapshot().payload.pendingInteractions).toEqual([questionRequest]);
    expect(manager.snapshot().payload.status).toBe('waiting');
    expect(events).toEqual(['agent_state', 'agent_stream', 'interaction_requested']);

    providerStream.push({
      type: 'observation', sourceKey: 'resolution-1', occurredAt: 2, delivery: 'live',
      event: {
        type: 'interaction_resolved', provider: 'codex', requestId: 'question-1',
        response: { kind: 'question', answers: [{ questionId: 'channel', selectedValues: ['beta'] }] },
      },
    });
    await nextEventLoopTurn();

    expect(manager.snapshot().payload.pendingInteractions).toEqual([]);
    expect(manager.snapshot().payload.status).toBe('idle');
    expect(events.slice(-3)).toEqual(['agent_state', 'agent_stream', 'interaction_resolved']);
    await manager.close();
  });

  it('applies a resolution buffered during attach after its history request', async () => {
    const providerStream = new ManualProviderStream();
    const manager = await AgentManager.attach({
      agentId: 'agent-1', provider: { providerId: 'codex', displayName: 'Codex' },
      session: sessionFor(providerStream), epoch: 'epoch-1',
    });
    providerStream.push({
      type: 'observation', sourceKey: 'request-1', occurredAt: 1, delivery: 'live',
      event: { type: 'interaction_requested', provider: 'codex', request: questionRequest },
    });
    providerStream.push({
      type: 'observation', sourceKey: 'resolution-1', occurredAt: 2, delivery: 'live',
      event: {
        type: 'interaction_resolved', provider: 'codex', requestId: 'question-1',
        response: { kind: 'question', answers: [{ questionId: 'channel', selectedValues: ['beta'] }] },
      },
    });
    providerStream.push({ type: 'history_boundary' });
    await manager.ready;

    expect(manager.snapshot().payload.pendingInteractions).toEqual([]);
    await manager.close();
  });

  it('rejects mismatched and stale interaction responses before invoking the Provider', async () => {
    const providerStream = new ManualProviderStream();
    const session = sessionFor(providerStream);
    const manager = await AgentManager.attach({
      agentId: 'agent-1', provider: { providerId: 'codex', displayName: 'Codex' }, session, epoch: 'epoch-1',
    });
    providerStream.push({
      type: 'observation', sourceKey: 'request-1', occurredAt: 1, delivery: 'live',
      event: { type: 'interaction_requested', provider: 'codex', request: questionRequest },
    });
    providerStream.push({ type: 'history_boundary' });
    await manager.ready;

    await expect(manager.respondToInteraction('question-1', {
      kind: 'plan_approval', action: 'approve',
    })).rejects.toMatchObject<Partial<InteractionResponseError>>({ code: 'invalid_interaction_response' });
    expect(session.interactionResponses).toEqual([]);

    await manager.respondToInteraction('question-1', {
      kind: 'question', answers: [{ questionId: 'channel', selectedValues: ['beta'] }],
    });
    providerStream.push({
      type: 'observation', sourceKey: 'resolution-1', occurredAt: 2, delivery: 'live',
      event: {
        type: 'interaction_resolved', provider: 'codex', requestId: 'question-1',
        response: { kind: 'question', answers: [{ questionId: 'channel', selectedValues: ['beta'] }] },
      },
    });
    await nextEventLoopTurn();
    await expect(manager.respondToInteraction('question-1', {
      kind: 'question', answers: [{ questionId: 'channel', selectedValues: ['beta'] }],
    })).rejects.toMatchObject<Partial<InteractionResponseError>>({ code: 'stale_interaction' });
    expect(session.interactionResponses).toHaveLength(1);
    await manager.close();
  });

  it('claims a pending interaction before awaiting the Provider and retains the claim until resolution', async () => {
    const providerStream = new ManualProviderStream();
    providerStream.push({
      type: 'observation', sourceKey: 'request-1', occurredAt: 1, delivery: 'live',
      event: { type: 'interaction_requested', provider: 'codex', request: questionRequest },
    });
    providerStream.push({ type: 'history_boundary' });
    const submitted = deferred();
    let providerCalls = 0;
    const manager = await AgentManager.attach({
      agentId: 'agent-1', provider: { providerId: 'codex', displayName: 'Codex' }, epoch: 'epoch-1',
      session: sessionFor(providerStream, {
        async respondToInteraction() {
          providerCalls += 1;
          await submitted.promise;
        },
      }),
    });
    await manager.ready;
    const response = {
      kind: 'question' as const,
      answers: [{ questionId: 'channel', selectedValues: ['beta'] }],
    };

    const first = manager.respondToInteraction('question-1', response);
    await expect(manager.respondToInteraction('question-1', response))
      .rejects.toMatchObject<Partial<InteractionResponseError>>({ code: 'stale_interaction' });
    expect(providerCalls).toBe(1);

    submitted.resolve();
    await first;
    expect(manager.snapshot().payload.pendingInteractions).toEqual([questionRequest]);
    await expect(manager.respondToInteraction('question-1', response))
      .rejects.toMatchObject<Partial<InteractionResponseError>>({ code: 'stale_interaction' });

    providerStream.push({
      type: 'observation', sourceKey: 'resolution-1', occurredAt: 2, delivery: 'live',
      event: { type: 'interaction_resolved', provider: 'codex', requestId: 'question-1', response },
    });
    await nextEventLoopTurn();
    expect(manager.snapshot().payload.pendingInteractions).toEqual([]);
    await manager.close();
  });

  it('releases an interaction claim only when the Provider confirms rejection', async () => {
    const providerStream = new ManualProviderStream();
    providerStream.push({
      type: 'observation', sourceKey: 'request-1', occurredAt: 1, delivery: 'live',
      event: { type: 'interaction_requested', provider: 'codex', request: questionRequest },
    });
    providerStream.push({ type: 'history_boundary' });
    let providerCalls = 0;
    const manager = await AgentManager.attach({
      agentId: 'agent-1', provider: { providerId: 'codex', displayName: 'Codex' }, epoch: 'epoch-1',
      session: sessionFor(providerStream, {
        async respondToInteraction() {
          providerCalls += 1;
          if (providerCalls === 1) throw new AgentOperationRejectedError('submission_rejected', 'Provider submission failed.');
        },
      }),
    });
    await manager.ready;
    const response = {
      kind: 'question' as const,
      answers: [{ questionId: 'channel', selectedValues: ['beta'] }],
    };

    await expect(manager.respondToInteraction('question-1', response))
      .rejects.toThrow('Provider submission failed.');
    expect(manager.snapshot().payload.pendingInteractions).toEqual([questionRequest]);
    await expect(manager.respondToInteraction('question-1', response)).resolves.toBeUndefined();
    expect(providerCalls).toBe(2);
    await manager.close();
  });
  it('retains the interaction claim when native submission has an unknown outcome', async () => {
    const stream = new ManualProviderStream();
    stream.push({ type: 'observation', sourceKey: 'request', occurredAt: 1, delivery: 'live',
      event: { type: 'interaction_requested', provider: 'codex', request: questionRequest } });
    stream.push({ type: 'history_boundary' });
    let calls = 0;
    const manager = await AgentManager.attach({ agentId: 'agent-1', provider: { providerId: 'codex', displayName: 'Codex' }, epoch: 'e',
      session: sessionFor(stream, { async respondToInteraction() { calls++; throw new Error('Native response lost.'); } }) });
    try {
      await manager.ready;
      const response = { kind: 'question' as const, answers: [{ questionId: 'channel', selectedValues: ['beta'] }] };
      await expect(manager.respondToInteraction(questionRequest.requestId, response)).rejects.toThrow('Native response lost.');
      await expect(manager.respondToInteraction(questionRequest.requestId, response)).rejects.toMatchObject({ code: 'stale_interaction' });
      expect(calls).toBe(1);
      expect(manager.snapshot().payload.pendingInteractions).toEqual([questionRequest]);
    } finally { await manager.close(); }
  });

});

describe('AgentManager observation lifecycle', () => {
  it('redacts provider answers before resolution broadcasts and history storage', async () => {
    const stream = new ManualProviderStream();
    const request = { kind: 'form' as const, requestId: 'secret-form', title: 'Login', message: '', fields: [{ type: 'text' as const, fieldId: 'token', label: 'Token', required: true, sensitive: true }] };
    const response = { kind: 'form' as const, action: 'submit' as const, values: { token: 'provider-private-value' } };
    stream.push({ type: 'observation', sourceKey: 'request', occurredAt: 1, delivery: 'live', event: { type: 'interaction_requested', provider: 'codex', request } });
    stream.push({ type: 'history_boundary' });
    const session = sessionFor(stream);
    const manager = await AgentManager.attach({ agentId: 'agent-1', provider: { providerId: 'codex', displayName: 'Codex' }, session, epoch: 'epoch-1' });
    await manager.ready;
    const events: AgentManagerEvent[] = [];
    manager.subscribe((event) => events.push(event));
    await expect(manager.respondToInteraction(request.requestId, { ...response, redactedFields: ['token'] })).rejects.toMatchObject({ code: 'invalid_interaction_response' });
    await manager.respondToInteraction(request.requestId, response);
    expect(session.interactionResponses).toEqual([{ requestId: request.requestId, response }]);
    stream.push({ type: 'observation', sourceKey: 'resolved', occurredAt: 2, delivery: 'live', event: { type: 'interaction_resolved', provider: 'codex', requestId: request.requestId, response } });
    stream.push({ type: 'observation', sourceKey: 'provider-receipt', occurredAt: 3, delivery: 'live', event: { type: 'timeline', provider: 'codex', item: { type: 'interaction', request, response } } });
    await nextEventLoopTurn();
    const history = manager.fetchTimeline({ requestId: 'history', agentId: 'agent-1', direction: 'tail', limit: 10 });
    expect(history.payload.entries).toHaveLength(2);
    expect(JSON.stringify(events)).not.toContain('provider-private-value');
    expect(JSON.stringify(history)).not.toContain('provider-private-value');
    expect(history.payload.entries[0]?.item).toMatchObject({ response: { values: {}, redactedFields: ['token'] } });
    expect(response.values.token).toBe('provider-private-value');
    await manager.close();
  });

  it('reports observation unavailability without inventing a native turn failure', async () => {
    const providerStream = new ManualProviderStream();
    const manager = await AgentManager.attach({
      agentId: 'agent-1', provider: { providerId: 'codex', displayName: 'Codex' },
      session: sessionFor(providerStream), epoch: 'epoch-1',
      clock: () => new Date('2026-09-02T00:00:00.000Z'),
    });
    providerStream.push({ type: 'history_boundary' });
    await manager.ready;
    const events: AgentManagerEvent[] = [];
    manager.subscribe((event) => events.push(event));

    providerStream.fail(new Error('native stream disconnected'));
    await expect(manager.settled).resolves.toBeUndefined();

    expect(manager.snapshot()).toMatchObject({
      payload: { status: 'idle', runtimeInfo: { connection: { state: 'unavailable', reason: 'Provider observation stream failed.' } } },
    });
    expect(events).toMatchObject([
      { type: 'agent_state', snapshot: { payload: { status: 'idle', runtimeInfo: { connection: { state: 'unavailable' } } } } },
      {
        type: 'agent_stream',
        event: {
          type: 'runtime_updated', runtimeInfo: { connection: { state: 'unavailable', reason: 'Provider observation stream failed.' } },
        },
      },
    ]);
    await manager.close();
  });

  it('treats post-boundary stream completion while the manager is open as an observation failure', async () => {
    const providerStream = new ManualProviderStream();
    const manager = await AgentManager.attach({
      agentId: 'agent-1', provider: { providerId: 'codex', displayName: 'Codex' },
      session: sessionFor(providerStream), epoch: 'epoch-1',
      clock: () => new Date('2026-09-02T00:00:00.000Z'),
    });
    providerStream.push({ type: 'history_boundary' });
    await manager.ready;
    const events: AgentManagerEvent[] = [];
    manager.subscribe((event) => events.push(event));

    providerStream.finish();
    await manager.settled;

    expect(manager.snapshot()).toMatchObject({
      payload: {
        status: 'idle',
        runtimeInfo: { status: 'idle', connection: { state: 'unavailable', reason: 'Provider observation stream failed.' } },
      },
    });
    expect(events).toContainEqual(expect.objectContaining({
      type: 'agent_stream',
      event: expect.objectContaining({
        type: 'runtime_updated',
        runtimeInfo: expect.objectContaining({ connection: { state: 'unavailable', reason: 'Provider observation stream failed.' } }),
      }),
    }));
    await manager.close();
  });

  it('does not report an explicit manager close as an observation failure', async () => {
    const providerStream = new ManualProviderStream();
    const manager = await AgentManager.attach({
      agentId: 'agent-1', provider: { providerId: 'codex', displayName: 'Codex' },
      session: sessionFor(providerStream), epoch: 'epoch-1',
    });
    providerStream.push({ type: 'history_boundary' });
    await manager.ready;
    const events: AgentManagerEvent[] = [];
    manager.subscribe((event) => events.push(event));

    await manager.close();

    expect(manager.snapshot().payload).toMatchObject({ status: 'idle', runtimeInfo: { status: 'idle' } });
    expect(events.some((event) => (
      event.type === 'agent_stream'
      && event.event.type === 'turn_failed'
      && event.event.code === 'provider_observation_failed'
    ))).toBe(false);
  });
});

const questionRequest = {
  kind: 'question' as const,
  requestId: 'question-1',
  questions: [{
    questionId: 'channel', header: 'Channel', prompt: 'Choose a channel.', required: true,
    selection: 'single' as const,
    options: [{ value: 'beta', label: 'Beta' }, { value: 'stable', label: 'Stable' }],
    allowCustomText: false, allowDismiss: false,
  }],
};

async function nextEventLoopTurn(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

function deferred<T = void>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => { resolve = next; });
  return { promise, resolve };
}

function timelineObservation(sourceKey: string, text: string, occurredAt: number): ProviderStreamItem {
  return {
    type: 'observation', sourceKey, occurredAt, delivery: 'live',
    event: {
      type: 'timeline', provider: 'codex', turnId: 'turn-1',
      item: { type: 'assistant_message', messageId: 'message-1', text },
    },
  };
}

describe('AgentManager close', () => {
  it('finishes when the provider closed but its stream never ends, within the settle bound', async () => {
    vi.useFakeTimers();
    try {
      const stream = new ManualProviderStream();
      stream.push({ type: 'history_boundary' });
      const manager = await AgentManager.attach({
        agentId: 'stuck-stream', provider: { providerId: 'codex', displayName: 'Codex' }, epoch: 'e',
        session: sessionFor(stream, { async dispose() {} }),
        resourceStore: new InMemoryResourceStore(),
      });
      await manager.ready;
      const closing = manager.close();
      await vi.advanceTimersByTimeAsync(AGENT_CLOSE_SETTLE_MS);
      await expect(closing).resolves.toBeUndefined();
    } finally { vi.useRealTimers(); }
  });
});

function sessionFor(
  stream: ManualProviderStream,
  overrides: Partial<AgentSession> = {},
): AgentSession & { interactionResponses: unknown[] } {
  const interactionResponses: unknown[] = [];
  const runtime: AgentRuntimeInfo = {
    providerId: 'codex', sessionId: 'session-1', status: 'idle', cwd: '/workspace', model: 'gpt-5.6-codex',
    persistence: { providerId: 'codex', sessionId: 'session-1', opaque: 'resume-1' },
  };
  return {
    capabilities,
    interactionResponses,
    observe: () => stream,
    async sendMessage() {},
    async respondToInteraction(requestId: string, response: AgentInteractionResponse) {
      interactionResponses.push({ requestId, response });
    },
    async runtimeInfo() { return runtime; },
    async dispose() { stream.finish(); },
    ...overrides,
  };
}

class ManualProviderStream implements AsyncIterable<ProviderStreamItem> {
  private readonly values: ProviderStreamItem[] = [];
  private readonly waiters: Array<{
    resolve: (result: IteratorResult<ProviderStreamItem>) => void;
    reject: (error: unknown) => void;
  }> = [];
  private failure: unknown;
  private finished = false;

  push(value: ProviderStreamItem): void {
    const waiter = this.waiters.shift();
    if (waiter) waiter.resolve({ done: false, value });
    else this.values.push(value);
  }

  fail(error: unknown): void {
    const waiter = this.waiters.shift();
    if (waiter) waiter.reject(error);
    else this.failure = error;
  }

  finish(): void {
    this.finished = true;
    for (const waiter of this.waiters.splice(0)) waiter.resolve({ done: true, value: undefined });
  }

  [Symbol.asyncIterator](): AsyncIterator<ProviderStreamItem> {
    return {
      next: () => {
        const value = this.values.shift();
        if (value) return Promise.resolve({ done: false as const, value });
        if (this.failure !== undefined) {
          const error = this.failure;
          this.failure = undefined;
          return Promise.reject(error);
        }
        if (this.finished) return Promise.resolve({ done: true as const, value: undefined });
        return new Promise((resolve, reject) => this.waiters.push({ resolve, reject }));
      },
    };
  }
}

describe('AgentManager sensitive request defaults', () => {
  it('removes private defaults from pending snapshots, live events and hydrated history without consuming the native request', async () => {
    const stream = new ManualProviderStream();
    const request = { kind: 'form' as const, requestId: 'pending-form', title: 'Login', message: '', fields: [
      { type: 'text' as const, fieldId: 'token', label: 'Token', required: true, sensitive: true, defaultValue: 'PRIVATE_NATIVE_DEFAULT' },
      { type: 'text' as const, fieldId: 'region', label: 'Region', required: false, defaultValue: 'west' },
    ] };
    const response = { kind: 'form' as const, action: 'submit' as const, values: { token: 'PRIVATE_NATIVE_ANSWER', region: 'west' } };
    stream.push({ type: 'observation', sourceKey: 'old-receipt', occurredAt: 1, delivery: 'history', event: { type: 'timeline', provider: 'codex', item: { type: 'interaction', request: { ...request, requestId: 'old-form' }, response } } });
    stream.push({ type: 'observation', sourceKey: 'pending', occurredAt: 2, delivery: 'live', event: { type: 'interaction_requested', provider: 'codex', request } });
    stream.push({ type: 'history_boundary' });
    const session = sessionFor(stream);
    const manager = await AgentManager.attach({ agentId: 'agent-1', provider: { providerId: 'codex', displayName: 'Codex' }, session, epoch: 'epoch-1' });
    await manager.ready;
    const events: AgentManagerEvent[] = [];
    manager.subscribe((event) => events.push(event));
    stream.push({ type: 'observation', sourceKey: 'live', occurredAt: 3, delivery: 'live', event: { type: 'interaction_requested', provider: 'codex', request: { ...request, requestId: 'live-form' } } });
    await nextEventLoopTurn();
    const snapshot = manager.snapshot();
    const history = manager.fetchTimeline({ requestId: 'history', agentId: 'agent-1', direction: 'tail', limit: 10 });
    expect(snapshot.payload.pendingInteractions).toHaveLength(2);
    const publicValues = JSON.stringify([snapshot, history, events]);
    expect(publicValues).not.toContain('PRIVATE_NATIVE_DEFAULT');
    expect(publicValues).not.toContain('PRIVATE_NATIVE_ANSWER');
    expect(publicValues).toContain('west');
    await manager.respondToInteraction(request.requestId, response);
    expect(session.interactionResponses).toEqual([{ requestId: request.requestId, response }]);
    expect(request.fields[0]!.defaultValue).toBe('PRIVATE_NATIVE_DEFAULT');
    stream.push({ type: 'observation', sourceKey: 'resolved', occurredAt: 4, delivery: 'live', event: { type: 'interaction_resolved', provider: 'codex', requestId: request.requestId, response } });
    await nextEventLoopTurn();
    expect(JSON.stringify(manager.fetchTimeline({ requestId: 'after', agentId: 'agent-1', direction: 'tail', limit: 10 }))).not.toContain('PRIVATE_NATIVE_DEFAULT');
    await manager.close();
  });
});

it('anchors an activity transition to canonical content already committed by the provider', async () => {
  const stream = new ManualProviderStream(); stream.push({ type: 'history_boundary' });
  const manager = await AgentManager.attach({ agentId: 'activity-cut', provider: { providerId: 'codex', displayName: 'Codex' }, session: sessionFor(stream), epoch: 'content-epoch' });
  const output: any[] = [];
  const wire = createSessionWire(manager, json => output.push(JSON.parse(json)));
  try {
    await manager.ready;
    await wire.receive(JSON.stringify({ protocolVersion: '1.8.0', type: 'negotiate', observation: 'activity' }));
    expect(output.at(-1).payload.cursor).toEqual({ epoch: 'content-epoch', seq: 0 });
    stream.push({ type: 'observation', sourceKey: 'answer', occurredAt: Date.now(), delivery: 'live', event: {
      type: 'timeline', provider: 'codex', item: { type: 'assistant_message', text: 'Please review the answer.' },
    } });
    stream.push({ type: 'observation', sourceKey: 'question', occurredAt: Date.now(), delivery: 'live', event: {
      type: 'interaction_requested', provider: 'codex', request: { kind: 'plan_approval', requestId: 'review', plan: 'Review this plan', allowedActions: ['approve', 'reject'] },
    } });
    await expect.poll(() => output.at(-1)?.payload.status, { timeout: 1500 }).toBe('waiting');
    expect(output.at(-1).payload.cursor).toEqual({ epoch: 'content-epoch', seq: 1 });
    expect(manager.fetchTimeline({ requestId: 'proof', agentId: manager.agentId, direction: 'tail', limit: 10 }).payload.endCursor).toEqual({ epoch: 'content-epoch', seq: 1 });
    const count = output.length;
    stream.push({ type: 'observation', sourceKey: 'later-answer', occurredAt: Date.now(), delivery: 'live', event: {
      type: 'timeline', provider: 'codex', item: { type: 'assistant_message', text: 'Later content' },
    } });
    await expect.poll(() => manager.timelineCursor().seq, { timeout: 1500 }).toBe(2);
    expect(output).toHaveLength(count);
  } finally { wire.close(); await manager.close(); }
});

it('ignores late history from a replaced epoch without blocking the new history reader', async () => {
  const stream = new ManualProviderStream();
  const row = (text: string) => ({ type: 'observation' as const, sourceKey: text, occurredAt: 1, delivery: 'history' as const,
    event: { type: 'timeline' as const, provider: 'codex', item: { type: 'assistant_message' as const, text, messageId: text } } });
  stream.push(row('initial'));
  stream.push({ type: 'history_boundary', olderCursor: 'old-cursor' });
  const resolvers = new Map<string, (value: { observations: ReturnType<typeof row>[]; nextCursor?: string }) => void>();
  const manager = await AgentManager.attach({ agentId: 'paging', provider: { providerId: 'codex', displayName: 'Codex' }, epoch: 'old',
    session: sessionFor(stream, { readTimelineHistory: cursor => new Promise(resolve => resolvers.set(cursor, resolve)) }) });
  try {
    await manager.ready;
    const request = { agentId: 'paging', requestId: 'history', direction: 'before' as const, cursor: { epoch: 'old', seq: 1 }, limit: 100 };
    const old = manager.loadTimeline(request);
    stream.push({ type: 'timeline_replacement', observations: [row('restored')], olderCursor: 'new-cursor' });
    await expect.poll(() => manager.timelineCursor().epoch).not.toBe('old');
    const cursor = manager.timelineCursor();
    const current = manager.loadTimeline({ ...request, cursor: { epoch: cursor.epoch, seq: 1 } });
    expect(resolvers.has('new-cursor')).toBe(true);
    resolvers.get('old-cursor')!({ observations: [row('obsolete')], nextCursor: 'wrong-cursor' });
    expect((await old).payload.staleCursor).toBe(true);
    resolvers.get('new-cursor')!({ observations: [row('older restored')] });
    expect((await current).payload.entries.map(entry => entry.item)).toEqual([{ type: 'assistant_message', messageId: 'older restored', text: 'older restored' }]);
    expect(manager.timelineCursor()).toEqual(cursor);
    expect(manager.fetchTimeline({ ...request, direction: 'tail', cursor: undefined }).payload.entries.map(entry => entry.item))
      .toEqual([{ type: 'assistant_message', messageId: 'older restored', text: 'older restored' }, { type: 'assistant_message', messageId: 'restored', text: 'restored' }]);
  } finally { await manager.close(); }
});


describe('shared session lifecycle', () => {
  it('rejects native mutations during restore and reopens them on authoritative recovery', async () => {
    const stream = new ManualProviderStream();
    stream.push({ type: 'history_boundary' });
    let sends = 0;
    const manager = await AgentManager.attach({ agentId: 'recovering', provider: { providerId: 'codex', displayName: 'Codex' }, epoch: 'e', session: sessionFor(stream, {
      runtimeInfo: async () => ({ providerId: 'codex', sessionId: 's', status: 'running', connection: { state: 'restoring' } }),
      async sendMessage() { sends++; },
    }) });
    try {
      await manager.ready;
      await expect(manager.sendMessage('not yet')).rejects.toMatchObject({ code: 'native_runtime_restoring' });
      expect(sends).toBe(0);
      stream.push({ type: 'observation', sourceKey: 'restored', occurredAt: 2, delivery: 'live', event: { type: 'runtime_updated', provider: 'codex', runtimeInfo: { providerId: 'codex', sessionId: 's', status: 'running', connection: { state: 'connected' } } } });
      await expect.poll(() => manager.snapshot().payload.runtimeInfo.connection?.state).toBe('connected');
      await manager.sendMessage('join current work');
      expect(sends).toBe(1);
    } finally { await manager.close(); }
  });

  it('preserves active work when observation fails and rejects new mutations', async () => {
    const stream = new ManualProviderStream();
    stream.push({ type: 'history_boundary' });
    const manager = await AgentManager.attach({ agentId: 'lost', provider: { providerId: 'codex', displayName: 'Codex' }, epoch: 'e', session: sessionFor(stream) });
    try {
      await manager.ready;
      stream.push({ type: 'observation', sourceKey: 'turn', occurredAt: 2, delivery: 'live', event: { type: 'runtime_updated', provider: 'codex', runtimeInfo: { providerId: 'codex', sessionId: 'session-1', status: 'running' }, activeTurnId: 'still-running' } });
      await expect.poll(() => manager.snapshot().payload.activeTurn?.turnId).toBe('still-running');
      stream.fail(new Error('transport lost'));
      await manager.settled;
      expect(manager.snapshot().payload).toMatchObject({ status: 'running', activeTurn: { turnId: 'still-running' }, runtimeInfo: { connection: { state: 'unavailable' } } });
      await expect(manager.sendMessage('unsafe')).rejects.toMatchObject({ code: 'native_runtime_unavailable' });
    } finally { await manager.close(); }
  });
});

describe('background work after a turn', () => {
  it('keeps an idle runtime whose CLI still runs background work, and releases it once the last task ends (conversation-column V28)', async () => {
    const stream = new ManualProviderStream();
    stream.push({ type: 'history_boundary' });
    const manager = await AgentManager.attach({ agentId: 'background', provider: { providerId: 'codex', displayName: 'Codex' }, epoch: 'e', session: sessionFor(stream) });
    const task = (status: 'running' | 'completed') => ({ id: 'watch', kind: 'monitor' as const, title: 'tail -f deploy.log', startedAt: '2026-12-14T10:00:00.000Z', status,
      ...(status === 'running' ? {} : { endedAt: '2026-12-14T10:05:00.000Z' }) });
    const report = (key: string, status: 'running' | 'completed') => stream.push({ type: 'observation', sourceKey: key, occurredAt: 2, delivery: 'live',
      event: { type: 'runtime_updated', provider: 'codex', runtimeInfo: { providerId: 'codex', sessionId: 'session-1', status: 'idle', backgroundTasks: [task(status)] } } });
    try {
      await manager.ready;
      report('started', 'running');
      await expect.poll(() => manager.snapshot().payload.runtimeInfo.backgroundTasks?.[0]?.status).toBe('running');
      expect(manager.canReleaseIdle()).toBe(false);
      expect(manager.handoffAdmissionState().backgroundTasks).toEqual([task('running')]);
      report('ended', 'completed');
      await expect.poll(() => manager.canReleaseIdle()).toBe(true);
    } finally { await manager.close(); }
  });
});

describe('native state authority', () => {
  it('does not use historical activity or interactions as current state', async () => {
    const stream = new ManualProviderStream();
    stream.push({ type: 'observation', sourceKey: 'old-runtime', occurredAt: 1, delivery: 'history', event: { type: 'runtime_updated', provider: 'codex', runtimeInfo: { providerId: 'codex', sessionId: 'session-1', status: 'failed' } } });
    stream.push({ type: 'observation', sourceKey: 'old-question', occurredAt: 2, delivery: 'history', event: { type: 'interaction_requested', provider: 'codex', request: questionRequest } });
    stream.push({ type: 'history_boundary' });
    const manager = await AgentManager.attach({ agentId: 'a', provider: { providerId: 'codex', displayName: 'Codex' }, session: sessionFor(stream), epoch: 'e' });
    try { await manager.ready; expect(manager.snapshot().payload).toMatchObject({ status: 'idle', pendingInteractions: [] }); }
    finally { await manager.close(); }
  });
  it('does not let an older runtime query overwrite a newer observed state', async () => {
    const stream = new ManualProviderStream(); stream.push({ type: 'history_boundary' });
    let reads = 0;
    let complete!: (value: AgentRuntimeInfo) => void;
    const old = { providerId: 'codex', sessionId: 'session-1', status: 'idle' as const };
    const session = sessionFor(stream, { capabilities: { ...capabilities, planning: true }, setPlanning: async () => {},
      runtimeInfo: async () => ++reads === 1 ? old : new Promise<AgentRuntimeInfo>(resolve => { complete = resolve; }) });
    const manager = await AgentManager.attach({ agentId: 'a', provider: { providerId: 'codex', displayName: 'Codex' }, session, epoch: 'e' });
    try {
      await manager.ready;
      const change = manager.setPlanning(true);
      await expect.poll(() => reads).toBe(2);
      stream.push({ type: 'observation', sourceKey: 'new-runtime', occurredAt: 3, delivery: 'live', event: { type: 'runtime_updated', provider: 'codex', runtimeInfo: { ...old, status: 'running' }, activeTurnId: 'new-turn' } });
      await expect.poll(() => manager.snapshot().payload.status).toBe('running');
      complete(old); await change;
      expect(manager.snapshot().payload).toMatchObject({ status: 'running', activeTurn: { turnId: 'new-turn' } });
    } finally { await manager.close(); }
  });
  it('ignores older revisions of the same native state source', async () => {
    const stream = new ManualProviderStream(); stream.push({ type: 'history_boundary' });
    const manager = await AgentManager.attach({ agentId: 'a', provider: { providerId: 'codex', displayName: 'Codex' }, session: sessionFor(stream), epoch: 'e' });
    try {
      await manager.ready;
      for (const [revision, status] of [[2, 'running'], [1, 'idle']] as const) stream.push({ type: 'observation', sourceKey: 'native-state', nativeRevision: revision, occurredAt: revision, delivery: 'live', event: { type: 'runtime_updated', provider: 'codex', runtimeInfo: { providerId: 'codex', sessionId: 'session-1', status } } });
      await nextEventLoopTurn(); expect(manager.snapshot().payload.status).toBe('running');
    } finally { await manager.close(); }
  });
});


it('retains historical usage without replaying historical execution state', async () => {
  const stream = new ManualProviderStream();
  stream.push({ type: 'observation', sourceKey: 'old-turn', occurredAt: 1, delivery: 'history', event: { type: 'turn_completed', provider: 'codex', turnId: 'old', usage: { inputTokens: 10 } } });
  stream.push({ type: 'observation', sourceKey: 'old-usage', occurredAt: 2, delivery: 'history', event: { type: 'usage_updated', provider: 'codex', usage: { inputTokens: 20 } } });
  stream.push({ type: 'history_boundary' });
  const manager = await AgentManager.attach({ agentId: 'a', provider: { providerId: 'codex', displayName: 'Codex' }, epoch: 'e', session: sessionFor(stream, {
    runtimeInfo: async () => ({ providerId: 'codex', sessionId: 'session-1', status: 'running' }),
  }) });
  try {
    await manager.ready;
    expect(manager.snapshot().payload).toMatchObject({ status: 'running', activeTurn: null, lastUsage: { inputTokens: 20 } });
  } finally { await manager.close(); }
});

it.each([undefined, 1])('applies live completion after its historical usage without restoring that usage: revision %s', async nativeRevision => {
  const stream = new ManualProviderStream();
  const manager = await AgentManager.attach({ agentId: 'a', provider: { providerId: 'codex', displayName: 'Codex' },
    epoch: 'e', session: sessionFor(stream) });
  const events: AgentManagerEvent[] = [];
  manager.subscribe(event => events.push(event));
  const completion = (delivery: 'history' | 'live'): ProviderStreamItem => ({
    type: 'observation', sourceKey: 'completed-a',
    ...(nativeRevision === undefined ? {} : { nativeRevision }), occurredAt: 2, delivery,
    event: { type: 'turn_completed', provider: 'codex', turnId: 'a', usage: { tokenScope: 'session', totalTokens: 10 } },
  });
  try {
    stream.push(completion('history'));
    stream.push({ type: 'observation', sourceKey: 'newer-usage', occurredAt: 3, delivery: 'history',
      event: { type: 'usage_updated', provider: 'codex', usage: { tokenScope: 'session', totalTokens: 30 } } });
    stream.push({ type: 'observation', sourceKey: 'started-a', occurredAt: 1, delivery: 'live',
      event: { type: 'turn_started', provider: 'codex', turnId: 'a' } });
    stream.push(completion('live'));
    stream.push({ type: 'history_boundary' });
    await manager.ready;
    expect(manager.snapshot().payload).toMatchObject({ activeTurn: null, lastUsage: { totalTokens: 30 } });
    const completed = events.filter(event => event.type === 'agent_stream' && event.event.type === 'turn_completed');
    expect(completed).toHaveLength(1);
    expect(completed[0]).toMatchObject({ event: { type: 'turn_completed', turnId: 'a' } });
    expect(completed[0]).not.toHaveProperty('event.usage');
  } finally { await manager.close(); }
});

it.each(['identity', 'revision'] as const)('does not restore stale usage across the history/live boundary: %s', async mode => {
  const stream = new ManualProviderStream();
  const observation = (value: number, delivery: 'history' | 'live' = 'history'): ProviderStreamItem => ({
    type: 'observation', sourceKey: mode === 'identity' ? `usage:${value}` : 'native-usage',
    ...(mode === 'revision' ? { nativeRevision: value } : {}), occurredAt: value, delivery,
    event: { type: 'usage_updated', provider: 'codex', usage: { tokenScope: 'session', totalTokens: value } },
  });
  stream.push(observation(10));
  stream.push(observation(30));
  stream.push(observation(mode === 'identity' ? 10 : 20));
  stream.push({ type: 'history_boundary' });
  const manager = await AgentManager.attach({ agentId: 'a', provider: { providerId: 'codex', displayName: 'Codex' },
    epoch: 'e', session: sessionFor(stream) });
  try {
    await manager.ready;
    expect(manager.snapshot().payload.lastUsage?.totalTokens).toBe(30);
    stream.push(observation(mode === 'identity' ? 10 : 20, 'live'));
    await nextEventLoopTurn();
    expect(manager.snapshot().payload.lastUsage?.totalTokens).toBe(30);
    stream.push(observation(40, 'live'));
    await expect.poll(() => manager.snapshot().payload.lastUsage?.totalTokens).toBe(40);
  } finally { await manager.close(); }
});


describe('setting intent settlement', () => {
  async function setup(set: AgentSession['setSessionSetting'], status: AgentRuntimeInfo['status'] = 'idle') {
    const stream = new ManualProviderStream(); stream.push({ type: 'history_boundary' });
    let value: string | null = 'first'; let readFails = false; let readHangs = false;
    const info = () => ({ providerId: 'codex', sessionId: 'session-1', status, settings: [{ id: 'model', category: 'model' as const, label: 'Model', value, options: ['first', 'second', 'third'].map(value => ({ value, label: value })), mutable: true, scope: 'session' as const }] });
    const manager = await AgentManager.attach({ agentId: 'settings', provider: { providerId: 'codex', displayName: 'Codex' }, epoch: 'epoch', session: sessionFor(stream, {
      capabilities: { ...capabilities, sessionSettings: true }, setSessionSetting: set,
      async runtimeInfo() { if (readHangs) return new Promise<AgentRuntimeInfo>(() => {}); if (readFails) throw new Error('offline'); return info(); },
    }) });
    await manager.ready;
    let revision = 0;
    return { manager, failRead() { readFails = true; }, hangRead() { readHangs = true; }, update(next: string | null, phase = status) { value = next; status = phase; stream.push({ type: 'observation', sourceKey: `runtime-${++revision}`, occurredAt: Date.now(), delivery: 'live', event: { type: 'runtime_updated', provider: 'codex', runtimeInfo: info() } }); } };
  }

  it('ends an unconfirmed native queue at its deadline, without resubmitting, and accepts late native truth', async () => {
    vi.useFakeTimers(); let attempts = 0;
    const { manager, update, failRead } = await setup(async () => { attempts++; return { status: 'pending' }; });
    try {
      await manager.setSessionSetting('model', 'second');
      failRead();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(manager.snapshot().payload.settingChanges).toMatchObject([{ status: 'timed_out', confirmedValue: 'first' }]);
      expect(attempts).toBe(1);
      update('second'); await vi.advanceTimersByTimeAsync(0);
      expect(manager.snapshot().payload.runtimeInfo.settings?.[0]?.value).toBe('second');
      expect(manager.snapshot().payload.settingChanges?.[0]?.status).toBe('timed_out');
    } finally { await manager.close(); vi.useRealTimers(); }
  });

  it('waits out a long turn only for unsubmitted model changes and times out an unconfirmed submission', async () => {
    vi.useFakeTimers();
    const calls: string[] = [];
    const { manager, update } = await setup(async (_id, target) => {
      calls.push(target);
      return { status: calls.length < 3 ? 'deferred' : 'pending' };
    }, 'running');
    try {
      await manager.setSessionSetting('model', 'second');
      await vi.advanceTimersByTimeAsync(35_000);
      expect(manager.snapshot().payload.settingChanges).toMatchObject([{ status: 'pending', code: 'waiting_for_idle', confirmedValue: 'first' }]);
      await manager.setSessionSetting('model', 'third');
      await vi.advanceTimersByTimeAsync(0);
      update('first', 'waiting');
      await vi.advanceTimersByTimeAsync(60_000);
      expect(calls).toEqual(['second', 'third']);
      update('first', 'idle');
      await vi.advanceTimersByTimeAsync(0);
      expect(calls).toEqual(['second', 'third', 'third']);
      const change = manager.snapshot().payload.settingChanges![0]!;
      expect(change.status).toBe('pending');
      expect(change.code).toBeUndefined();
      expect(Date.parse(change.deadlineAt)).toBe(Date.now() + 30_000);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(manager.snapshot().payload.settingChanges).toMatchObject([{ status: 'timed_out', confirmedValue: 'first' }]);
    } finally { await manager.close(); vi.useRealTimers(); }
  });

  it('retries only unsubmitted deferred work on a native readiness event, not unchanged polling', async () => {
    vi.useFakeTimers(); let attempts = 0;
    const { manager, update } = await setup(async () => { attempts++; if (attempts === 1) return { status: 'deferred' }; update('second'); });
    try {
      await manager.setSessionSetting('model', 'second');
      await vi.advanceTimersByTimeAsync(2_000);
      expect(attempts).toBe(1);
      update('first'); await vi.advanceTimersByTimeAsync(0);
      expect(attempts).toBe(2);
      expect(manager.snapshot().payload.settingChanges).toEqual([]);
    } finally { await manager.close(); vi.useRealTimers(); }
  });

  it('does not confirm a return to the original value while native changes are still queued', async () => {
    vi.useFakeTimers(); let attempts = 0;
    const { manager, update } = await setup(async () => { attempts++; return { status: 'pending' }; });
    try {
      await manager.setSessionSetting('model', 'second');
      await manager.setSessionSetting('model', 'first');
      await vi.advanceTimersByTimeAsync(2_000);
      expect(attempts).toBe(2);
      expect(manager.snapshot().payload.settingChanges).toMatchObject([{ status: 'pending', targetValue: 'first' }]);
      update('second'); await vi.advanceTimersByTimeAsync(0);
      expect(manager.snapshot().payload.settingChanges?.[0]?.status).toBe('pending');
      update('first'); await vi.advanceTimersByTimeAsync(0);
      expect(manager.snapshot().payload.settingChanges).toEqual([]);
    } finally { await manager.close(); vi.useRealTimers(); }
  });

  it('keeps the newest target when an older mutation completes', async () => {
    vi.useFakeTimers(); const first = deferred(); const second = deferred(); const calls: string[] = [];
    const { manager, update } = await setup(async (_id, value) => { calls.push(value); await (value === 'second' ? first.promise : second.promise); update(value); });
    try {
      await manager.setSessionSetting('model', 'second');
      await manager.setSessionSetting('model', 'third');
      first.resolve(); await vi.advanceTimersByTimeAsync(0);
      expect(manager.snapshot().payload.settingChanges).toMatchObject([{ targetValue: 'third', status: 'pending' }]);
      expect(calls).toEqual(['second', 'third']);
      second.resolve(); await vi.advanceTimersByTimeAsync(0);
      expect(manager.snapshot().payload.settingChanges).toEqual([]);
      expect(manager.snapshot().payload.runtimeInfo.settings?.[0]?.value).toBe('third');
    } finally { first.resolve(); second.resolve(); await manager.close(); vi.useRealTimers(); }
  });

  it('settles a hung call and readback by the deadline and never dispatches after close', async () => {
    vi.useFakeTimers(); const gate = deferred();
    const { manager, hangRead } = await setup(async () => gate.promise);
    hangRead();
    try {
      await manager.setSessionSetting('model', 'second');
      await vi.advanceTimersByTimeAsync(30_000);
      expect(manager.snapshot().payload.settingChanges?.[0]?.status).toBe('timed_out');
      await manager.close(); gate.resolve(); await vi.advanceTimersByTimeAsync(0);
      expect(manager.snapshot().payload.settingChanges?.[0]?.status).toBe('timed_out');
    } finally { gate.resolve(); await manager.close(); vi.useRealTimers(); }
  });

  it('keeps accepted settings alive when the last page disconnects or a controller restart is considered', async () => {
    vi.useFakeTimers();
    const { manager, update } = await setup(async () => ({ status: 'pending' }));
    try {
      expect(manager.canReleaseIdle()).toBe(true);
      await manager.setSessionSetting('model', 'second');
      expect(manager.canReleaseIdle()).toBe(false);
      expect(manager.canRestartController(true)).toBe(false);
      update('second'); await vi.advanceTimersByTimeAsync(0);
      expect(manager.canReleaseIdle()).toBe(true);
      expect(manager.canRestartController(true)).toBe(true);
    } finally { await manager.close(); vi.useRealTimers(); }
  });

  it('recovers polling after a hung readback and ignores its late result once a newer read starts', async () => {
    vi.useFakeTimers();
    const stream = new ManualProviderStream(); stream.push({ type: 'history_boundary' });
    const reads: Array<(runtime: AgentRuntimeInfo) => void> = [];
    const info = (value: string): AgentRuntimeInfo => ({ providerId: 'codex', sessionId: 'session-1', status: 'idle', settings: [
      { id: 'model', category: 'model', label: 'Model', value, options: ['first', 'second', 'third'].map(value => ({ value, label: value })), mutable: true, scope: 'session' },
    ] });
    let writes = 0;
    const manager = await AgentManager.attach({ agentId: 'settings', provider: { providerId: 'codex', displayName: 'Codex' }, epoch: 'epoch', session: sessionFor(stream, {
      capabilities: { ...capabilities, sessionSettings: true },
      async setSessionSetting() { writes++; return { status: 'pending' }; },
      async runtimeInfo(options) { return options?.refreshSettings ? new Promise(resolve => reads.push(resolve)) : info('first'); },
    }) });
    try {
      await manager.ready;
      await manager.setSessionSetting('model', 'second');
      await vi.advanceTimersByTimeAsync(6_000);
      expect(reads).toHaveLength(2);
      reads[0]!(info('third')); await vi.advanceTimersByTimeAsync(0);
      expect(manager.snapshot().payload.runtimeInfo.settings?.[0]?.value).toBe('first');
      reads[1]!(info('second')); await vi.advanceTimersByTimeAsync(0);
      expect(manager.snapshot().payload.runtimeInfo.settings?.[0]?.value).toBe('second');
      expect(manager.snapshot().payload.settingChanges).toEqual([]);
      expect(writes).toBe(1);
    } finally { await manager.close(); vi.useRealTimers(); }
  });

  it('reports native rejection with its code and returns to the confirmed value', async () => {
    vi.useFakeTimers();
    const { manager } = await setup(async () => { throw Object.assign(new Error('Sign in again.'), { code: 'reauthentication_required' }); });
    try {
      await manager.setSessionSetting('model', 'second'); await vi.advanceTimersByTimeAsync(0);
      expect(manager.snapshot().payload.settingChanges).toMatchObject([{ status: 'failed', code: 'reauthentication_required', message: 'Sign in again.', confirmedValue: 'first' }]);
    } finally { await manager.close(); vi.useRealTimers(); }
  });
});
