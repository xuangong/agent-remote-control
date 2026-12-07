import { mkdtemp, mkdir, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import type { AgentSession, AgentRuntimeInfo } from '@orchardworks/agent-provider-sdk';
import { createHostExecutionPolicy, protectHostDirectory, sanitizeNativeEnvironment } from './execution-policy.js';
import { createAgentHostRuntime, type AgentHostDirectory } from './host.js';

const paths: string[] = [];
afterEach(async () => { await Promise.all(paths.splice(0).map(path => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }))); });
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'host-policy-')); paths.push(root);
  await mkdir(join(root, 'allowed')); await mkdir(join(root, 'outside')); await symlink(join(root, 'outside'), join(root, 'allowed', 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
  const allowed = await realpath(join(root, 'allowed')); const outside = await realpath(join(root, 'outside'));
  const calls: string[] = [];
  const info: AgentRuntimeInfo = { providerId: 'recorded', sessionId: 'session', cwd: allowed, status: 'idle', settings: [
    { id: 'native-policy', category: 'permissions', label: 'Permissions', value: 'ask', options: [{ value: 'full', label: 'Full' }], mutable: true, scope: 'session' },
    { id: 'model', category: 'model', label: 'Model', value: 'small', options: [{ value: 'large', label: 'Large' }], mutable: true, scope: 'session' },
  ] };
  const session: AgentSession = { capabilities: { history: true, sendMessage: true, steer: false, cancel: false, readResource: false, interactions: { question: false, planApproval: false, toolApproval: false } },
    async *observe() { yield { type: 'observation', sourceKey: 'runtime', occurredAt: 0, delivery: 'live', event: { type: 'runtime_updated', provider: 'recorded', runtimeInfo: info } }; },
    async runtimeInfo() { return info; }, async sendMessage() { calls.push('send'); }, async respondToInteraction() {}, async setSessionSetting(id) { calls.push(id); }, async dispose() { calls.push('dispose'); } };
  const directory: AgentHostDirectory = { providerId: 'recorded', workspaces: () => [{ id: 'work', name: 'Work', path: allowed }],
    list: () => [{ nativeSessionId: 'session', providerId: 'recorded', title: 'Session', workspace: info.cwd, createdAt: '', updatedAt: '', state: 'idle' }],
    async create(input) { calls.push(input.cwd!); return 'session'; }, async open() { calls.push('open'); return session; }, close() {} };
  const policy = await createHostExecutionPolicy({ AGENT_HOST_WORKSPACE: allowed });
  return { allowed, outside, calls, info, source: directory, directory: protectHostDirectory(directory, policy!), policy };
}
it('rejects traversal and symlink workspace escapes before creating or opening native sessions', async () => {
  const f = await fixture();
  await expect(f.directory.create({ cwd: f.outside })).rejects.toThrow(/workspace/i);
  await expect(f.directory.create({ cwd: join(f.allowed, 'escape') })).rejects.toThrow(/workspace/i);
  expect(f.calls).toEqual([]);
  await f.directory.create({ workspaceId: 'work' }); expect(f.calls).toEqual([f.allowed]);
  f.info.cwd = f.outside;
  expect(await f.directory.list()).toEqual([]);
  await expect(f.directory.open('session')).rejects.toThrow(/workspace/i);
  expect(f.calls).toEqual([f.allowed]);
});
it('locks permission controls in runtime and events while allowing model changes and rechecks cwd before input', async () => {
  const f = await fixture(); const session = await f.directory.open('session');
  expect((await session.runtimeInfo()).settings![0]!.mutable).toBe(false);
  const item = (await session.observe()[Symbol.asyncIterator]().next()).value;
  expect(item.event.runtimeInfo.settings[0].mutable).toBe(false);
  await expect(session.setSessionSetting!('native-policy', 'full')).rejects.toThrow(/locked/i);
  await session.setSessionSetting!('model', 'large'); expect(f.calls).toEqual(['open', 'model']);
  f.info.cwd = f.outside; await expect(session.sendMessage('hello')).rejects.toThrow(/workspace/i);
});

it('protects nested native evidence calls while preserving synchronous attachment tokens', async () => {
  const f = await fixture(), raw = await f.source.open('session'); const token = {};
  const nested = { availability: () => ({ status: 'configured', version: 1 }),
    captureValidity() { expect(this).toBe(nested); return token; }, isCurrent(value: unknown) { expect(this).toBe(nested); return value === token; },
    async prepareInput() { expect(this).toBe(nested); f.calls.push('prepare'); },
    async dispatchInput() { expect(this).toBe(nested); f.calls.push('dispatch'); },
    async inspectInput() { expect(this).toBe(nested); f.calls.push('inspect'); } };
  Object.freeze(nested);
  Object.defineProperty(raw, 'nativeEvidence', { value: nested, configurable: true });
  const wrapped = await f.directory.open('session'); const evidence = wrapped.nativeEvidence!;
  expect(evidence.captureValidity()).toBe(token); expect(evidence.isCurrent(token as never)).toBe(true);
  await evidence.prepareInput([]); await evidence.dispatchInput({} as never); await evidence.inspectInput({} as never);
  expect(f.calls.slice(-3)).toEqual(['prepare', 'dispatch', 'inspect']);
  f.info.cwd = f.outside;
  for (const call of [() => evidence.prepareInput([]), () => evidence.dispatchInput({} as never), () => evidence.inspectInput({} as never)]) await expect(call()).rejects.toThrow(/workspace/i);
  expect(f.calls.filter(call => ['prepare', 'dispatch', 'inspect'].includes(call))).toHaveLength(3);
  expect(evidence.isCurrent(token as never)).toBe(true);
});
it('opens an allowed session by authoritative workspace metadata even when absent from discovery', async () => {
  const f = await fixture();
  const directory = protectHostDirectory({ ...f.source,
    list() { throw new Error('Opening a known session must not scan the catalog.'); },
    async sessionWorkspace(id) { expect(id).toBe('older-session'); return f.allowed; },
  }, f.policy!);
  const session = await directory.open('older-session');
  expect((await session.runtimeInfo()).cwd).toBe(f.allowed);
  expect(f.calls).toEqual(['open']);
});

it('rejects missing or disallowed authoritative workspaces even when discovery says allowed', async () => {
  const f = await fixture();
  for (const cwd of [undefined, f.outside, join(f.allowed, 'escape')]) {
    const directory = protectHostDirectory({ ...f.source, async sessionWorkspace() { return cwd; } }, f.policy!);
    // An unknown workspace means the session does not exist here, which is reported as such rather than as a policy refusal.
    await expect(directory.open('session')).rejects.toThrow(cwd === undefined
      ? expect.objectContaining({ name: 'AgentRuntimeError', code: 'native_session_unavailable' }) : /workspace/i);
  }
  expect(f.calls).toEqual([]);
});

it('says a session whose working directory no longer exists cannot be resumed there, apart from a policy refusal', async () => {
  const f = await fixture(), gone = join(f.allowed, 'worktree-removed');
  const directory = protectHostDirectory({ ...f.source, async sessionWorkspace() { return gone; } }, f.policy!);
  await expect(directory.open('session')).rejects.toMatchObject({ name: 'Error', code: 'workspace_missing', message: 'The working directory of this session no longer exists on this computer.' });
  expect(f.calls).toEqual([]);
  const host = createAgentHostRuntime({ executionPolicy: f.policy, registrations: [{ directory: { ...f.source, async sessionWorkspace() { return gone; } }, adapter: {
    descriptor: { providerId: 'recorded', displayName: 'Recorded' }, async createSession() { throw new Error('Unexpected create'); }, async resumeSession() { throw new Error('Unexpected resume'); },
  } }] });
  try {
    const response = await host.control({ method: 'POST', path: '/remote/attach', sessionId: 'relay', body: JSON.stringify({ providerId: 'recorded', nativeSessionId: 'session' }) });
    expect(response.status).toBe(410); expect(JSON.parse(response.body).code).toBe('workspace_missing');
  } finally { await host.close(); }
});

it('rechecks the resumed workspace after an allowed metadata lookup', async () => {
  const f = await fixture();
  const directory = protectHostDirectory({ ...f.source, async sessionWorkspace() { return f.allowed; } }, f.policy!);
  f.info.cwd = f.outside;
  await expect(directory.open('session')).rejects.toThrow(/workspace/i);
  expect(f.calls).toEqual(['open', 'dispose']);
});
it('requires explicit local full-control opt-out and masks management secrets across inherited environment merges', async () => {
  expect(await createHostExecutionPolicy({ AGENT_HOST_TRUSTED_FULL_CONTROL: '1' })).toBeUndefined();
  const env = sanitizeNativeEnvironment({ AGENT_HOST_REMOTE_KEY: 'remote', AGENT_HOST_MANAGEMENT_TOKEN: 'management', AGENT_REMOTE_GATEWAY_CLIENT_SECRET: 'gateway',
    OPENAI_API_KEY: 'provider', ANTHROPIC_API_KEY: 'claude', GH_TOKEN: 'github', PATH: '/bin' });
  expect(env.AGENT_HOST_REMOTE_KEY).toBeUndefined(); expect(env.AGENT_HOST_MANAGEMENT_TOKEN).toBeUndefined();
  expect(env.AGENT_REMOTE_GATEWAY_CLIENT_SECRET).toBeUndefined(); expect(env.OPENAI_API_KEY).toBe('provider'); expect(env.GH_TOKEN).toBe('github');
  expect({ AGENT_HOST_REMOTE_KEY: 'inherited', ...env }.AGENT_HOST_REMOTE_KEY).toBeUndefined();
});

it('allows native permission control while retaining workspace admission and live values', async () => {
  const f = await fixture();
  const directory = protectHostDirectory(f.source, { ...f.policy!, lockPermissions: false });
  const session = await directory.open('session');
  expect((await session.runtimeInfo()).settings![0]!.mutable).toBe(true);
  await session.setSessionSetting!('native-policy', 'full');
  f.info.settings![0]!.value = 'full';
  const item = (await session.observe()[Symbol.asyncIterator]().next()).value;
  expect(item.event.runtimeInfo.settings[0]).toMatchObject({ value: 'full', mutable: true });
  f.info.cwd = f.outside;
  await expect(session.setSessionSetting!('native-policy', 'ask')).rejects.toThrow(/workspace/i);
});


it('enforces the trusted policy at the Host control boundary', async () => {
  const f = await fixture();
  const host = createAgentHostRuntime({ executionPolicy: f.policy, registrations: [{ directory: f.source, adapter: {
    descriptor: { providerId: 'recorded', displayName: 'Recorded' }, async createSession() { throw new Error('Unexpected create'); }, async resumeSession() { throw new Error('Unexpected resume'); },
  } }] });
  try {
    const response = await host.control({ method: 'POST', path: '/remote/create', sessionId: 'relay', body: JSON.stringify({ providerId: 'recorded', operationId: '00000000-0000-4000-8000-000000000001', cwd: join(f.allowed, 'escape') }) });
    expect(response.status).toBe(403); expect(JSON.parse(response.body).code).toBe('local_execution_policy'); expect(f.calls).toEqual([]);
  } finally { await host.close(); }
});


it('masks the actual Relay configuration namespace while preserving native provider authentication', () => {
  const management = ['AGENT_HOST_REMOTE_KEY', 'AGENT_HOST_MANAGEMENT_TOKEN', 'AGENT_HOST_STATE_DIR', 'AGENT_REMOTE_SIGNING_SECRET',
    'AGENT_REMOTE_ISSUER', 'AGENT_REMOTE_RELAY_URL', 'AGENT_REMOTE_STATE_DIR', 'AGENT_REMOTE_READY_FILE', 'AGENT_REMOTE_BIND',
    'AGENT_REMOTE_PORT', 'AGENT_REMOTE_WEB_DIST', 'AGENT_REMOTE_GATEWAY_IMAGE', 'AGENT_REMOTE_GATEWAY_PORT'];
  const sanitized = sanitizeNativeEnvironment(Object.fromEntries(management.map(name => [name, 'private-relay-value']).concat([
    ['OPENAI_API_KEY', 'openai'], ['ANTHROPIC_API_KEY', 'anthropic'], ['ANTHROPIC_AUTH_TOKEN', 'anthropic-token'],
    ['GH_TOKEN', 'github'], ['GITHUB_TOKEN', 'github-token'], ['COPILOT_GITHUB_TOKEN', 'copilot'], ['CODEX_HOME', '/native-profile'],
  ])));
  for (const name of management) expect(sanitized[name], name).toBeUndefined();
  expect(sanitized).toMatchObject({ OPENAI_API_KEY: 'openai', ANTHROPIC_API_KEY: 'anthropic', ANTHROPIC_AUTH_TOKEN: 'anthropic-token',
    GH_TOKEN: 'github', GITHUB_TOKEN: 'github-token', COPILOT_GITHUB_TOKEN: 'copilot', CODEX_HOME: '/native-profile' });
});

it('checks native workspace metadata before renaming even when the catalog omits the session', async () => {
  const f = await fixture(); let name = 'Original', preparations = 0;
  const directory = protectHostDirectory({ ...f.source, list: () => [], sessionWorkspace: async () => f.info.cwd,
    validateSessionRename: async () => { preparations++; },
    renameSession: async (_id, title) => { name = title; return name; } }, f.policy!);
  await directory.validateSessionRename!('session', 'Renamed'); expect(preparations).toBe(1);
  expect(await directory.renameSession!('session', 'Allowed')).toBe('Allowed');
  f.info.cwd = f.outside;
  await expect(directory.renameSession!('session', 'Blocked')).rejects.toThrow(/workspace/i);
  expect(name).toBe('Allowed');
  await expect(directory.validateSessionRename!('session', 'Renamed')).rejects.toThrow(/workspace/i); expect(preparations).toBe(1);
});


it('reports and removes a Side\'s source through workspace policy, within allowed workspaces only', async () => {
  const f = await fixture(); let removed = false;
  const directory = protectHostDirectory({ ...f.source, sessionWorkspace: async () => f.info.cwd,
    async sourceReference() { return { holder: 'session', sourceNativeSessionId: 'source', removed }; },
    async setSourceReferenceRemoved(_id, next) { const changed = removed !== next; removed = next; return changed; } }, f.policy!);
  expect(await directory.sourceReference!('session')).toEqual({ holder: 'session', sourceNativeSessionId: 'source', removed: false });
  expect(await directory.setSourceReferenceRemoved!('session', true)).toBe(true);
  f.info.cwd = f.outside;
  await expect(directory.sourceReference!('session')).rejects.toThrow(/workspace/i);
  await expect(directory.setSourceReferenceRemoved!('session', false)).rejects.toThrow(/workspace/i);
  expect(removed).toBe(true);
});

it('preserves Controller-dependent extension lifetime metadata through workspace policy', async () => {
  const f = await fixture();
  const directory = protectHostDirectory({ ...f.source, requiresController: id => id === 'with-tools' }, f.policy!);
  expect(directory.requiresController?.('with-tools')).toBe(true);
  expect(directory.requiresController?.('plain')).toBe(false);
});

it('forwards the original durable checkpoint and keeps source and candidate workspace checks', async () => {
  const f = await fixture(), handle = { providerId: 'recorded', sessionId: 'candidate', opaque: 'exact' };
  const target = { nativeSessionId: 'session', turnId: 'turn', messageId: 'message' };
  let release!: () => void, reached!: () => void, completed = false, calls = 0;
  const gate = new Promise<void>(resolve => { release = resolve; }), entered = new Promise<void>(resolve => { reached = resolve; });
  const checkpoint = async (original: typeof handle) => { expect(original).toBe(handle); reached(); await gate; };
  f.source.sessionWorkspace = async () => f.info.cwd;
  f.source.createNativePrefix = async (_target, _extensions, _evidence, callback) => {
    expect(callback).toBe(checkpoint); calls++; await callback(handle); completed = true; return handle;
  };
  f.source.verifyNativePrefix = async () => { calls++; };
  const directory = protectHostDirectory(f.source, f.policy!);
  const pending = directory.createNativePrefix!(target, {}, undefined, checkpoint);
  await entered; expect(completed).toBe(false); release(); expect(await pending).toBe(handle);
  f.info.cwd = f.outside;
  await expect(directory.createNativePrefix!(target, {}, undefined, checkpoint)).rejects.toThrow(/workspace/i);
  await expect(directory.verifyNativePrefix!(target, handle)).rejects.toThrow(/workspace/i);
  f.source.sessionWorkspace = async id => id === 'candidate' ? f.outside : f.allowed;
  await expect(directory.verifyNativePrefix!(target, handle)).rejects.toThrow(/workspace/i);
  expect(calls).toBe(1);
});

it('reports the native process facts of the directory it protects, so incident records and the maintenance actions see them', async () => {
  const f = await fixture();
  const facts = { nativeProcess: { alive: true, pid: 4242, children: [] }, otherWriters: [] };
  const directory = protectHostDirectory({ ...f.source, incidentFacts: async () => facts }, f.policy!);
  await expect(directory.incidentFacts!('any')).resolves.toBe(facts);
  expect(protectHostDirectory(f.source, f.policy!).incidentFacts).toBeUndefined();
});
