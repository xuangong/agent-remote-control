// Fresh native process for each attach. Observe the actual resume response before allowing a turn.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createCodexHostRegistration } from '../../packages/agent-controller/dist/codex.js';
import { message, startResponsesFixture } from '../../packages/agent-provider-codex/src/test-utils/native-responses-fixture.ts';
import { codexBusinessSource } from '../lib/codex-business-source.mjs';

export const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export async function nativeProbe(t, machine, baseline) {
  const fixture = await startResponsesFixture((request, i) => {
    const token = JSON.stringify(request.input.at(-1)).match(/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}/g)?.at(-1);
    return message('reply-' + i, token ?? 'seed');
  }, { approvalPolicy: 'never', sandboxMode: 'read-only' });
  t.after(() => fixture.close());
  const env = { HOME: fixture.cwd, PATH: process.env.PATH, ...fixture.env };
  let handle, provider, policy, session, prefix;
  async function attach(source) {
    const { CodexAppServerProvider } = await import(join(source, 'packages/agent-provider-codex/dist/index.js'));
    policy = undefined;
    provider = new CodexAppServerProvider({ env, requestTimeoutMs: 9000, userSkills: false, spawn() {
      const child = spawn('codex', ['app-server'], { cwd: fixture.cwd, env, stdio: 'pipe' });
      createInterface({ input: child.stdout }).on('line', line => {
        const { result } = JSON.parse(line);
        if (result?.sandbox && result.thread) policy = result;
      });
      return child;
    } });
    session = handle ? await provider.resumeSession(handle)
      : await provider.createSession({ sessionId: 'probe', cwd: fixture.cwd, access: 'read_only' });
    const info = await session.runtimeInfo();
    if (handle) assert.equal(info.persistence.sessionId, handle.sessionId);
    handle = info.persistence;
    assert.equal(policy?.thread.id, handle.sessionId);
    const sandbox = info.settings.find(s => s.id === 'sandbox');
    assert.equal(sandbox.value, 'readOnly');
    assert.equal(sandbox.mutable, false);
    assert.equal(policy.approvalPolicy, 'never');
    assert.equal(policy.sandbox.networkAccess, false);
    return { provider: 'codex', sessionId: handle.sessionId, sandbox: sandbox.value, mutable: sandbox.mutable,
      approval: policy.approvalPolicy, networkBlocked: policy.sandbox.networkAccess === false, sockets: [] };
  }
  async function close() {
    await session?.dispose();
    await provider?.dispose?.();
    session = provider = undefined;
  }
  t.after(close);
  async function send({ challenge }) {
    const stream = session.observe();
    await session.sendMessage(challenge);
    for await (const event of stream) {
      if (event.type !== 'observation') continue;
      if (event.event.type === 'turn_completed') return;
      assert.ok(!['turn_failed', 'turn_canceled'].includes(event.event.type));
    }
    throw Error('turn-interrupted');
  }
  async function history() {
    const page = await provider.readSessionHistory(handle.sessionId, { limit: 10 });
    return page.entries.reverse();
  }
  async function seed() {
    await attach(baseline);
    await send({ challenge: 'seed' });
    prefix = (await history()).map(row => hash([row.id, row.turnId, row.role, row.text]));
    assert.equal(prefix.length, 2);
    await close();
    const seed = { handle, prefix };
    handle = undefined;
    return seed;
  }
  const initial = await seed(), final = await seed();
  ({ handle, prefix } = initial);
  return {
    thread: initial.handle.sessionId,
    session: stage => hash([(stage === 'final' ? final : initial).handle.sessionId]),
    async registration() {
      return createCodexHostRegistration({ env, restrictedNative: true, codexHome: fixture.home, userSkills: false,
        workspaces: [{ id: fixture.cwd, path: fixture.cwd, name: 'drill' }], referenceDirectory: join(machine.stateDir, 'refs') });
    },
    async compatible() {
      await attach(baseline);
      assert.deepEqual((await history()).slice(0, prefix.length).map(row => hash([row.id, row.turnId, row.role, row.text])), prefix);
      await close();
      return hash([handle.sessionId, prefix]);
    },
    async collect(request, signal, approval, { call, ports }, queue) {
      try {
        ({ handle, prefix } = request.stage === 'final' ? final : initial);
        const runtime = await attach(machine.reverted ? baseline : process.cwd());
        const tasks = async () => (await call('teams')).teams;
        const source = codexBusinessSource({ sessionId: handle.sessionId, historyPrefix: prefix, allowedSockets: [],
          ports: { history, queue, tasks, send,
            resume: async () => ({ ...runtime, mode: 'live', resumed: true, revision: (await ports.read(request.host)).live.revision }),
            async dispatch({ operationId, challenge }) {
              await close();
              const source = { hostId: machine.id, providerId: 'codex', nativeSessionId: handle.sessionId, title: 'Release' };
              const task = await call('teams/create', { source, operationId, bot: { name: 'Drill', mission: challenge } });
              const deadline = Date.now() + 9000;
              while (Date.now() < deadline) {
                signal.throwIfAborted();
                const row = (await tasks()).find(row => row.id === task.id);
                if (row?.task.result) return task;
                await sleep(100);
              }
              throw Error('team-timeout');
            },
          } });
        return await source(request, signal, approval);
      } finally { await close(); }
    },
  };
}
