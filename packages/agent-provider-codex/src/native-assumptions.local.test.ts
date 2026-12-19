import { spawn, execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { describe, expect, it } from 'vitest';
import { AgentSessionInUseError, readUnknownNativeEvent, type AgentSession, type ProviderObservation } from '@orchardworks/agent-provider-sdk';
import { followSession } from '@orchardworks/agent-provider-sdk/conformance';

import { codexBehaviour } from './behaviour.js';
import { CodexAppServerProvider } from './provider.js';
import { recording, recordingNames } from './recordings.js';
import { call, message, pause, shell, startResponsesFixture } from './test-utils/native-responses-fixture.js';

/**
 * The native assumption checks of Codex (step B5, section 4.4 of `docs/superpowers/specs/2026-11-21-requirements-vs-external-dependencies.md`):
 * what the adapter declares (`behaviour.ts`) and what its recordings record, re-verified against the installed CLI, which updates itself.
 * Run nightly or by hand with `pnpm test:native:codex`, which also runs the recorder against the committed recordings. A difference fails
 * loudly and names the declared field it contradicts. Every check runs `codex app-server` against a scripted Responses API in a temporary
 * CODEX_HOME: nothing signs in, and no thread of the person's own Codex is touched.
 */
const executable = process.env.BORGEE_CODEX_TEST_EXECUTABLE ?? 'codex';
const declared = codexBehaviour('shared');
const installed = /codex-cli\s+(\d+\.\d+\.\d+)/.exec(execFileSync(executable, ['--version'], { encoding: 'utf8', timeout: 5000 }))?.[1];
const INPUT_ID = '0b6f8f60-5d2e-4c5a-9a33-3e8d1c4b7a21';

async function opened(session: AgentSession) {
  const seen = followSession(session);
  await seen.boundary();
  return seen;
}
const turnEnded = (seen: ReturnType<typeof followSession>) => seen.until(() => seen.liveEvents().some(event => event.type === 'turn_completed' || event.type === 'turn_failed'), 'the end of the turn', 30_000);

/** The raw answers of a `codex app-server` process to requests about a thread, as JSON-RPC carries them: the error, or `answered`. */
async function rawAnswers(env: Record<string, string>, requests: Array<[method: string, params: unknown]>): Promise<Array<{ code?: unknown; message?: unknown; data?: unknown } | 'answered'>> {
  const child = spawn(executable, ['app-server'], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'ignore'] });
  const lines = createInterface({ input: child.stdout! });
  const answers = new Map<number, (value: { result?: unknown; error?: { code?: unknown; message?: unknown; data?: unknown } }) => void>();
  lines.on('line', line => { try { const value = JSON.parse(line) as { id?: number }; if (typeof value.id === 'number') answers.get(value.id)?.(value); } catch { /* Not an answer. */ } });
  let next = 0;
  const request = (method: string, params: unknown) => new Promise<{ result?: unknown; error?: { code?: unknown; message?: unknown; data?: unknown } }>(resolve => {
    const id = ++next; answers.set(id, resolve); child.stdin!.write(`${JSON.stringify({ id, method, params })}\n`);
  });
  try {
    await request('initialize', { clientInfo: { name: 'arc_native_check', title: 'Agent Remote Control native check', version: '0.0.0' }, capabilities: { experimentalApi: true } });
    child.stdin!.write(`${JSON.stringify({ method: 'initialized', params: {} })}\n`);
    const answers = [];
    for (const [method, params] of requests) { const answer = await request(method, params); answers.push(answer.error ?? 'answered' as const); }
    return answers;
  } finally { child.kill('SIGTERM'); }
}

describe(`the installed Codex CLI (${installed ?? 'no version'}) against the declaration and the recordings`, () => {
  it('is the version the declaration was verified on (verifiedVersion)', () => {
    expect(installed, `verifiedVersion ${declared.verifiedVersion}: the installed CLI is codex ${installed}. Run these checks against it and update verifiedVersion in behaviour.ts`).toBe(declared.verifiedVersion);
  });

  it('made the recordings (their cli header)', () => {
    const others = recordingNames().flatMap(name => recording(name).cli?.version === installed ? [] : [`${name} (${recording(name).cli?.version ?? 'none'})`]);
    expect(others, `recordings made with another Codex than the installed ${installed}: record them again with RECORD_JOURNAL_FIXTURES=1 pnpm test:native:codex, then review the diff and the golden rows`).toEqual([]);
  });

  it("refuses a second process on a thread another process holds, typed writer_elsewhere, in the words the adapter matches (concurrency.probe 'lock_file', failures.inUse)", async () => {
    const f = await startResponsesFixture([message('m1', 'HELD')]);
    const holder = new CodexAppServerProvider({ executable, env: f.env, requestTimeoutMs: 20_000 });
    const session = await holder.createSession({ sessionId: 'holder', cwd: f.cwd, model: 'mock-model' });
    try {
      const seen = await opened(session);
      await session.sendMessage('Hold this thread');
      await turnEnded(seen);
      const handle = (await session.runtimeInfo()).persistence!;
      // The words and code Codex answers with: the adapter matches them, and would match a structured code if Codex gave one.
      const [raw] = await rawAnswers(f.env, [['thread/resume', { threadId: handle.sessionId, excludeTurns: true }]]);
      expect(raw, 'concurrency.probe lock_file: a second app-server resumed a thread another one holds').not.toBe('answered');
      expect(raw).toMatchObject({ code: -32600, message: `thread ${handle.sessionId} already has an active writer` });
      expect(raw === 'answered' ? undefined : raw!.data, 'Codex now gives the refusal a structured code: match it instead of the words (session.ts)').toBeUndefined();
      const second = new CodexAppServerProvider({ executable, env: f.env, requestTimeoutMs: 20_000 });
      const refused = await second.resumeSession(handle).then(async resumed => { await resumed.dispose(); return undefined; }, (error: unknown) => error);
      expect(refused, 'failures.inUse writer_elsewhere').toBeInstanceOf(AgentSessionInUseError);
      expect(refused).toMatchObject({ reason: 'writer_elsewhere' });
    } finally { await session.dispose(); await f.close(); }
  }, 90_000);

  it('refuses a steer when no turn runs in the words the adapter matches (session.ts)', async () => {
    const f = await startResponsesFixture([message('m1', 'DONE')]);
    const provider = new CodexAppServerProvider({ executable, env: f.env, requestTimeoutMs: 20_000 });
    const session = await provider.createSession({ sessionId: 'steer', cwd: f.cwd, model: 'mock-model' });
    try {
      const seen = await opened(session);
      await session.sendMessage('Finish');
      await turnEnded(seen);
      const threadId = (await session.runtimeInfo()).persistence!.sessionId;
      await session.dispose(); await seen.done;
      const [, steer] = await rawAnswers(f.env, [['thread/resume', { threadId, excludeTurns: true }],
        ['turn/steer', { threadId, expectedTurnId: 'no-such-turn', clientUserMessageId: INPUT_ID, input: [{ type: 'text', text: 'Also', text_elements: [] }] }]]);
      expect(steer, 'the refusal of a steer without a running turn').toMatchObject({ message: 'no active turn to steer' });
    } finally { await f.close(); }
  }, 90_000);

  it("keeps the client's input id as the user message's clientId, live and when read again (input.identity 'echoes_client_id')", async () => {
    const f = await startResponsesFixture((request, index) => index === 0 ? shell('c1', 'printf NATIVE_OK') : message('m1', 'DONE'));
    const diagnostics: string[] = [];
    const provider = new CodexAppServerProvider({ executable, env: f.env, requestTimeoutMs: 20_000, onDiagnostic: line => diagnostics.push(line) });
    try {
      const session = await provider.createSession({ sessionId: 'identity', cwd: f.cwd, model: 'mock-model' });
      const seen = await opened(session);
      await session.sendMessage('Run it', { inputId: INPUT_ID });
      await turnEnded(seen);
      const handle = (await session.runtimeInfo()).persistence!;
      await session.dispose(); await seen.done;
      const again = await provider.resumeSession(handle);
      const reread = await opened(again);
      await again.dispose(); await reread.done;
      const ids = (observations: ProviderObservation[]) => observations.flatMap(({ event }) => event.type === 'timeline' && event.item.type === 'user_message' ? [event.item.clientMessageId] : []);
      expect(ids(seen.journal()), 'input.identity live').toContain(INPUT_ID);
      expect(ids(reread.history()), 'input.identity on a reread').toContain(INPUT_ID);
      // A normal turn with a command sends nothing the adapter does not know (gap 10): a new notification shows here first.
      expect(diagnostics.flatMap(line => { const unknown = readUnknownNativeEvent(line); return unknown ? [`${unknown.delivery} ${unknown.kind}`] : []; }), 'events of a kind the adapter does not know').toEqual([]);
    } finally { await f.close(); }
  }, 90_000);
  it("reads a thread's timeline from the app-server without resuming it, equal to what the resumed session reread shows (followNativeTimeline)", async () => {
    const f = await startResponsesFixture((request, index) => index === 0 ? shell('c1', 'printf NATIVE_OK') : message('m1', 'DONE'));
    const provider = new CodexAppServerProvider({ executable, env: f.env, requestTimeoutMs: 20_000 });
    const methods: string[] = [];
    // A reader with a process of its own, which names every request it sends to the app-server.
    const reader = new CodexAppServerProvider({ env: f.env, requestTimeoutMs: 20_000, spawn: ({ cwd }) => {
      const child = spawn(executable, ['app-server'], { cwd, env: { ...process.env, ...f.env }, stdio: ['pipe', 'pipe', 'pipe'] });
      const write = child.stdin.write.bind(child.stdin);
      child.stdin.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
        for (const line of String(chunk).split('\n')) { try { const method = (JSON.parse(line) as { method?: unknown }).method; if (typeof method === 'string') methods.push(method); } catch { /* Not a request. */ } }
        return (write as (...args: unknown[]) => boolean)(chunk, ...rest);
      }) as typeof child.stdin.write;
      return child;
    } });
    try {
      const session = await provider.createSession({ sessionId: 'timeline', cwd: f.cwd, model: 'mock-model' });
      const seen = await opened(session);
      await session.sendMessage('Run it', { inputId: INPUT_ID });
      await turnEnded(seen);
      const handle = (await session.runtimeInfo()).persistence!;
      await session.dispose(); await seen.done;
      const again = await provider.resumeSession(handle);
      const rereadSeen = await opened(again);
      await again.dispose(); await rereadSeen.done;
      const followed = await reader.followNativeTimeline(handle.sessionId, { fromStart: true });
      const withoutTime = (observations: ProviderObservation[]) => observations.map(({ occurredAt: _occurredAt, ...rest }) => rest);
      expect(followed.more, 'a short thread is one page').toBeUndefined();
      expect(followed.observations.length).toBeGreaterThan(0);
      expect(withoutTime(followed.observations), 'followNativeTimeline against the reread').toEqual(withoutTime(rereadSeen.history()));
      expect(methods.filter(method => /^(thread\/(resume|start|fork)|turn\/)/.test(method)), 'a timeline read resumes nothing and starts no turn').toEqual([]);
      expect(methods, 'the read asks the app-server for the thread and its turns').toContain('thread/turns/list');
    } finally { await f.close(); }
  }, 90_000);
});

it('lists a yielded command before turn end and matches its original failed exit after a second turn', async () => {
  const f = await startResponsesFixture([
    call('foreground', 'exec_command', { cmd: 'sleep 0.3', login: false, yield_time_ms: 2500 }),
    call('background', 'exec_command', { cmd: 'sleep 3; exit 7', login: false, yield_time_ms: 100 }),
    [pause(500), ...message('m1', 'Launched')],
    message('m2', 'Next'),
  ]);
  const provider = new CodexAppServerProvider({ executable, env: f.env, requestTimeoutMs: 20_000 });
  const session = await provider.createSession({ sessionId: 'background', cwd: f.cwd, model: 'mock-model' });
  try {
    const seen = await opened(session);
    await session.sendMessage('Run both');
    await turnEnded(seen);
    const tasks = () => seen.liveEvents().flatMap(event => event.type === 'runtime_updated' ? event.runtimeInfo.backgroundTasks ?? [] : []);
    expect(tasks().some(task => task.title === 'sleep 0.3')).toBe(false);
    const running = seen.liveEvents().slice(0, seen.liveEvents().findIndex(event => event.type === 'turn_completed'))
      .find(event => event.type === 'runtime_updated' && event.runtimeInfo.backgroundTasks?.length);
    expect(running).toMatchObject({ runtimeInfo: { status: 'running', backgroundTasks: [{ status: 'running', title: 'sleep 3; exit 7' }] } });
    expect((await session.nativeEvidence!.inspectReadiness()).activeChildren).toBe(1);
    await session.sendMessage('Another turn');
    await seen.until(() => tasks().some(task => task.status === 'failed'), 'original terminal exit', 10_000);
    expect((await session.runtimeInfo()).backgroundTasks).toMatchObject([{ id: tasks()[0]!.id, status: 'failed' }]);
    expect((await session.nativeEvidence!.inspectReadiness()).activeChildren).toBe(0);
  } finally { await session.dispose(); await f.close(); }
}, 30_000);
