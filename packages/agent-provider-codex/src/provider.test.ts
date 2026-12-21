import { describe, expect, it } from 'vitest';

import { validateAgentSessionCapabilities } from '@orchardworks/agent-provider-sdk/testing';
import { AgentManager } from '@orchardworks/agent-session-runtime';
import type { AgentManagerEvent } from '@orchardworks/agent-session-runtime';
import { CodexAppServerProvider } from './provider.js';
import { createScriptedAppServer } from './test-utils/scripted-app-server.js';

describe('CodexAppServerProvider contract', () => {
  it.each(['create', 'resume'] as const)('enables native Default questions on %s without overriding permissions or mode', async (operation) => {
    const appServer = createScriptedAppServer({
      'collaborationMode/list': () => ({ data: [{ mode: 'plan' }, { mode: 'default' }] }),
      'thread/start': () => ({ thread: { id: 'thread-question' }, model: 'gpt-5.4' }),
      'thread/resume': () => ({ thread: { id: 'thread-question' }, model: 'gpt-5.4' }),
      'thread/read': () => ({ thread: { id: 'thread-question', turns: [] } }),
      'turn/start': () => ({ turn: { id: 'turn-question' } }),
    });
    const provider = new CodexAppServerProvider({ spawn: () => appServer.child });
    const session = operation === 'create'
      ? await provider.createSession({ sessionId: 'local', planning: false })
      : await provider.resumeSession({ providerId: 'codex', sessionId: 'thread-question', opaque: '{}' });
    try {
      const opening = appServer.requests.find(request => request.method === (operation === 'create' ? 'thread/start' : 'thread/resume'))!;
      expect(opening.params).toEqual({
        ...(operation === 'create' ? { experimentalRawEvents: true } : { threadId: 'thread-question', excludeTurns: true }),
        config: { 'features.default_mode_request_user_input': true },
      });
      await session.sendMessage('Ask a question');
      expect(appServer.requests.find(request => request.method === 'turn/start')?.params).toMatchObject({
        collaborationMode: { mode: 'default' },
      });
    } finally { await session.dispose(); }
  });

  it.each(['thread/start', 'thread/resume'])('surfaces native question configuration rejection from %s without retrying silently', async method => {
    const appServer = createScriptedAppServer({
      [method]: () => { throw new Error('Default question feature is unavailable'); },
    });
    const provider = new CodexAppServerProvider({ spawn: () => appServer.child });
    const opening = method === 'thread/start' ? provider.createSession({ sessionId: 'local' })
      : provider.resumeSession({ providerId: 'codex', sessionId: 'thread', opaque: '{}' });
    await expect(opening).rejects.toThrow('Default question feature is unavailable');
    expect(appServer.requests.filter(request => request.method === method)).toHaveLength(1);
    expect(appServer.child.killed).toBe(true);
  });

  it('creates a usable session and exposes a resumable runtime handle', async () => {
    const appServer = createScriptedAppServer({
      'thread/start': () => ({ thread: { id: 'thread-1' }, model: 'gpt-5.4', cwd: '/workspace' }),
      'turn/start': () => ({ turn: { id: 'turn-1' } }),
    });
    const provider = new CodexAppServerProvider({ spawn: () => appServer.child });

    expect(provider.descriptor).toEqual({ providerId: 'codex', displayName: 'Codex', sessionExtensions: { instructions: true, tools: true, toolNamespaces: 'creation' }, sessionAccess: { readOnly: true }, sessionHostAccess: true, sessionGoals: { native: true, origins: ['user', 'automatic'] }, behaviour: expect.any(Object) });
    const session = await provider.createSession({ sessionId: 'local', cwd: '/workspace' });
    validateAgentSessionCapabilities(session);
    const iterator = session.observe()[Symbol.asyncIterator]();
    await expect(iterator.next()).resolves.toEqual({
      value: { type: 'history_boundary' }, done: false,
    });
    await session.sendMessage('Hello');

    expect(appServer.requests.map((request) => request.method)).toEqual([
      'initialize', 'model/list', 'configRequirements/read', 'collaborationMode/list', 'thread/start', 'thread/read', 'turn/start',
    ]);
    // Reading the full history saves the new thread before its first turn.
    expect(appServer.requests[5]!.params).toEqual({ threadId: 'thread-1', includeTurns: true });
    await expect(session.runtimeInfo()).resolves.toMatchObject({
      providerId: 'codex', sessionId: 'thread-1', status: 'running',
      persistence: { providerId: 'codex', sessionId: 'thread-1' },
    });
    expect(session.capabilities.readResource).toBe(true);
    await expect(session.readResource!('/workspace/arbitrary.png')).resolves.toMatchObject({ status: 'unavailable' });
    await session.dispose();
  });

  it('resumes through thread/resume and thread/read before exposing history', async () => {
    const appServer = createScriptedAppServer({
      'thread/resume': () => ({ thread: { id: 'thread-1' }, model: 'gpt-5.4', cwd: '/workspace', sandbox: { type: 'readOnly', networkAccess: false } }),
      'thread/read': () => ({ thread: { id: 'thread-1', turns: [] } }),
    });
    const provider = new CodexAppServerProvider({ spawn: () => appServer.child });
    const session = await provider.resumeSession({
      providerId: 'codex', sessionId: 'thread-1', opaque: '{"cwd":"/workspace"}',
    });
    expect((await session.runtimeInfo()).settings?.find(({ id }) => id === 'sandbox')?.value).toBe('readOnly');

    expect(appServer.requests.map((request) => request.method)).toEqual([
      'initialize', 'model/list', 'configRequirements/read', 'collaborationMode/list', 'thread/resume', 'thread/turns/list', 'thread/read', 'thread/backgroundTerminals/list', 'thread/goal/get',
    ]);
    const iterator = session.observe()[Symbol.asyncIterator]();
    await expect(iterator.next()).resolves.toMatchObject({ value: { type: 'history_boundary' } });
    await session.dispose();
  });

  it('starts configured plan sessions with the app-server plan collaboration mode', async () => {
    const appServer = createScriptedAppServer({
      'collaborationMode/list': () => ({ data: [{ mode: 'plan' }, { mode: 'default' }] }),
      'thread/start': () => ({ thread: { id: 'thread-plan' }, model: 'gpt-5.4', cwd: '/workspace' }),
      'turn/start': () => ({ turn: { id: 'turn-plan' } }),
    });
    const options = { spawn: () => appServer.child, collaborationMode: 'plan' as const };
    const provider = new CodexAppServerProvider(options);
    const session = await provider.createSession({ sessionId: 'local', cwd: '/workspace' });

    await session.sendMessage('Ask a question');

    expect(appServer.requests.find((request) => request.method === 'turn/start')?.params).toMatchObject({
      collaborationMode: {
        mode: 'plan',
        settings: { model: 'gpt-5.4' },
      },
    });
    await session.dispose();
  });

  it('reports an unexpected app-server exit as observation unavailability without inventing a turn failure', async () => {
    const appServer = createScriptedAppServer({
      'thread/start': () => ({ thread: { id: 'thread-exit' }, model: 'gpt-5.4', cwd: '/workspace' }),
    });
    const provider = new CodexAppServerProvider({ spawn: () => appServer.child });
    const manager = await AgentManager.create({
      agentId: 'agent-codex-exit',
      adapter: provider,
      config: { sessionId: 'local', cwd: '/workspace' },
      epoch: 'epoch-codex-exit',
      clock: () => new Date('2026-09-02T00:00:00.000Z'),
    });
    const events: AgentManagerEvent[] = [];
    manager.subscribe((event) => events.push(event));

    try {
      appServer.child.stdout.write(`${JSON.stringify({
        method: 'item/agentMessage/delta',
        params: {
          threadId: 'thread-exit', turnId: 'turn-before-exit',
          itemId: 'message-before-exit', delta: 'Output before app-server exit.',
        },
      })}\n`);
      appServer.child.emitExit(17);

      expect(await settlesWithin(manager.settled)).toBe(true);
      expect(manager.snapshot()).toMatchObject({
        payload: {
          runtimeInfo: { connection: { state: 'unavailable', reason: 'Provider observation stream failed.' } },
        },
      });
      expect(events).toContainEqual(expect.objectContaining({
        type: 'agent_stream',
        event: expect.objectContaining({
          type: 'runtime_updated',
          runtimeInfo: expect.objectContaining({ connection: { state: 'unavailable', reason: 'Provider observation stream failed.' } }),
        }),
      }));
      expect(manager.fetchTimeline({
        requestId: 'tail-before-exit', agentId: 'agent-codex-exit', direction: 'tail', limit: 100,
      }).payload.entries).toContainEqual(expect.objectContaining({
        item: expect.objectContaining({
          type: 'assistant_message', text: 'Output before app-server exit.',
        }),
      }));
    } finally {
      await manager.close();
    }
  });
});

async function settlesWithin(settlement: Promise<void>): Promise<boolean> {
  return Promise.race([
    settlement.then(() => true),
    new Promise<false>((resolve) => setTimeout(() => resolve(false), 25)),
  ]);
}

it.each(['create', 'resume'] as const)('applies locally required sandbox and approval settings on %s', async operation => {
  const appServer = createScriptedAppServer({
    'thread/start': () => ({ thread: { id: 'restricted' } }),
    'thread/resume': () => ({ thread: { id: 'restricted' } }),
    'thread/read': () => ({ thread: { id: 'restricted', turns: [] } }),
  });
  const provider = new CodexAppServerProvider({ spawn: () => appServer.child, restrictedNative: true });
  const session = operation === 'create' ? await provider.createSession({ sessionId: 'local' })
    : await provider.resumeSession({ providerId: 'codex', sessionId: 'restricted', opaque: '{}' });
  try { expect(appServer.requests.find(request => request.method === (operation === 'create' ? 'thread/start' : 'thread/resume'))?.params)
    .toMatchObject({ sandbox: 'workspace-write', approvalPolicy: 'never' }); }
  finally { await session.dispose(); }
});


describe('a new session in YOLO', () => {
  const started = async (config: Parameters<CodexAppServerProvider['createSession']>[0], options: { restrictedNative?: boolean } = {}) => {
    const appServer = createScriptedAppServer({ 'thread/start': () => ({ thread: { id: 'fresh' } }), 'thread/read': () => ({ thread: { id: 'fresh', turns: [] } }) });
    const provider = new CodexAppServerProvider({ spawn: () => appServer.child, ...options });
    const session = await provider.createSession(config);
    try { return appServer.requests.find(request => request.method === 'thread/start')!.params as Record<string, unknown>; } finally { await session.dispose(); }
  };
  it('never asks and runs without a sandbox when YOLO is asked for', async () => {
    expect(await started({ sessionId: 'a', yolo: true })).toMatchObject({ sandbox: 'danger-full-access', approvalPolicy: 'never' });
  });
  it('keeps the native defaults otherwise', async () => {
    const params = await started({ sessionId: 'a' });
    expect(params).not.toHaveProperty('sandbox'); expect(params).not.toHaveProperty('approvalPolicy');
  });
  it('leaves a Host-restricted or read-only session as its policy sets it', async () => {
    expect(await started({ sessionId: 'a', yolo: true }, { restrictedNative: true })).toMatchObject({ sandbox: 'workspace-write', approvalPolicy: 'never' });
    expect(await started({ sessionId: 'a', yolo: true, access: 'read_only' })).toMatchObject({ sandbox: 'read-only' });
  });
});


it('classifies an unavailable shared socket without disclosing the socket path', async () => {
  const provider = new CodexAppServerProvider({ connectionMode: 'shared', socketPath: `/tmp/arc-missing-${process.pid}.sock`, requestTimeoutMs: 100 });
  await expect(provider.resumeSession({ providerId: 'codex', sessionId: 'native', opaque: '{}' }))
    .rejects.toMatchObject({ code: 'native_runtime_unavailable' });
});
