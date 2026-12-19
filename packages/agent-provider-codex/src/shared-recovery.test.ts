import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { mkdtemp, rm, writeFile, appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { AgentSession, ProviderStreamItem } from '@orchardworks/agent-provider-sdk';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';

import { CodexAppServerProvider } from './provider.js';
import { CodexAppServerSession } from './session.js';
import { normalizeRecoverySettings } from './shared-recovery.js';
import { AgentManager } from '@orchardworks/agent-session-runtime';
import { createSessionWire } from '@orchardworks/agent-session-runtime';
import { decodeServerMessage } from '@orchardworks/agent-remote-protocol';

interface NativeThread {
  path?: string;
  agentPath?: string;
  source?: string;
  id: string;
  status: { type: string; activeFlags?: string[] };
  canAcceptDirectInput: boolean;
  turns: Array<Record<string, unknown>>;
  parentThreadId?: string;
  approvalPolicy?: string;
}

it('supplements both sides of child communication over Unix WebSocket and preserves them across reconnect', async () => {
  const { server, provider } = await harness();
  const dir = await mkdtemp(join(tmpdir(), 'arc-communication-wire-')); roots.push(dir);
  const row = (type: string, payload: unknown, time = 1000) => JSON.stringify({ type, payload, timestamp: new Date(time).toISOString() }) + '\n';
  const message = (id: string, author: string, recipient: string, turn: string, text: string, time: number) => row('response_item', {
    type: 'agent_message', id, author, recipient, content: [{ type: 'input_text', text }], internal_chat_message_metadata_passthrough: { turn_id: turn },
  }, time);
  const parentPath = join(dir, 'parent.jsonl'), childPath = join(dir, 'child.jsonl');
  await writeFile(parentPath, row('session_meta', { id: 'root', agent_path: '/root' })
    + message('reply', '/root/review', '/root', 'pt', 'Subagent reply', 1300));
  await writeFile(childPath, row('session_meta', { id: 'child', agent_path: '/root/review', parent_thread_id: 'root' })
    + message('task', '/root', '/root/review', 'ct', 'Full delegated task', 1100)
    + row('event_msg', { type: 'item_completed', thread_id: 'child', turn_id: 'ct', item: { type: 'CommandExecution', id: 'cmd' } }, 1200));
  Object.assign(server.thread, { path: parentPath, agentPath: '/root', turns: [{ id: 'pt', startedAt: 1, status: 'completed',
    items: [{ type: 'subAgentActivity', id: 'spawn', kind: 'started', agentThreadId: 'child', agentPath: '/root/review' }] }] });
  server.children.set('child', { id: 'child', path: childPath, agentPath: '/root/review', parentThreadId: 'root',
    status: { type: 'idle' }, canAcceptDirectInput: false, turns: [{ id: 'ct', startedAt: 1, status: 'completed',
      items: [{ id: 'cmd', type: 'commandExecution', command: 'pwd', status: 'completed' }] }] });
  const parent = await provider.resumeSession({ providerId: 'codex', sessionId: 'root', opaque: '{}' }); sessions.push(parent);
  const rootIterator = parent.observe()[Symbol.asyncIterator]();
  const initial: ProviderStreamItem[] = [];
  for (;;) { const next = await rootIterator.next(); if (next.done || next.value.type === 'history_boundary') break; initial.push(next.value); }
  const texts = (items: ProviderStreamItem[]) => items.flatMap(item => item.type === 'observation' && item.event.type === 'timeline'
    && item.event.item.type === 'agent_communication' ? [item.event.item.text] : []);
  expect(texts(initial)).toEqual(['Full delegated task', 'Subagent reply']);
  const child = await parent.openChildSession!('root', 'child'); sessions.push(child);
  const childIterator = child.observe()[Symbol.asyncIterator]();
  const childInitial: ProviderStreamItem[] = [];
  for (;;) { const next = await childIterator.next(); if (next.done || next.value.type === 'history_boundary') break; childInitial.push(next.value); }
  expect(texts(childInitial)).toEqual(['Full delegated task', 'Subagent reply']);
  expect(childInitial[0]).toMatchObject({ sourceKey: 'item:task:completed' });
  await appendFile(parentPath, message('new-reply', '/root/review', '/root', 'pt', 'Reply while disconnected', 1500));
  server.disconnectClients();
  const replacement = await nextItem(childIterator, 'timeline_replacement');
  if (replacement.type !== 'timeline_replacement') throw new Error('Expected replacement');
  expect(texts(replacement.observations)).toEqual(['Full delegated task', 'Subagent reply', 'Reply while disconnected']);
  expect(new Set(replacement.observations.map(o => o.sourceKey)).size).toBe(replacement.observations.length);
  expect(server.requests.filter(r => r.method === 'thread/resume' && r.params.threadId === 'child')).toHaveLength(0);
  expect(server.requests.filter(r => r.method === 'turn/start')).toHaveLength(0);
});

it('restores lazy-fork letters over Unix WebSocket without importing later source activity on reconnect', async () => {
  const { server, provider } = await harness();
  const dir = await mkdtemp(join(tmpdir(), 'arc-fork-communication-wire-')); roots.push(dir);
  const row = (ordinal: number, type: string, payload: unknown, time = 1000) =>
    JSON.stringify({ ordinal, type, payload, timestamp: new Date(time).toISOString() }) + '\n';
  const message = (ordinal: number, id: string, author: string, recipient: string, turn: string, text: string, time: number) =>
    row(ordinal, 'response_item', { type: 'agent_message', id, author, recipient, content: [{ type: 'input_text', text }],
      internal_chat_message_metadata_passthrough: { turn_id: turn } }, time);
  const basePath = join(dir, 'base.jsonl'), forkPath = join(dir, 'fork.jsonl'), childPath = join(dir, 'child.jsonl');
  const prefix = row(0, 'session_meta', { id: 'base', agent_path: '/root' })
    + row(1, 'turn_context', { turn_id: 'pt' })
    + message(2, 'reply', '/root/review', '/root', 'pt', 'Inherited reply', 1300);
  await writeFile(basePath, prefix);
  await writeFile(forkPath, row(3, 'session_meta', { id: 'root', history_mode: 'paginated', history_base: {
    thread_id: 'base', end_ordinal_exclusive: 3, end_byte_offset: Buffer.byteLength(prefix),
  } }));
  await writeFile(childPath, row(0, 'session_meta', { id: 'child', agent_path: '/root/review', parent_thread_id: 'base' })
    + message(1, 'task', '/root', '/root/review', 'ct', 'Inherited task', 1100)
    + message(2, 'later-task', '/root', '/root/review', 'ct', 'Source task after fork', 1400));
  Object.assign(server.thread, { path: forkPath, turns: [{ id: 'pt', startedAt: 1, status: 'completed',
    items: [{ type: 'subAgentActivity', id: 'spawn', kind: 'started', agentThreadId: 'child', agentPath: '/root/review' }] }] });
  server.children.set('base', { ...server.thread, id: 'base', path: basePath });
  server.children.set('child', { id: 'child', path: childPath, parentThreadId: 'base', agentPath: '/root/review',
    status: { type: 'idle' }, canAcceptDirectInput: false, turns: [] });
  const session = await provider.resumeSession({ providerId: 'codex', sessionId: 'root', opaque: '{}' }); sessions.push(session);
  const iterator = session.observe()[Symbol.asyncIterator]();
  const initial: ProviderStreamItem[] = [];
  for (;;) { const next = await iterator.next(); if (next.done || next.value.type === 'history_boundary') break; initial.push(next.value); }
  const texts = (items: ProviderStreamItem[]) => items.flatMap(item => item.type === 'observation' && item.event.type === 'timeline'
    && item.event.item.type === 'agent_communication' ? [item.event.item.text] : []);
  expect(texts(initial)).toEqual(['Inherited task', 'Inherited reply']);
  await appendFile(basePath, message(3, 'later-reply', '/root/review', '/root', 'pt', 'Source reply after fork', 1500));
  server.disconnectClients();
  const replacement = await nextItem(iterator, 'timeline_replacement');
  if (replacement.type !== 'timeline_replacement') throw new Error('Expected replacement');
  expect(texts(replacement.observations)).toEqual(['Inherited task', 'Inherited reply']);
  expect(server.requests.filter(r => r.method === 'thread/resume' && r.params.threadId !== 'root')).toHaveLength(0);
  expect(server.requests.filter(r => r.method === 'turn/start')).toHaveLength(0);
});

interface RpcRequestContext {
  socket: WebSocket;
  connection: number;
  method: string;
  params: Record<string, unknown>;
}

type RpcOverride = { kind: 'result'; value: unknown } | { kind: 'error'; code: number; message: string };

interface Deferred<T = void> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: Error): void;
}

function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

class UnixAppServer {
  readonly requests: Array<{ method: string; params: Record<string, unknown> }> = [];
  readonly nativeResponses: Array<{ id: string; result?: unknown; error?: unknown }> = [];
  readonly sockets = new Set<WebSocket>();
  thread: NativeThread = { id: 'root', status: { type: 'idle' }, canAcceptDirectInput: true, turns: [] };
  model = 'mock-model';
  supportsPlanning = false;
  readonly children = new Map<string, NativeThread>();
  threadReadError: { code: number; message: string } | undefined;
  requestHook: ((context: RpcRequestContext) => RpcOverride | undefined | Promise<RpcOverride | undefined>) | undefined;
  private server: Server | undefined;
  private websocketServer: WebSocketServer | undefined;
  private readonly connections = new Map<WebSocket, number>();
  private nextConnection = 0;

  constructor(readonly socketPath: string) {}

  async start(): Promise<void> {
    this.server = createServer();
    this.websocketServer = new WebSocketServer({ server: this.server });
    this.websocketServer.on('connection', socket => {
      this.sockets.add(socket);
      this.connections.set(socket, ++this.nextConnection);
      socket.on('close', () => {
        this.sockets.delete(socket);
        this.connections.delete(socket);
      });
      socket.on('message', data => void this.handle(socket, JSON.parse(data.toString()) as Record<string, unknown>));
    });
    this.server.listen(this.socketPath);
    await once(this.server, 'listening');
  }

  disconnectClients(): void {
    for (const socket of this.sockets) socket.terminate();
  }

  requestInteraction(nativeRequestId = 'native-question', threadId = 'root', connection?: number): void {
    for (const socket of this.selectedSockets(connection)) socket.send(JSON.stringify({
      id: nativeRequestId,
      method: 'item/tool/requestUserInput',
      params: {
        threadId, turnId: 'turn-question',
        questions: [{ id: 'choice', header: 'Choice', question: 'Choose', options: [{ label: 'One', description: 'One' }] }],
      },
    }));
  }

  notify(method: string, params: unknown, connection?: number): void {
    for (const socket of this.selectedSockets(connection)) socket.send(JSON.stringify({ method, params }));
  }

  resolveInteraction(nativeRequestId: string, threadId = 'root', connection?: number): void {
    this.notify('serverRequest/resolved', { threadId, requestId: nativeRequestId }, connection);
  }

  async stop(): Promise<void> {
    const websocketServer = this.websocketServer;
    const server = this.server;
    if (!websocketServer || !server) return;
    this.disconnectClients();
    await new Promise<void>(resolve => websocketServer.close(() => resolve()));
    await new Promise<void>(resolve => server.close(() => resolve()));
    this.websocketServer = undefined;
    this.server = undefined;
  }

  private selectedSockets(connection?: number): WebSocket[] {
    return [...this.sockets].filter(socket => connection === undefined || this.connections.get(socket) === connection);
  }

  private async handle(socket: WebSocket, message: Record<string, unknown>): Promise<void> {
    if (typeof message.id === 'string' && typeof message.method !== 'string') {
      this.nativeResponses.push({ id: message.id, ...('result' in message ? { result: message.result } : {}),
        ...('error' in message ? { error: message.error } : {}) });
      return;
    }
    if (typeof message.id !== 'number' || typeof message.method !== 'string') return;
    const params = message.params && typeof message.params === 'object' ? message.params as Record<string, unknown> : {};
    this.requests.push({ method: message.method, params });
    const override = await this.requestHook?.({
      socket,
      connection: this.connections.get(socket) ?? 0,
      method: message.method,
      params,
    });
    if (override?.kind === 'error') {
      socket.send(JSON.stringify({ id: message.id, error: { code: override.code, message: override.message } }));
      return;
    }
    let result: unknown = {};
    if (override?.kind === 'result') result = override.value;
    else if (message.method === 'thread/turns/list') {
      socket.send(JSON.stringify({ id: message.id, error: { code: -32601, message: 'not supported' } }));
      return;
    }
    else if (message.method === 'model/list') result = { data: [] };
    else if (message.method === 'configRequirements/read') result = { requirements: {} };
    else if (message.method === 'collaborationMode/list') {
      if (this.supportsPlanning) {
        socket.send(JSON.stringify({ id: message.id, result: { data: [{ mode: 'plan' }, { mode: 'default' }] } }));
        return;
      }
      socket.send(JSON.stringify({ id: message.id, error: { code: -32601, message: 'not supported' } }));
      return;
    } else if (message.method === 'thread/start') {
      result = { thread: structuredClone(this.thread), cwd: '/workspace', model: this.model };
    } else if (message.method === 'thread/read') {
      if (this.threadReadError) {
        socket.send(JSON.stringify({ id: message.id, error: this.threadReadError }));
        return;
      }
      const threadId = typeof params.threadId === 'string' ? params.threadId : 'root';
      result = { thread: structuredClone(threadId === 'root' ? this.thread : this.children.get(threadId)), cwd: '/workspace', model: this.model };
    } else if (message.method === 'thread/resume') {
      result = { thread: structuredClone(this.thread), cwd: '/workspace', model: this.model };
    } else if (message.method === 'turn/start') {
      result = { turn: { id: 'unexpected-turn' } };
    }
    socket.send(JSON.stringify({ id: message.id, result }));
  }
}

const roots: string[] = [];
const sessions: AgentSession[] = [];
const servers: UnixAppServer[] = [];
const managerCleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.allSettled(managerCleanups.splice(0).map(close => close()));
  await Promise.allSettled(sessions.splice(0).map(session => session.dispose()));
  await Promise.allSettled(servers.splice(0).map(server => server.stop()));
  await Promise.allSettled(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

it.each(['turn/start', 'turn/steer', 'thread/settings/update'])('retries deferred settings when the local %s submission lock is released', async blockedMethod => {
  const { server, session } = await harness({}, false);
  const manager = await AgentManager.attach({ agentId: 'readiness', provider: { providerId: 'codex', displayName: 'Codex' }, session, epoch: 'initial' });
  managerCleanups.push(() => manager.close());
  await manager.ready;
  if (blockedMethod === 'turn/steer') await manager.sendMessage('Start');
  const blocked = deferred<RpcOverride | undefined>();
  let entered = false;
  server.requestHook = async ({ method, params }) => {
    if (method === blockedMethod && !entered) {
      entered = true;
      const result = await blocked.promise;
      if (method === 'thread/settings/update') server.notify('thread/settings/updated', { threadId: 'root', threadSettings: params });
      return result;
    }
    if (method === 'thread/settings/update') server.notify('thread/settings/updated', { threadId: 'root', threadSettings: params });
    return undefined;
  };
  const submitting = blockedMethod === 'thread/settings/update'
    ? session.setSessionSetting!('approval', 'never') : manager.sendMessage('Continue');
  try {
    await expect.poll(() => entered).toBe(true);
    await manager.setSessionSetting('approval', 'untrusted');
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(server.requests.filter(request => request.method === 'thread/settings/update')).toHaveLength(blockedMethod === 'thread/settings/update' ? 1 : 0);
    blocked.resolve(undefined);
    await submitting;
    await expect.poll(() => manager.snapshot().payload.runtimeInfo.settings?.find(setting => setting.id === 'approval')?.value, { timeout: 1000 }).toBe('untrusted');
    expect(server.requests.filter(request => request.method === 'thread/settings/update')).toHaveLength(blockedMethod === 'thread/settings/update' ? 2 : 1);
    expect(server.requests.some(request => request.method === 'turn/interrupt')).toBe(false);
  } finally { blocked.resolve(undefined); await submitting; }
});

async function harness(settings: NonNullable<ConstructorParameters<typeof CodexAppServerProvider>[0]>['sharedRecovery'] = {}, observe = true) {
  const root = await mkdtemp(join(tmpdir(), 'arc-shared-recovery-'));
  roots.push(root);
  const server = new UnixAppServer(join(root, 'codex.sock'));
  server.supportsPlanning = !observe;
  if (!observe) server.thread.approvalPolicy = 'on-request';
  servers.push(server);
  await server.start();
  const provider = new CodexAppServerProvider({
    connectionMode: 'shared', socketPath: server.socketPath, requestTimeoutMs: 500,
    sharedRecovery: { initialDelayMs: 150, maximumDelayMs: 150, maximumAttempts: 5, jitter: () => 1, ...settings },
  });
  const session = await provider.createSession({ sessionId: 'remote', cwd: '/workspace' });
  sessions.push(session);
  let consumer: AsyncIterator<ProviderStreamItem> | undefined;
  const iterator: AsyncIterator<ProviderStreamItem> = { next: () => (consumer ??= session.observe()[Symbol.asyncIterator]()).next() };
  if (observe) await expect(iterator.next()).resolves.toEqual({ value: { type: 'history_boundary' }, done: false });
  return { server, provider, session, iterator };
}

async function nextItem(iterator: AsyncIterator<ProviderStreamItem>, type: ProviderStreamItem['type']): Promise<ProviderStreamItem> {
  for (let index = 0; index < 30; index += 1) {
    const result = await iterator.next();
    if (result.done) throw new Error(`Observation ended before ${type}`);
    if (result.value.type === type) return result.value;
  }
  throw new Error(`Observation did not publish ${type}`);
}

async function nextEvent(iterator: AsyncIterator<ProviderStreamItem>, type: string): Promise<Extract<ProviderStreamItem, { type: 'observation' }>> {
  for (let index = 0; index < 30; index += 1) {
    const item = await nextItem(iterator, 'observation');
    if (item.type === 'observation' && item.event.type === type) return item;
  }
  throw new Error(`Observation did not publish ${type}`);
}

function replacementAssistantText(item: ProviderStreamItem): string {
  if (item.type !== 'timeline_replacement') throw new Error('Expected timeline replacement');
  return item.observations.flatMap(observation => observation.event.type === 'timeline'
    && observation.event.item.type === 'assistant_message' ? [observation.event.item.text] : []).join('');
}

async function drainAvailable(iterator: AsyncIterator<ProviderStreamItem>, quietMs = 60): Promise<ProviderStreamItem[]> {
  const items: ProviderStreamItem[] = [];
  for (let index = 0; index < 30; index += 1) {
    const next = iterator.next();
    const result = await Promise.race([
      next,
      new Promise<'quiet'>(resolve => setTimeout(() => resolve('quiet'), quietMs)),
    ]);
    if (result === 'quiet') break;
    if (result.done) break;
    items.push(result.value);
  }
  return items;
}

describe('shared Codex recovery', () => {
  it('opens an already running native turn as working in both content and activity connections', async () => {
    const { server, provider } = await harness();
    server.thread.status = { type: 'active', activeFlags: [] };
    server.thread.turns = [{ id: 'existing-turn', status: 'inProgress', items: [] }];
    const resumed = await provider.resumeSession({ providerId: 'codex', sessionId: 'root', opaque: '{}' });
    sessions.push(resumed);
    const manager = await AgentManager.attach({ agentId: 'remote', provider: provider.descriptor, session: resumed, epoch: 'initial' });
    const content: string[] = [], activity: string[] = [];
    const contentWire = createSessionWire(manager, json => content.push(json));
    const activityWire = createSessionWire(manager, json => activity.push(json));
    managerCleanups.push(async () => { contentWire.close(); activityWire.close(); await manager.close(); });
    await manager.ready;
    await contentWire.receive(JSON.stringify({ protocolVersion: '1.8.0', type: 'negotiate' }));
    await activityWire.receive(JSON.stringify({ protocolVersion: '1.8.0', type: 'negotiate', observation: 'activity' }));
    expect(content.map(json => JSON.parse(json))).toContainEqual(expect.objectContaining({ type: 'agent_snapshot', payload: expect.objectContaining({ status: 'running' }) }));
    expect(activity.map(json => JSON.parse(json))).toEqual([
      { protocolVersion: '1.8.0', type: 'negotiated' },
      { protocolVersion: '1.8.0', type: 'agent_activity', payload: { agentId: 'remote', status: 'running', cursor: { epoch: 'initial', seq: 0 } } },
    ]);
    server.notify('turn/completed', { threadId: 'root', turn: { id: 'existing-turn', status: 'completed' } });
    await expect.poll(() => manager.snapshot().payload.status).toBe('idle');
    expect(JSON.parse(activity.at(-1)!)).toMatchObject({ type: 'agent_activity', payload: { status: 'idle' } });
  });

  it.each(['resume', 'repeated read'])('removes a resolved interaction before the authoritative cutoff during %s', async interval => {
    const { server, session, iterator } = await harness({ initialDelayMs: 10, maximumDelayMs: 10 });
    const entered = deferred();
    const release = deferred();
    let reads = 0;
    server.requestHook = async ({ connection, method, params }) => {
      if (connection !== 2) return undefined;
      if (method === 'thread/read' && params.threadId === 'root') reads += 1;
      if ((interval === 'resume' && method === 'thread/resume')
        || (interval === 'repeated read' && method === 'thread/read' && reads === 1)) {
        entered.resolve(undefined);
        await release.promise;
      }
      return undefined;
    };
    server.disconnectClients();
    await entered.promise;
    server.requestInteraction('resolved-before-cutoff', 'root', 2);
    const requested = await nextEvent(iterator, 'interaction_requested');
    if (requested.event.type !== 'interaction_requested') throw new Error('Expected interaction');
    const requestId = requested.event.request.requestId;
    server.resolveInteraction('resolved-before-cutoff', 'root', 2);
    if (interval === 'repeated read') {
      server.thread.turns = [{ id: 'turn', items: [{ id: 'answer', type: 'agentMessage', text: 'A' }] }];
      server.notify('item/agentMessage/delta', { threadId: 'root', turnId: 'turn', itemId: 'answer', delta: 'A' }, 2);
    }
    release.resolve(undefined);
    await nextItem(iterator, 'timeline_replacement');
    await expect.poll(async () => (await session.runtimeInfo()).connection?.state).toBe('connected');
    const remaining = await drainAvailable(iterator);
    expect(remaining.flatMap(item => item.type === 'observation'
      && (item.event.type === 'interaction_invalidated' || item.event.type === 'interaction_resolved') ? [item.event.requestId] : []))
      .toContain(requestId);
    await expect(session.respondToInteraction!(requestId, { kind: 'question', answers: [] })).rejects.toThrow('No pending');
    expect(server.nativeResponses.find(response => response.id === 'resolved-before-cutoff')).toBeUndefined();
    if (interval === 'repeated read') expect(reads).toBe(2);
  });

  it('discovers spawn provenance and unknown children while a loaded child snapshot is held', async () => {
    const { server, provider, session, iterator } = await harness({ initialDelayMs: 10, maximumDelayMs: 10 });
    for (const id of ['old-child', 'spawned-child', 'unknown-child']) server.children.set(id, {
      id, parentThreadId: 'root', status: { type: 'idle' }, canAcceptDirectInput: id === 'spawned-child', turns: [],
    });
    server.notify('item/completed', { threadId: 'root', turnId: 'old-turn', item: {
      id: 'old-spawn', type: 'collabAgentToolCall', tool: 'spawnAgent', receiverThreadIds: ['old-child'], status: 'completed',
    } });
    await expect.poll(async () => (await session.runtimeInfo()).childSessions?.some(child => child.nativeSessionId === 'old-child')).toBe(true);
    const oldChild = await provider.openChildSession('root', 'old-child');
    sessions.push(oldChild);
    const entered = deferred();
    const release = deferred();
    server.requestHook = async ({ connection, method, params }) => {
      if (connection === 2 && method === 'thread/read' && params.threadId === 'old-child' && params.includeTurns) {
        entered.resolve(undefined);
        await release.promise;
      }
      return undefined;
    };
    server.disconnectClients();
    await entered.promise;
    server.notify('item/completed', { threadId: 'root', turnId: 'spawn-turn', item: {
      id: 'late-spawn', type: 'collabAgentToolCall', tool: 'spawnAgent', receiverThreadIds: ['spawned-child'],
      prompt: 'Inspect the result', status: 'completed',
    } }, 2);
    for (const threadId of ['spawned-child', 'unknown-child']) {
      server.notify('thread/status/changed', { threadId, status: { type: 'idle' } }, 2);
    }
    release.resolve(undefined);
    await nextItem(iterator, 'timeline_replacement');
    await expect.poll(async () => (await session.runtimeInfo()).connection?.state).toBe('connected');
    await expect.poll(async () => (await session.runtimeInfo()).childSessions?.some(child => child.nativeSessionId === 'spawned-child')).toBe(true);
    await expect.poll(async () => (await session.runtimeInfo()).childSessions?.some(child => child.nativeSessionId === 'unknown-child')).toBe(true);
    expect((await session.runtimeInfo()).childSessions).toContainEqual(expect.objectContaining({
      nativeSessionId: 'spawned-child', parentTurnId: 'spawn-turn', parentCallId: 'late-spawn', description: 'Inspect the result',
    }));
    for (const id of ['spawned-child', 'unknown-child']) {
      const child = await provider.openChildSession('root', id);
      sessions.push(child);
      expect(child.capabilities.sendMessage).toBe(id === 'spawned-child');
    }
    expect(await provider.openChildSession('root', 'old-child')).toBe(oldChild);
  });

  it.each([null, 'surviving-turn', 'old-turn'])('reconciles the manager active turn from native recovery to %s', async activeTurnId => {
    const { server, session } = await harness({ initialDelayMs: 10, maximumDelayMs: 10 }, false);
    const manager = await AgentManager.attach({ agentId: 'remote', provider: { providerId: 'codex', displayName: 'Codex' },
      session, epoch: 'initial' });
    const wireOutput: string[] = [];
    const wire = createSessionWire(manager, json => wireOutput.push(json));
    managerCleanups.push(async () => { wire.close(); await manager.close(); });
    await manager.ready;
    await wire.receive(JSON.stringify({ protocolVersion: '1.8.0', type: 'negotiate' }));
    const events: string[] = [];
    const connections: string[] = [];
    manager.subscribe(message => {
      if (message.type !== 'agent_stream') return;
      events.push(message.event.type);
      if (message.event.type === 'runtime_updated' && message.event.runtimeInfo.connection) connections.push(message.event.runtimeInfo.connection.state);
    });
    server.notify('turn/started', { threadId: 'root', turn: { id: 'old-turn' } });
    await expect.poll(() => manager.snapshot().payload.activeTurn?.turnId).toBe('old-turn');
    const previousTurn = manager.snapshot().payload.activeTurn;
    server.thread.status = { type: activeTurnId ? 'active' : 'idle' };
    server.thread.turns = activeTurnId ? [{ id: activeTurnId, status: 'inProgress', items: [] }] : [];
    server.disconnectClients();
    await expect.poll(() => connections).toContain('reconnecting');
    await expect.poll(() => connections.at(-1)).toBe('connected');
    expect(manager.snapshot().payload.activeTurn?.turnId ?? null).toBe(activeTurnId);
    if (activeTurnId === 'old-turn') expect(manager.snapshot().payload.activeTurn).toEqual(previousTurn);
    const decoded = wireOutput.map(json => decodeServerMessage(json));
    expect(decoded.every(message => message.status === 'ok')).toBe(true);
    expect(decoded).toContainEqual(expect.objectContaining({ status: 'ok', value: expect.objectContaining({
      type: 'agent_stream', payload: expect.objectContaining({ event: expect.objectContaining({ type: 'runtime_updated', activeTurnId }) }),
    }) }));
    expect(decoded).toContainEqual(expect.objectContaining({ status: 'ok', value: expect.objectContaining({
      type: 'agent_update', payload: expect.objectContaining({ activeTurn: activeTurnId === null ? null : expect.objectContaining({ turnId: activeTurnId }) }),
    }) }));
    expect(events.filter(type => ['turn_completed', 'turn_canceled', 'turn_failed'].includes(type))).toEqual([]);
    if (activeTurnId === null) {
      await expect(manager.setPlanning(true)).resolves.toBeUndefined();
      expect((await session.runtimeInfo()).planning?.active).toBe(true);
      server.requestHook = ({ method, params }) => {
        if (method === 'thread/settings/update') server.notify('thread/settings/updated', { threadId: 'root', threadSettings: params });
        return undefined;
      };
      await expect(manager.setSessionSetting('approval', 'untrusted')).resolves.toBeUndefined();
      await expect.poll(async () => (await session.runtimeInfo()).settings?.find(setting => setting.id === 'approval')?.value).toBe('untrusted');
    } else {
      await expect(manager.setPlanning(true)).rejects.toThrow(/idle/i);
      await manager.cancel();
      expect(server.requests.at(-1)).toEqual({ method: 'turn/interrupt', params: { threadId: 'root', turnId: activeTurnId } });
    }
  });

  it('drops disconnected confirmation locks after restoring native settings without replay', async () => {
    const { server, session } = await harness({}, false);
    server.notify('thread/settings/updated', { threadId: 'root', threadSettings: { effort: 'high' } });
    await new Promise<void>(resolve => setTimeout(resolve, 20));
    await expect(session.setSessionSetting!('approval', 'untrusted')).resolves.toEqual({ status: 'pending' });
    expect((session as CodexAppServerSession).hasIdleState()).toBe(false);
    server.model = 'restored-model';
    Object.assign(server.thread, { reasoningEffort: 'low' });
    const baseline = server.requests.length;
    server.disconnectClients();
    await expect.poll(async () => (await session.runtimeInfo()).connection?.state).toBe('reconnecting');
    await expect(session.sendMessage('Must stay gated')).rejects.toThrow(/reconnecting|restoring/i);
    await expect.poll(async () => (await session.runtimeInfo()).connection?.state).toBe('connected');
    expect((session as CodexAppServerSession).hasIdleState()).toBe(true);
    expect((await session.runtimeInfo()).model).toBe('restored-model');
    expect((await session.runtimeInfo()).settings?.find(setting => setting.id === 'approval')?.value).toBe('on-request');
    await session.sendMessage('Continue after native readback');
    expect(server.requests.at(-1)).toMatchObject({ method: 'turn/start', params: { model: 'restored-model', effort: 'low' } });
    expect(server.requests.slice(baseline).some(request => request.method === 'thread/settings/update')).toBe(false);
  });

  it('keeps transient recovery unbounded unless a caller sets an attempt limit', () => {
    expect(normalizeRecoverySettings().maximumAttempts).toBeUndefined();
    expect(normalizeRecoverySettings({ maximumAttempts: 3 }).maximumAttempts).toBe(3);
  });

  it('keeps the session and observer stable and replaces authoritative history without replaying mutations', async () => {
    const { server, session, iterator } = await harness();
    const baseline = server.requests.length;
    server.thread.turns = [{ id: 'turn-native', items: [
      { id: 'user-native', type: 'userMessage', content: [{ type: 'text', text: 'Native input' }] },
      { id: 'answer-native', type: 'agentMessage', text: 'Native answer' },
    ] }];
    server.model = 'native-client-model';

    server.disconnectClients();
    await expect.poll(async () => (await session.runtimeInfo()).connection?.state).toBe('reconnecting');
    await expect(session.sendMessage('Do not replay')).rejects.toThrow(/reconnecting|restoring/i);

    const replacement = await nextItem(iterator, 'timeline_replacement');
    expect(replacement).toMatchObject({ type: 'timeline_replacement', observations: [
      { event: { type: 'timeline', item: { type: 'user_message' } } },
      { event: { type: 'timeline', item: { type: 'assistant_message', text: 'Native answer' } } },
    ] });
    await expect.poll(async () => (await session.runtimeInfo()).connection?.state).toBe('connected');
    expect((await session.runtimeInfo()).model).toBe('native-client-model');
    expect(server.requests.slice(baseline).map(request => request.method)).not.toContain('thread/start');
    expect(server.requests.slice(baseline).filter(request => request.method === 'thread/resume')).toEqual([
      { method: 'thread/resume', params: { threadId: 'root', excludeTurns: true } },
    ]);
    expect(server.requests.slice(baseline).map(request => request.method)).not.toContain('turn/start');
    expect(server.requests.slice(baseline).map(request => request.method)).not.toContain('thread/settings/update');
  });

  it('invalidates old interactions and gives repeated native request ids a fresh public identity', async () => {
    const { server, session, iterator } = await harness();
    server.requestInteraction('same-native-id');
    const requested = await nextEvent(iterator, 'interaction_requested');
    expect(requested).toMatchObject({ event: { type: 'interaction_requested' } });
    if (requested.type !== 'observation' || requested.event.type !== 'interaction_requested') throw new Error('Expected interaction');
    const oldRequestId = requested.event.request.requestId;

    server.disconnectClients();
    const invalidated = await nextEvent(iterator, 'interaction_invalidated');
    expect(invalidated).toMatchObject({ event: { type: 'interaction_invalidated', requestId: oldRequestId } });
    await expect(nextItem(iterator, 'timeline_replacement')).resolves.toMatchObject({ type: 'timeline_replacement' });
    await expect.poll(async () => (await session.runtimeInfo()).connection?.state).toBe('connected');

    server.requestInteraction('same-native-id');
    const fresh = await nextEvent(iterator, 'interaction_requested');
    expect(fresh).toMatchObject({ event: { type: 'interaction_requested' } });
    if (fresh.type !== 'observation' || fresh.event.type !== 'interaction_requested') throw new Error('Expected fresh interaction');
    expect(fresh.event.request.requestId).not.toBe(oldRequestId);
    await expect(session.respondToInteraction!(oldRequestId, { kind: 'question', answers: [] })).rejects.toThrow('No pending');
  });

  it('keeps a post-snapshot delta for an item that already existed before recovery', async () => {
    const { server, provider, session, iterator } = await harness({ initialDelayMs: 10, maximumDelayMs: 10 });
    server.notify('item/agentMessage/delta', {
      threadId: 'root', turnId: 'root-turn', itemId: 'root-answer', delta: 'A',
    });
    await expect(nextItem(iterator, 'observation')).resolves.toMatchObject({
      event: { type: 'timeline', item: { type: 'assistant_message', text: 'A' } },
    });

    server.children.set('child', {
      id: 'child', parentThreadId: 'root', status: { type: 'idle' }, canAcceptDirectInput: false,
      turns: [{ id: 'child-turn', items: [{ id: 'child-answer', type: 'agentMessage', text: 'Child' }] }],
    });
    server.notify('item/completed', {
      threadId: 'root', turnId: 'root-turn',
      item: { id: 'spawn-child', type: 'collabAgentToolCall', tool: 'spawnAgent', receiverThreadIds: ['child'], status: 'completed' },
    });
    await expect.poll(async () => (await session.runtimeInfo()).childSessions?.map(child => child.nativeSessionId)).toContain('child');
    const child = await provider.openChildSession('root', 'child');
    sessions.push(child);

    const childReadEntered = deferred();
    const releaseChildRead = deferred();
    server.requestHook = async ({ connection, method, params }) => {
      if (connection === 2 && method === 'thread/read' && params.threadId === 'child' && params.includeTurns === true) {
        childReadEntered.resolve(undefined);
        await releaseChildRead.promise;
      }
      return undefined;
    };
    server.thread.turns = [{ id: 'root-turn', status: 'inProgress', items: [
      { id: 'root-answer', type: 'agentMessage', text: 'AB' },
    ] }];
    server.disconnectClients();
    await childReadEntered.promise;
    server.notify('item/agentMessage/delta', {
      threadId: 'root', turnId: 'root-turn', itemId: 'root-answer', delta: 'C',
    }, 2);
    releaseChildRead.resolve(undefined);

    const replacement = await nextItem(iterator, 'timeline_replacement');
    expect(replacementAssistantText(replacement)).toBe('ABC');
  });

  it('cancels an interaction resolved while its restored snapshot is still loading', async () => {
    const { server, session, iterator } = await harness({ initialDelayMs: 10, maximumDelayMs: 10 });
    const readEntered = deferred();
    const releaseRead = deferred();
    server.requestHook = async ({ connection, method, params }) => {
      if (connection === 2 && method === 'thread/read' && params.threadId === 'root') {
        readEntered.resolve(undefined);
        await releaseRead.promise;
      }
      return undefined;
    };

    server.disconnectClients();
    await readEntered.promise;
    server.requestInteraction('resolved-during-restore', 'root', 2);
    const requested = await nextEvent(iterator, 'interaction_requested');
    if (requested.event.type !== 'interaction_requested') throw new Error('Expected interaction');
    const requestId = requested.event.request.requestId;
    server.resolveInteraction('resolved-during-restore', 'root', 2);
    releaseRead.resolve(undefined);

    await expect(nextItem(iterator, 'timeline_replacement')).resolves.toMatchObject({ type: 'timeline_replacement' });
    await expect.poll(async () => (await session.runtimeInfo()).connection?.state).toBe('connected');
    await expect(session.respondToInteraction!(requestId, { kind: 'question', answers: [] })).rejects.toThrow('No pending');
    expect(server.nativeResponses.find(response => response.id === 'resolved-during-restore')).toBeUndefined();
  });

  it('suppresses a native request resolved before child dispatch completes', async () => {
    const { server, provider, session } = await harness({ initialDelayMs: 10, maximumDelayMs: 10 });
    server.children.set('late-child', {
      id: 'late-child', parentThreadId: 'root', status: { type: 'idle' }, canAcceptDirectInput: false, turns: [],
    });
    const rootReadEntered = deferred();
    const releaseRootRead = deferred();
    const childReadEntered = deferred();
    const releaseChildRead = deferred();
    let childReadBlocked = false;
    server.requestHook = async ({ connection, method, params }) => {
      if (connection !== 2 || method !== 'thread/read') return undefined;
      if (params.threadId === 'root') {
        rootReadEntered.resolve(undefined);
        await releaseRootRead.promise;
      } else if (params.threadId === 'late-child' && !childReadBlocked) {
        childReadBlocked = true;
        childReadEntered.resolve(undefined);
        await releaseChildRead.promise;
      }
      return undefined;
    };

    server.disconnectClients();
    await rootReadEntered.promise;
    server.requestInteraction('resolved-before-dispatch', 'late-child', 2);
    await childReadEntered.promise;
    server.resolveInteraction('resolved-before-dispatch', 'late-child', 2);
    releaseChildRead.resolve(undefined);
    await expect.poll(() => server.requests.filter(request => request.method === 'thread/read'
      && request.params.threadId === 'late-child').length).toBeGreaterThanOrEqual(2);
    releaseRootRead.resolve(undefined);
    await expect.poll(async () => (await session.runtimeInfo()).connection?.state).toBe('connected');

    const child = await provider.openChildSession('root', 'late-child');
    sessions.push(child);
    const items = await drainAvailable(child.observe()[Symbol.asyncIterator]());
    expect(items.filter(item => item.type === 'observation' && item.event.type === 'interaction_requested')).toEqual([]);
    expect(server.nativeResponses.find(response => response.id === 'resolved-before-dispatch')).toBeUndefined();
  });

  it('retires interactions created by a restoration attempt that later fails', async () => {
    const { server, session, iterator } = await harness({ initialDelayMs: 10, maximumDelayMs: 10 });
    const firstReadEntered = deferred();
    const failFirstRead = deferred<RpcOverride>();
    server.requestHook = async ({ connection, method, params }) => {
      if (connection === 2 && method === 'thread/read' && params.threadId === 'root') {
        firstReadEntered.resolve(undefined);
        return await failFirstRead.promise;
      }
      return undefined;
    };

    server.disconnectClients();
    await firstReadEntered.promise;
    server.requestInteraction('failed-attempt-question', 'root', 2);
    const requested = await nextEvent(iterator, 'interaction_requested');
    if (requested.event.type !== 'interaction_requested') throw new Error('Expected interaction');
    const requestId = requested.event.request.requestId;
    failFirstRead.resolve({ kind: 'error', code: -32000, message: 'temporary snapshot failure' });

    await expect(nextItem(iterator, 'timeline_replacement')).resolves.toMatchObject({ type: 'timeline_replacement' });
    await expect.poll(async () => (await session.runtimeInfo()).connection?.state).toBe('connected');
    await expect(session.respondToInteraction!(requestId, { kind: 'question', answers: [] })).rejects.toThrow('No pending');
    expect(server.nativeResponses.find(response => response.id === 'failed-attempt-question')).toBeUndefined();
  });

  it('retires a timed-out restoration and ignores its late snapshot result', async () => {
    const { server, session, iterator } = await harness({
      initialDelayMs: 10, maximumDelayMs: 10, restorationDeadlineMs: 40,
    });
    const firstReadEntered = deferred();
    const lateRead = deferred<RpcOverride>();
    server.requestHook = async ({ connection, method, params }) => {
      if (connection === 2 && method === 'thread/read' && params.threadId === 'root') {
        firstReadEntered.resolve(undefined);
        return await lateRead.promise;
      }
      return undefined;
    };

    server.disconnectClients();
    await firstReadEntered.promise;
    const replacement = await nextItem(iterator, 'timeline_replacement');
    expect(replacementAssistantText(replacement)).toBe('');
    await expect.poll(async () => (await session.runtimeInfo()).connection?.state).toBe('connected');

    lateRead.resolve({ kind: 'result', value: {
      thread: { ...server.thread, turns: [{ id: 'stale-turn', items: [{ id: 'stale-answer', type: 'agentMessage', text: 'Stale' }] }] },
      cwd: '/stale', model: 'stale-model',
    } });
    await new Promise(resolve => setTimeout(resolve, 80));
    expect((await session.runtimeInfo()).model).toBe('mock-model');
    expect(await drainAvailable(iterator, 30)).not.toContainEqual(expect.objectContaining({ type: 'timeline_replacement' }));
  });

  it('limits concurrent restoration work to four roots process-wide', async () => {
    const harnesses = await Promise.all(Array.from({ length: 5 }, () => harness({
      initialDelayMs: 10, maximumDelayMs: 10, restorationDeadlineMs: 500,
    })));
    const releases = harnesses.map(() => deferred());
    let entered = 0;
    const enteredRoots: number[] = [];
    let active = 0;
    let maximumActive = 0;
    harnesses.forEach(({ server }, index) => {
      server.requestHook = async ({ connection, method }) => {
        if (connection !== 2 || method !== 'initialize') return undefined;
        entered += 1;
        enteredRoots.push(index);
        active += 1;
        maximumActive = Math.max(maximumActive, active);
        await releases[index].promise;
        active -= 1;
        return undefined;
      };
    });

    for (const { server } of harnesses) server.disconnectClients();
    await expect.poll(() => entered).toBe(4);
    await new Promise(resolve => setTimeout(resolve, 80));
    expect(entered).toBe(4);
    expect(maximumActive).toBe(4);

    releases[enteredRoots[0]!]!.resolve(undefined);
    await expect.poll(() => entered).toBe(5);
    for (const release of releases) release.resolve(undefined);
    await Promise.all(harnesses.map(({ session }) => expect.poll(async () =>
      (await session.runtimeInfo()).connection?.state).toBe('connected')));
    expect(maximumActive).toBe(4);
  });

  it('cancels retry work on disposal and never manages the external daemon', async () => {
    const { server, session } = await harness();
    server.disconnectClients();
    await expect.poll(async () => (await session.runtimeInfo()).connection?.state).toBe('reconnecting');
    await session.dispose();
    const connections = server.sockets.size;
    await new Promise(resolve => setTimeout(resolve, 80));
    expect(server.sockets.size).toBe(connections);
    expect(server.requests.filter(request => request.method === 'initialize')).toHaveLength(1);
  });

  it('recovers after the external daemon disappears and later returns at the same socket', async () => {
    const { server, session, iterator } = await harness({ initialDelayMs: 30, maximumDelayMs: 40, maximumAttempts: 8 });
    await server.stop();
    await expect.poll(async () => (await session.runtimeInfo()).connection?.state).toBe('reconnecting');
    await new Promise(resolve => setTimeout(resolve, 90));
    server.thread.turns = [{ id: 'turn-after-restart', items: [{ id: 'answer-after-restart', type: 'agentMessage', text: 'After restart' }] }];
    await server.start();

    await expect(nextItem(iterator, 'timeline_replacement')).resolves.toMatchObject({
      observations: [{ event: { type: 'timeline', item: { type: 'assistant_message', text: 'After restart' } } }],
    });
    await expect.poll(async () => (await session.runtimeInfo()).connection?.state).toBe('connected');
  });

  it('bounds retries and keeps the stable observation stream available in unavailable state', async () => {
    const { server, session, iterator } = await harness({ initialDelayMs: 10, maximumDelayMs: 10, maximumAttempts: 2 });
    await server.stop();
    await expect.poll(async () => (await session.runtimeInfo()).connection).toMatchObject({
      state: 'unavailable', reason: 'retry_exhausted', attempt: 2,
    });
    await expect(session.sendMessage('Rejected')).rejects.toThrow(/unavailable/i);
    for (;;) {
      const item = await nextEvent(iterator, 'runtime_updated');
      if (item.event.type === 'runtime_updated' && item.event.runtimeInfo.connection?.state === 'unavailable') break;
    }
    const waiting = iterator.next();
    const winner = await Promise.race([waiting.then(() => 'ended'), new Promise(resolve => setTimeout(() => resolve('waiting'), 50))]);
    expect(winner).toBe('waiting');
  });

  it('classifies a missing native root as permanently unavailable without a retry loop', async () => {
    const { server, session } = await harness({ initialDelayMs: 10, maximumDelayMs: 10, maximumAttempts: 5 });
    const priorInitializations = server.requests.filter(request => request.method === 'initialize').length;
    server.threadReadError = { code: -32600, message: 'no rollout found for thread id root' };
    server.disconnectClients();
    await expect.poll(async () => (await session.runtimeInfo()).connection).toMatchObject({
      state: 'unavailable', reason: 'thread_unavailable', attempt: 1,
    });
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(server.requests.filter(request => request.method === 'initialize')).toHaveLength(priorInitializations + 1);
  });

  it('keeps a loaded child object and its native read-only eligibility across repeated loss', async () => {
    const { server, provider, session, iterator } = await harness({ initialDelayMs: 20, maximumDelayMs: 20 });
    server.children.set('child', {
      id: 'child', parentThreadId: 'root', status: { type: 'idle' }, canAcceptDirectInput: false,
      turns: [{ id: 'child-turn', items: [{ id: 'child-answer', type: 'agentMessage', text: 'Child answer' }] }],
    });
    server.thread.turns = [{ id: 'root-turn', items: [{
      id: 'spawn-child', type: 'collabAgentToolCall', tool: 'spawnAgent', receiverThreadIds: ['child'], prompt: 'Inspect', status: 'completed',
    }] }];
    server.disconnectClients();
    await expect(nextItem(iterator, 'timeline_replacement')).resolves.toMatchObject({ type: 'timeline_replacement' });
    await expect.poll(async () => (await session.runtimeInfo()).childSessions?.map(child => child.nativeSessionId)).toContain('child');

    const child = await provider.openChildSession('root', 'child');
    sessions.push(child);
    const childIterator = child.observe()[Symbol.asyncIterator]();
    while ((await childIterator.next()).value?.type !== 'history_boundary') { /* Drain saved native history. */ }
    expect(child.capabilities.sendMessage).toBe(false);
    await expect(child.sendMessage('Must remain read-only')).rejects.toThrow(/does not accept direct input/i);

    server.disconnectClients();
    await expect(nextItem(childIterator, 'timeline_replacement')).resolves.toMatchObject({ type: 'timeline_replacement' });
    await expect.poll(async () => (await child.runtimeInfo()).connection?.state).toBe('connected');
    expect(await provider.openChildSession('root', 'child')).toBe(child);
    expect(child.capabilities.sendMessage).toBe(false);
  });

  it('uses a fresh public interaction identity for the same native request after a Host runtime restart', async () => {
    const { server, provider, session, iterator } = await harness();
    server.requestInteraction('reused-native-id');
    const first = await nextEvent(iterator, 'interaction_requested');
    if (first.event.type !== 'interaction_requested') throw new Error('Expected first interaction');

    await session.dispose();
    const replacementHostSession = await provider.createSession({ sessionId: 'replacement-host', cwd: '/workspace' });
    sessions.push(replacementHostSession);
    const replacementIterator = replacementHostSession.observe()[Symbol.asyncIterator]();
    await replacementIterator.next();
    server.requestInteraction('reused-native-id');
    const second = await nextEvent(replacementIterator, 'interaction_requested');
    if (second.event.type !== 'interaction_requested') throw new Error('Expected replacement interaction');

    expect(second.event.request.requestId).not.toBe(first.event.request.requestId);
    await expect(replacementHostSession.respondToInteraction!(first.event.request.requestId, { kind: 'question', answers: [] }))
      .rejects.toThrow('No pending');
  });
});

it('restores ten latest turns over Unix WebSocket and serves older history through the public wire', async () => {
  const { server, session } = await harness({ initialDelayMs: 5, maximumDelayMs: 5 }, false);
  // Creation reads the new thread's full history once to save it; recovery must not.
  const created = server.requests.length;
  server.thread.status = { type: 'active', activeFlags: ['waitingOnApproval'] };
  const turns = Array.from({ length: 23 }, (_, i) => ({ id: `page-turn-${i + 1}`, status: 'completed',
    items: [{ id: `page-message-${i + 1}`, type: 'agentMessage', text: `Message ${i + 1}` }] }));
  server.requestHook = ({ method, params }) => {
    if (method === 'thread/resume') return { kind: 'result', value: { thread: { ...server.thread, turns: [] } } };
    if (method === 'thread/read' && params.includeTurns) return { kind: 'error', code: -32603, message: 'Full history is forbidden' };
    if (method === 'thread/turns/list') {
      const offset = Number(params.cursor ?? 0);
      return { kind: 'result', value: { data: [...turns].reverse().slice(offset, offset + 10), nextCursor: offset + 10 < turns.length ? String(offset + 10) : null } };
    }
    return undefined;
  };
  const manager = await AgentManager.attach({ agentId: 'paged', provider: { providerId: 'codex', displayName: 'Codex' }, session, epoch: 'original' });
  managerCleanups.push(() => manager.close());
  await manager.ready;
  server.disconnectClients();
  await expect.poll(() => manager.timelineCursor().epoch).not.toBe('original');
  await expect.poll(async () => (await session.runtimeInfo()).connection?.state).toBe('connected');
  const tail = manager.fetchTimeline({ agentId: 'paged', requestId: 'tail', direction: 'tail', limit: 100 });
  expect(tail.payload.entries.map(entry => entry.turnId)).toEqual(['page-turn-14','page-turn-15','page-turn-16','page-turn-17','page-turn-18','page-turn-19','page-turn-20','page-turn-21','page-turn-22','page-turn-23']);
  expect(manager.snapshot().payload.status).toBe('waiting');
  const cursor = manager.timelineCursor();
  const output: ReturnType<typeof decodeServerMessage>[] = [];
  const wire = createSessionWire(manager, json => output.push(decodeServerMessage(json)));
  try {
    await wire.receive(JSON.stringify({ protocolVersion: '1.8.0', type: 'negotiate' }));
    await wire.receive(JSON.stringify({ protocolVersion: '1.8.0', type: 'timeline_request', payload: {
      agentId: 'paged', requestId: 'older', direction: 'before', cursor: tail.payload.startCursor, limit: 100,
    } }));
    const response = output.at(-1);
    expect(response).toMatchObject({ status: 'ok', value: { type: 'timeline_page', payload: {
      requestId: 'older', hasOlder: true, startCursor: { epoch: cursor.epoch, seq: -9 }, endCursor: { epoch: cursor.epoch, seq: 0 },
    } } });
    await wire.receive(JSON.stringify({ protocolVersion: '1.8.0', type: 'timeline_request', payload: {
      agentId: 'paged', requestId: 'oldest', direction: 'before', cursor: { epoch: cursor.epoch, seq: -9 }, limit: 100,
    } }));
    expect(output.at(-1)).toMatchObject({ status: 'ok', value: { type: 'timeline_page', payload: { requestId: 'oldest', hasOlder: false, entries: [{ turnId: 'page-turn-1' }, { turnId: 'page-turn-2' }, { turnId: 'page-turn-3' }] } } });
    expect(manager.timelineCursor()).toEqual(cursor);
    expect(manager.snapshot().payload.status).toBe('waiting');
    expect(server.requests.slice(created).filter(request => request.method === 'thread/read' && request.params.includeTurns === true)).toHaveLength(0);
    expect(server.requests.filter(request => request.method === 'thread/turns/list').map(request => request.params.limit)).toEqual([10, 10, 10]);
  } finally { wire.close(); }
});

it('permits idle detach only when the shared runtime and its children are safe', async () => {
  const { server, provider, session, iterator } = await harness({ initialDelayMs: 50, maximumDelayMs: 50 });
  expect(provider.canReleaseSession('root')).toBe(true);
  expect(provider.canReleaseSession('missing')).toBe(false);
  server.children.set('child', { id: 'child', parentThreadId: 'root', status: { type: 'active', activeFlags: [] },
    canAcceptDirectInput: false, turns: [{ id: 'child-turn', status: 'inProgress', items: [] }] });
  server.thread.turns = [{ id: 'root-turn', items: [{ id: 'spawn-child', type: 'collabAgentToolCall', tool: 'spawnAgent',
    receiverThreadIds: ['child'], prompt: 'Inspect', status: 'completed' }] }];
  server.disconnectClients();
  await expect.poll(async () => (await session.runtimeInfo()).connection?.state, { interval: 5 }).toBe('reconnecting');
  expect(provider.canReleaseSession('root')).toBe(false);
  await nextItem(iterator, 'timeline_replacement');
  await expect.poll(async () => (await session.runtimeInfo()).childSessions?.map(child => child.nativeSessionId)).toContain('child');
  const child = await provider.openChildSession('root', 'child'); sessions.push(child);
  expect(provider.canReleaseSession('root')).toBe(false);
  server.notify('turn/completed', { threadId: 'child', turn: { id: 'child-turn', status: 'completed', items: [] } });
  await expect.poll(() => provider.canReleaseSession('root')).toBe(true);
  server.requestInteraction('approval', 'child');
  await expect.poll(() => provider.canReleaseSession('root')).toBe(false);
  server.resolveInteraction('approval', 'child');
  await expect.poll(() => provider.canReleaseSession('root')).toBe(true);
});

it('retains an idle parent when a known child cannot yet be discovered', async () => {
  const { server, provider } = await harness();
  const blocked = deferred<RpcOverride | undefined>();
  server.children.set('unresolved', { id: 'unresolved', parentThreadId: 'root', status: { type: 'idle' }, canAcceptDirectInput: false, turns: [] });
  server.requestHook = ({ method, params }) => method === 'thread/read' && params.threadId === 'unresolved' ? blocked.promise : undefined;
  const announce = () => server.notify('item/completed', { threadId: 'root', turnId: 'turn', item: {
    id: 'spawn-unresolved', type: 'collabAgentToolCall', tool: 'spawnAgent', receiverThreadIds: ['unresolved'], status: 'completed',
  } });
  announce();
  await expect.poll(() => server.requests.some(request => request.method === 'thread/read' && request.params.threadId === 'unresolved')).toBe(true);
  try {
    expect(provider.canReleaseSession('root')).toBe(false);
    blocked.resolve({ kind: 'error', code: -32603, message: 'Child temporarily unavailable' });
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(provider.canReleaseSession('root')).toBe(false);
    server.requestHook = undefined; announce();
    await expect.poll(() => provider.canReleaseSession('root')).toBe(true);
  } finally { blocked.resolve(undefined); }
});


it('rechecks native idle state without loading history or replaying a mutation', async () => {
  const { server, provider } = await harness();
  const start = server.requests.length;
  server.thread.status = { type: 'active', activeFlags: ['waitingOnApproval'] };
  expect(await provider.reconcileIdleSession('root')).toBe(false);
  server.thread.status = { type: 'idle' };
  expect(await provider.reconcileIdleSession('root')).toBe(true);
  expect(server.requests.slice(start).map(r => [r.method, r.params.includeTurns])).toEqual([
    ['thread/read', false], ['thread/read', false],
  ]);
});

it('retries failed child discovery with a bounded page before allowing idle detach', async () => {
  const { server, provider, session } = await harness();
  server.children.set('retry-child', { id: 'retry-child', parentThreadId: 'root', status: { type: 'idle' }, canAcceptDirectInput: false, turns: [] });
  server.requestHook = ({ method, params }) => method === 'thread/read' && params.threadId === 'retry-child'
    ? { kind: 'error', code: -32603, message: 'Temporarily unavailable' } : undefined;
  server.notify('item/completed', { threadId: 'root', turnId: 'turn', item: {
    id: 'spawn-retry', type: 'collabAgentToolCall', tool: 'spawnAgent', receiverThreadIds: ['retry-child'], status: 'completed',
  } });
  await expect.poll(() => server.requests.some(r => r.params.threadId === 'retry-child')).toBe(true);
  await new Promise(resolve => setTimeout(resolve, 30));
  expect(provider.canReleaseSession('root')).toBe(false);
  server.requestHook = ({ method }) => method === 'thread/turns/list' ? { kind: 'result', value: { data: [], nextCursor: null } } : undefined;
  const start = server.requests.length;
  expect(await provider.reconcileIdleSession('root')).toBe(true);
  expect(provider.canReleaseSession('root')).toBe(true);
  expect((await session.runtimeInfo()).childSessions?.map(c => c.nativeSessionId)).toContain('retry-child');
  expect(server.requests.slice(start).some(r => r.params.includeTurns === true || r.method === 'thread/resume')).toBe(false);
  expect(server.requests.slice(start).filter(r => r.method === 'thread/turns/list').map(r => r.params.limit)).toEqual([10]);
});

it('rejects stale native idle replies when activity intervenes', async () => {
  const { server, provider, iterator } = await harness();
  const blocked = deferred<RpcOverride | undefined>();
  server.requestHook = ({ method }) => method === 'thread/read' ? blocked.promise : undefined;
  const checking = provider.reconcileIdleSession('root');
  await expect.poll(() => server.requests.filter(r => r.method === 'thread/read').length).toBeGreaterThan(0);
  server.notify('turn/started', { threadId: 'root', turn: { id: 'new-turn', status: 'inProgress', items: [] } });
  await nextEvent(iterator, 'turn_started');
  blocked.resolve({ kind: 'result', value: { thread: { ...server.thread, status: { type: 'idle' } } } });
  expect(await checking).toBe(false);
  expect(provider.canReleaseSession('root')).toBe(false);
});


it('discards an idle check across native socket recovery', async () => {
  const { server, provider, session, iterator } = await harness();
  const blocked = deferred<RpcOverride | undefined>();
  let entered = false;
  server.requestHook = ({ method }) => {
    if (method !== 'thread/read') return undefined;
    entered = true; return blocked.promise;
  };
  const check = provider.reconcileIdleSession('root');
  await expect.poll(() => entered).toBe(true);
  server.requestHook = undefined;
  server.disconnectClients();
  expect(await check).toBe(false);
  blocked.resolve(undefined);
  await nextItem(iterator, 'timeline_replacement');
  await expect.poll(async () => (await session.runtimeInfo()).connection?.state).toBe('connected');
  expect(await provider.reconcileIdleSession('root')).toBe(true);
});

it.each([
  { kind: 'error', code: -32603, message: 'Temporarily unavailable' },
  { kind: 'result', value: { thread: { id: 'other', status: { type: 'idle' } } } },
  { kind: 'result', value: { thread: { id: 'root', status: { type: 'notLoaded' } } } },
  { kind: 'result', value: { thread: { id: 'root', status: { type: 'idle', activeFlags: ['waitingOnApproval'] } } } },
] satisfies RpcOverride[])('retains uncertain protection on unreadable or unsafe native metadata: %j', async reply => {
  const { server, provider } = await harness();
  server.requestHook = ({ method }) => method === 'thread/read' ? reply : undefined;
  expect(await provider.reconcileIdleSession('root')).toBe(false);
});

it('does not load full child history when background pagination is unavailable', async () => {
  const { server, provider } = await harness();
  server.children.set('legacy-child', { id: 'legacy-child', parentThreadId: 'root', status: { type: 'idle' }, canAcceptDirectInput: false, turns: [] });
  server.requestHook = ({ method, params }) => method === 'thread/read' && params.threadId === 'legacy-child'
    ? { kind: 'error', code: -32603, message: 'Temporarily unavailable' } : undefined;
  server.notify('item/completed', { threadId: 'root', turnId: 'turn', item: {
    id: 'legacy-spawn', type: 'collabAgentToolCall', tool: 'spawnAgent', receiverThreadIds: ['legacy-child'], status: 'completed',
  } });
  await expect.poll(() => server.requests.some(r => r.params.threadId === 'legacy-child')).toBe(true);
  await new Promise(resolve => setTimeout(resolve, 30));
  server.requestHook = undefined;
  const start = server.requests.length;
  expect(await provider.reconcileIdleSession('root')).toBe(false);
  expect(provider.canReleaseSession('root')).toBe(false);
  expect(server.requests.slice(start).some(r => r.params.includeTurns === true)).toBe(false);
});


it.each(['normal', 'ancestor', 'malformed', 'parentage'] as const)('defers nested activity references safely: %s', async scenario => {
  const { server, provider } = await harness();
  server.children.set('child', { id: 'child', parentThreadId: 'root', status: { type: 'idle' }, canAcceptDirectInput: false,
    turns: [{ id: 'child-turn', status: 'completed', items: [
      { id: 'activity', type: 'subAgentActivity', kind: 'interacted', agentThreadId: 'grandchild' },
      { id: 'foreign-activity', type: 'subAgentActivity', kind: 'completed', agentThreadId: 'foreign' },
      ...(scenario === 'ancestor' ? [{ id: 'ancestor-activity', type: 'subAgentActivity', kind: 'interacted', agentThreadId: 'root' }] : []),
    ] }] });
  server.children.set('grandchild', { id: 'grandchild', parentThreadId: 'child', status: { type: 'active', activeFlags: [] }, canAcceptDirectInput: false, turns: [] });
  server.children.set('foreign', { id: 'foreign', source: 'cli', status: { type: 'idle' }, canAcceptDirectInput: true, turns: [] });
  server.requestHook = ({ method, params }) => method === 'thread/read' && params.threadId === 'child'
    ? { kind: 'error', code: -32603, message: 'Temporarily unavailable' } : undefined;
  server.notify('item/completed', { threadId: 'root', turnId: 'turn', item: {
    id: 'spawn-child', type: 'collabAgentToolCall', tool: 'spawnAgent', receiverThreadIds: ['child'], status: 'completed',
  } });
  await expect.poll(() => server.requests.some(r => r.params.threadId === 'child')).toBe(true);
  await new Promise(resolve => setTimeout(resolve, 30));
  server.requestHook = ({ method, params }) => method === 'thread/turns/list'
    ? { kind: 'result', value: { data: [...(server.children.get(String(params.threadId))?.turns ?? [])].reverse(), nextCursor: null } } : undefined;
  const start = server.requests.length;
  expect(await provider.reconcileIdleSession('root')).toBe(false);
  expect(provider.canReleaseSession('root')).toBe(false);
  expect(server.requests.slice(start).some(r => r.params.threadId === 'grandchild' || r.params.threadId === 'foreign')).toBe(false);
  const normalHook = server.requestHook;
  if (scenario === 'malformed') {
    server.requestHook = context => context.method === 'thread/read' && context.params.threadId === 'grandchild'
      ? { kind: 'result', value: { thread: { id: 'grandchild' } } } : normalHook?.(context);
    expect(await provider.reconcileIdleSession('root')).toBe(false);
    server.requestHook = normalHook;
    // The failed candidate rotates behind the foreign reference.
    expect(await provider.reconcileIdleSession('root')).toBe(false);
  }
  if (scenario === 'parentage') {
    const blocked = deferred<RpcOverride | undefined>();
    let entered = false;
    server.requestHook = context => {
      if (context.method !== 'thread/read' || context.params.threadId !== 'grandchild') return normalHook?.(context);
      entered = true; return blocked.promise;
    };
    const checking = provider.reconcileIdleSession('root');
    await expect.poll(() => entered).toBe(true);
    server.notify('thread/started', { thread: server.children.get('grandchild') });
    await new Promise(resolve => setTimeout(resolve, 30));
    blocked.resolve({ kind: 'result', value: { thread: { id: 'grandchild', source: 'cli', status: { type: 'idle' } } } });
    expect(await checking).toBe(false);
    server.requestHook = normalHook;
    expect(await provider.reconcileIdleSession('root')).toBe(false);
  }
  expect(await provider.reconcileIdleSession('root')).toBe(false);
  server.children.get('grandchild')!.status = { type: 'idle' };
  server.notify('turn/completed', { threadId: 'grandchild', turn: { id: 'grandchild-turn', status: 'completed', items: [] } });
  await new Promise(resolve => setTimeout(resolve, 30));
  expect(await provider.reconcileIdleSession('root')).toBe(true);
  expect(provider.canReleaseSession('root')).toBe(true);
});

it('restores failed turn detail once per replacement and never promotes an older failure to current state', async () => {
  const { server, session, iterator } = await harness();
  server.thread.status = { type: 'systemError' };
  server.thread.turns = [{ id: 'failed', status: 'failed', error: { message: 'Native failure detail' }, completedAt: 2, items: [] }];
  for (let attempt = 0; attempt < 2; attempt++) {
    server.disconnectClients();
    const replacement = await nextItem(iterator, 'timeline_replacement');
    expect(replacement).toMatchObject({ type: 'timeline_replacement', observations: [
      { sourceKey: 'turn:failed:error', event: { type: 'timeline', turnId: 'failed', item: { type: 'error', message: 'Native failure detail' } } },
    ] });
    if (replacement.type !== 'timeline_replacement') throw new Error('Expected replacement');
    expect(replacement.observations).toHaveLength(1);
    await expect.poll(async () => (await session.runtimeInfo()).connection?.state).toBe('connected');
    expect(await session.runtimeInfo()).toMatchObject({ status: 'failed', failure: { message: 'Native failure detail', turnId: 'failed' } });
  }
  server.thread.turns.push({ id: 'newer', status: 'completed', items: [] });
  server.disconnectClients();
  await nextItem(iterator, 'timeline_replacement');
  await expect.poll(async () => (await session.runtimeInfo()).connection?.state).toBe('connected');
  expect((await session.runtimeInfo()).status).toBe('failed');
  expect((await session.runtimeInfo()).failure).toBeUndefined();
});

it('keeps child tasks and follow-up messages through Unix transport recovery without duplicating them', async () => {
  const { server, provider, session } = await harness({ initialDelayMs: 150, maximumDelayMs: 150 });
  const task = { type: 'agentCommunication', id: 'amsg-task', sender: '/root', recipient: '/root/review', text: 'Review the change.' };
  const reply = { type: 'agentMessage', id: 'reply', text: 'Reviewed.' };
  server.children.set('child', { id: 'child', parentThreadId: 'root', status: { type: 'idle' }, canAcceptDirectInput: false,
    turns: [{ id: 'child-turn', status: 'completed', items: [task, reply] }] });
  const spawn = { type: 'collabAgentToolCall', id: 'spawn', tool: 'spawnAgent', receiverThreadIds: ['child'], status: 'completed' };
  server.thread.turns = [{ id: 'turn', items: [spawn] }];
  server.notify('item/completed', { threadId: 'root', turnId: 'turn', item: spawn });
  await expect.poll(async () => (await session.runtimeInfo()).childSessions?.length).toBe(1);
  const child = await provider.openChildSession('root', 'child'); sessions.push(child);
  const manager = await AgentManager.attach({ agentId: 'observed-child', provider: provider.descriptor, session: child, epoch: 'initial' });
  const output: string[] = [];
  const wire = createSessionWire(manager, json => output.push(json));
  managerCleanups.push(async () => { wire.close(); await manager.close(); });
  await manager.ready;
  await wire.receive(JSON.stringify({ protocolVersion: '1.8.0', type: 'negotiate' }));
  const read = async () => {
    await wire.receive(JSON.stringify({ protocolVersion: '1.8.0', type: 'timeline_request', payload: {
      agentId: 'observed-child', requestId: 'history', direction: 'tail', limit: 100,
    } }));
    const decoded = decodeServerMessage(output.at(-1)!);
    if (decoded.status !== 'ok' || decoded.value.type !== 'timeline_page') throw new Error('Expected decoded history');
    return decoded.value.payload.entries.map(entry => entry.item);
  };
  expect(await read()).toEqual([
    { type: 'agent_communication', messageId: 'amsg-task', sender: '/root', recipient: '/root/review', text: 'Review the change.' },
    { type: 'assistant_message', messageId: 'reply', text: 'Reviewed.' },
  ]);
  const followup = { ...task, id: 'amsg-followup', text: 'Check the tests too.' };
  server.children.get('child')!.turns.push({ id: 'followup', status: 'completed', items: [followup] });
  server.notify('item/completed', { threadId: 'child', turnId: 'followup', item: followup });
  server.notify('item/completed', { threadId: 'child', turnId: 'followup', item: followup });
  await expect.poll(async () => (await read()).length).toBe(3);
  const before = await read();
  server.disconnectClients();
  await expect.poll(async () => (await child.runtimeInfo()).connection?.state).toBe('reconnecting');
  await expect.poll(async () => (await child.runtimeInfo()).connection?.state).toBe('connected');
  expect(await read()).toEqual(before);
});

it('rediscovers an idle terminal on Unix reconnect and clears it after a daemon loses it without inventing an exit', async () => {
  const { server, session, iterator } = await harness({ initialDelayMs: 1, maximumDelayMs: 1 });
  const data = [{ itemId: 'cmd', processId: '1', command: 'sleep 20' }];
  server.requestHook = ({ method }) => method === 'thread/backgroundTerminals/list' ? { kind: 'result', value: { data } } : undefined;
  server.disconnectClients();
  await nextItem(iterator, 'timeline_replacement');
  await expect.poll(async () => (await session.runtimeInfo()).backgroundTasks).toMatchObject([{ title: 'sleep 20', status: 'running' }]);
  data.length = 0;
  server.disconnectClients();
  await nextItem(iterator, 'timeline_replacement');
  await expect.poll(async () => (await session.runtimeInfo()).backgroundTasks).toBeUndefined();
});

it('rejoins a loaded terminal without resetting its configuration on a new shared attachment', async () => {
  const { server, provider, session } = await harness();
  const handle = (await session.runtimeInfo()).persistence!;
  await session.dispose();
  const data = [{ itemId: 'command', processId: '7', command: 'sleep 60' }];
  server.requestHook = ({ method, params }) => {
    if (method === 'thread/resume' && params.config) data.length = 0;
    if (method === 'thread/backgroundTerminals/list') return { kind: 'result', value: { data } };
    return undefined;
  };
  const reopened = await provider.resumeSession(handle);
  sessions.push(reopened);
  expect((await reopened.runtimeInfo()).backgroundTasks).toMatchObject([{ title: 'sleep 60', status: 'running' }]);
});
