import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createHostProviderDiscovery } from './provider-discovery.js';
import { OpenCodeServerError } from './opencode-server.js';
import { providerFailure, ProviderUnavailableError } from './provider-failure.js';
import type { RegistryPort } from './platform/executables/windows-path.js';
import type { AgentHostProviderRegistration } from './host.js';
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }))); });
async function root() { const value = await mkdtemp(join(tmpdir(), 'arc-provider-discovery-')); roots.push(value); return value; }
const registration = (providerId: string): AgentHostProviderRegistration => ({ adapter: { descriptor: { providerId, displayName: providerId }, createSession: vi.fn(), resumeSession: vi.fn() }, directory: { providerId, list: () => [], workspaces: () => [], create: vi.fn(), open: vi.fn(), close: vi.fn() } });
it('discovers every supported provider despite an old saved codex selection and isolates failures', async () => {
  const create = vi.fn(async (id: string) => { if (id === 'claude') throw new Error('secret'); return registration(id); });
  const manager = await createHostProviderDiscovery({ stateDir: await root(), env: { AGENT_HOST_PROVIDERS: 'codex' }, create });
  expect(create.mock.calls.map(([id]) => id).sort()).toEqual(['claude', 'codex', 'copilot', 'opencode', 'pi']);
  expect(manager.snapshot().providers.map(item => item.state)).toEqual(['enabled', 'unavailable', 'enabled', 'enabled', 'enabled']);
  expect(JSON.stringify(manager.snapshot())).not.toContain('secret'); await manager.stop();
});
it('persists disabled preferences, rejects stale writes and never closes an active registration', async () => {
  const stateDir = await root(); const create = vi.fn(async (id: string) => registration(id));
  const manager = await createHostProviderDiscovery({ stateDir, env: {}, create });
  const revision = manager.snapshot().revision;
  const request = { method: 'POST' as const, path: '/remote/provider-settings', body: JSON.stringify({ providerId: 'codex', enabled: false, revision }) };
  expect((await manager.control(request)).status).toBe(200); expect(manager.enabled('codex')).toBe(false);
  for (const made of await Promise.all(create.mock.results.map(result => result.value))) expect(made.directory.close).not.toHaveBeenCalled();
  expect((await manager.control(request)).status).toBe(409);
  expect(JSON.parse(await readFile(join(stateDir, 'provider-settings.json'), 'utf8')).disabled).toEqual(['codex']);
  await manager.stop(); create.mockClear();
  const restarted = await createHostProviderDiscovery({ stateDir, env: {}, create });
  expect(create.mock.calls.map(([id]) => id)).not.toContain('codex'); expect(restarted.snapshot().providers[0]?.state).toBe('disabled'); await restarted.stop();
});
it('adds a newly installed provider without duplicate registrations or unchanged revisions', async () => {
  let installed = false;
  const manager = await createHostProviderDiscovery({ stateDir: await root(), env: {}, create: async id => {
    if (id === 'opencode' && !installed) throw new Error('missing'); return registration(id);
  } });
  const added = vi.fn(), updated = vi.fn(); manager.onRegistration(added); manager.subscribe(updated);
  const revision = manager.snapshot().revision; await manager.refresh(); expect(manager.snapshot().revision).toBe(revision);
  installed = true; await manager.refresh(); await manager.refresh();
  expect(added).toHaveBeenCalledTimes(1); expect(updated).toHaveBeenCalledTimes(1); expect(manager.registrations).toHaveLength(5); await manager.stop();
});
it('stays manageable with no native providers and preserves unknown disabled IDs', async () => {
  const stateDir = await root(); await writeFile(join(stateDir, 'provider-settings.json'), JSON.stringify({ disabled: ['future-agent'] }));
  const manager = await createHostProviderDiscovery({ stateDir, env: {}, create: async () => { throw new Error('not installed'); } });
  expect(manager.registrations).toEqual([]);
  await manager.control({ method: 'POST', path: '/remote/provider-settings', body: JSON.stringify({ providerId: 'claude', enabled: false, revision: manager.snapshot().revision }) });
  expect(JSON.parse(await readFile(join(stateDir, 'provider-settings.json'), 'utf8')).disabled).toEqual(['future-agent', 'claude']); await manager.stop();
});
it('fails closed instead of discarding unreadable preferences', async () => {
  const stateDir = await root(); await writeFile(join(stateDir, 'provider-settings.json'), '{bad');
  await expect(createHostProviderDiscovery({ stateDir, env: {}, create: vi.fn() })).rejects.toThrow('refusing to discard');
});

it('recovers an existing OpenCode registration after native failure without replacing active sessions', async () => {
  let nativeReady = true;
  const prepare = vi.fn(async () => {
    if (!nativeReady) throw new OpenCodeServerError('opencode_health_unreachable', 'The managed OpenCode process is still running but is not healthy.');
  });
  const create = vi.fn(async (id: string) => registration(id));
  const diagnostic = vi.fn();
  const manager = await createHostProviderDiscovery({ stateDir: await root(), env: {}, create, prepare, onDiagnostic: diagnostic });
  const existing = manager.registrations.find(item => item.directory.providerId === 'opencode')!;
  const added = vi.fn(), updated = vi.fn(); manager.onRegistration(added); manager.subscribe(updated);
  expect(manager.enabled('opencode')).toBe(true);

  nativeReady = false; await manager.refresh();
  expect(manager.enabled('opencode')).toBe(false);
  expect(manager.snapshot().providers.find(item => item.providerId === 'opencode')).toMatchObject({ state: 'unavailable', reason: expect.stringContaining('not healthy') });
  expect(diagnostic.mock.calls.map(([line]) => JSON.parse(line))).toContainEqual(expect.objectContaining({ providerId: 'opencode', outcome: 'unavailable', code: 'opencode_health_unreachable' }));
  expect(manager.registrations.find(item => item.directory.providerId === 'opencode')).toBe(existing);
  for (const made of await Promise.all(create.mock.results.map(result => result.value))) expect(made.directory.close).not.toHaveBeenCalled();

  nativeReady = true; await manager.refresh();
  expect(manager.enabled('opencode')).toBe(true);
  expect(manager.registrations.find(item => item.directory.providerId === 'opencode')).toBe(existing);
  expect(create.mock.calls.filter(([id]) => id === 'opencode')).toHaveLength(1);
  expect(prepare).toHaveBeenCalledTimes(3);
  expect(added).not.toHaveBeenCalled(); expect(updated).toHaveBeenCalledTimes(2);
  await manager.stop();
});

it('never prepares disabled OpenCode and resumes maintenance when enabled again', async () => {
  const stateDir = await root();
  await writeFile(join(stateDir, 'provider-settings.json'), JSON.stringify({ disabled: ['opencode'] }));
  const prepare = vi.fn(async () => {}), create = vi.fn(async (id: string) => registration(id));
  const manager = await createHostProviderDiscovery({ stateDir, env: {}, create, prepare });
  await manager.refresh();
  expect(prepare).not.toHaveBeenCalled(); expect(manager.enabled('opencode')).toBe(false);
  expect(create.mock.calls.map(([id]) => id)).not.toContain('opencode');

  expect((await manager.control({ method: 'POST', path: '/remote/provider-settings',
    body: JSON.stringify({ providerId: 'opencode', enabled: true, revision: manager.snapshot().revision }) })).status).toBe(200);
  expect(manager.enabled('opencode')).toBe(true); expect(prepare).toHaveBeenCalledTimes(1);
  const existing = manager.registrations.find(item => item.directory.providerId === 'opencode')!;
  await manager.control({ method: 'POST', path: '/remote/provider-settings',
    body: JSON.stringify({ providerId: 'opencode', enabled: false, revision: manager.snapshot().revision }) });
  await manager.refresh();
  expect(manager.enabled('opencode')).toBe(false); expect(prepare).toHaveBeenCalledTimes(1);
  for (const made of await Promise.all(create.mock.results.map(result => result.value))) expect(made.directory.close).not.toHaveBeenCalled(); await manager.stop();
});

it.each([
  { env: { AGENT_HOST_OPENCODE_TRUST_SHARED: '0' }, allowed: false },
  { env: { AGENT_HOST_OPENCODE_TRUST_SHARED: '0', AGENT_HOST_TRUSTED_FULL_CONTROL: '1' }, allowed: true },
  { env: { AGENT_HOST_OPENCODE_TRUST_SHARED: '1' }, allowed: true },
  { env: {}, allowed: true },
])('checks shared execution policy before starting OpenCode: $env', async ({ env, allowed }) => {
  const prepare = vi.fn(async () => {}), create = vi.fn(async (id: string) => registration(id));
  const manager = await createHostProviderDiscovery({ stateDir: await root(), env, create, prepare });
  expect(manager.enabled('opencode')).toBe(allowed);
  expect(prepare).toHaveBeenCalledTimes(allowed ? 1 : 0);
  expect(create.mock.calls.some(([id]) => id === 'opencode')).toBe(allowed);
  if (!allowed) expect(manager.snapshot().providers.find(item => item.providerId === 'opencode')).toMatchObject({ state: 'unavailable', reason: expect.stringContaining('permissions') });
  await manager.stop();
});

it('publishes safe OpenCode lifecycle changes while withholding arbitrary preparation errors', async () => {
  let failure: Error = new OpenCodeServerError('opencode_cli_unavailable', 'The Controller could not run OpenCode CLI.');
  const prepare = async () => { throw failure; }, diagnostic = vi.fn();
  const manager = await createHostProviderDiscovery({ stateDir: await root(), env: {}, create: async id => registration(id), prepare, onDiagnostic: diagnostic });
  expect(manager.enabled('opencode')).toBe(false);
  expect(manager.registrations.some(item => item.directory.providerId === 'opencode')).toBe(false);
  const previous = manager.snapshot().revision;
  failure = new OpenCodeServerError('opencode_auth_required', 'OpenCode rejected authentication. Configure matching server credentials in the Controller.');
  await manager.refresh();
  expect(manager.snapshot().revision).not.toBe(previous);
  expect(diagnostic.mock.calls.map(([line]) => JSON.parse(line))).toContainEqual(expect.objectContaining({ providerId: 'opencode', outcome: 'unavailable', code: 'opencode_auth_required' }));
  failure = new Error('secret native token /private/profile');
  await manager.refresh();
  expect(JSON.stringify(manager.snapshot())).not.toMatch(/secret native token|private\/profile/);
  expect(JSON.stringify(diagnostic.mock.calls)).not.toMatch(/secret native token|private\/profile/);
  expect(manager.snapshot().providers.find(item => item.providerId === 'opencode')).toMatchObject({ state: 'unavailable', reason: expect.stringContaining('No supported installation') });
  await manager.stop();
});

const providerState = (manager: { snapshot(): { providers: Array<{ providerId: string }> } }, id: string) => manager.snapshot().providers.find(item => item.providerId === id) as Record<string, unknown> | undefined;
const registrationOf = (providerId: string, nativeExecutable?: string, nativeVersion?: string): AgentHostProviderRegistration => ({ ...registration(providerId), ...(nativeExecutable ? { nativeExecutable } : {}), ...(nativeVersion ? { nativeVersion } : {}) });
const control = (manager: Awaited<ReturnType<typeof createHostProviderDiscovery>>, method: 'GET' | 'POST', path: string, body?: unknown) =>
  manager.control({ method, path, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

it('says why a provider is unavailable, with a code and the numbers, and keeps every other error generic', async () => {
  const diagnostic = vi.fn();
  const failures: Record<string, Error> = {
    codex: providerFailure.notFound('Codex', { searched: 12 }),
    claude: providerFailure.versionTooOld('Claude Code', '2.1.1', '2.1.247'),
    copilot: providerFailure.versionTimedOut('GitHub Copilot', 15),
    pi: new Error('TOKEN=abc at C:\\secret'),
  };
  const manager = await createHostProviderDiscovery({ stateDir: await root(), env: {}, onDiagnostic: diagnostic,
    create: async id => { if (failures[id]) throw failures[id]; return registration(id); }, prepare: async () => undefined });
  expect(providerState(manager, 'codex')).toMatchObject({ state: 'unavailable', reasonCode: 'not_found', reasonData: { searched: 12 }, reason: expect.stringContaining('12 folders') });
  expect(providerState(manager, 'claude')).toMatchObject({ reasonCode: 'version_too_old', reasonData: { found: '2.1.1', minimum: '2.1.247' } });
  expect(providerState(manager, 'copilot')).toMatchObject({ reasonCode: 'version_check_failed', reasonData: { timeoutSeconds: 15 } });
  expect(providerState(manager, 'pi')).toMatchObject({ state: 'unavailable', reason: expect.stringContaining('No supported installation') });
  expect(providerState(manager, 'pi')).not.toHaveProperty('reasonCode');
  expect(JSON.stringify(manager.snapshot())).not.toMatch(/TOKEN|secret/);
  const lines = diagnostic.mock.calls.map(([line]) => JSON.parse(line));
  expect(lines).toContainEqual(expect.objectContaining({ providerId: 'codex', outcome: 'unavailable', code: 'not_found', searched: 12 }));
  expect(JSON.stringify(lines)).not.toMatch(/TOKEN|secret/);
  await manager.stop();
});

it('keeps the Codex daemon reason as it is and marks it', async () => {
  const manager = await createHostProviderDiscovery({ stateDir: await root(), env: {}, prepare: async () => undefined,
    create: async id => { if (id === 'codex') throw new ProviderUnavailableError('The shared Codex daemon could not be confirmed.', 'codex_daemon'); return registration(id); } });
  expect(providerState(manager, 'codex')).toMatchObject({ reason: 'The shared Codex daemon could not be confirmed.', reasonCode: 'codex_daemon' });
  await manager.stop();
});

const registryOf = (machine: string | undefined, user: string | undefined) => { const reads: string[] = [];
  const port: RegistryPort = { read: async key => { reads.push(key); return key.startsWith('HKLM') ? machine : user; } }; return { port, reads }; };

it('on Windows each scan reads the registry PATH again, so a CLI installed after the Controller started is found', async () => {
  let machine: string | undefined = 'C:\\Windows';
  const registry: RegistryPort = { read: async key => key.startsWith('HKLM') ? machine : '%USERPROFILE%\\bin' };
  const seen: Array<string | undefined> = [];
  const env = { Path: 'C:\\Windows', USERPROFILE: 'C:\\Users\\a' };
  const manager = await createHostProviderDiscovery({ stateDir: await root(), env, platform: 'win32', registry, prepare: async () => undefined,
    create: async (id, scanEnv) => { if (id === 'claude') seen.push(scanEnv?.Path); if (id === 'claude' && !String(scanEnv?.Path).includes('C:\\Claude')) throw providerFailure.notFound('Claude Code', { searched: 2 }); return registration(id); } });
  expect(seen[0]).toBe('C:\\Windows;C:\\Users\\a\\bin');
  expect(manager.enabled('claude')).toBe(false);
  machine = 'C:\\Windows;C:\\Claude';
  await manager.refresh();
  expect(manager.enabled('claude')).toBe(true);
  expect(seen[1]).toBe('C:\\Windows;C:\\Claude;C:\\Users\\a\\bin');
  expect(env.Path).toBe('C:\\Windows');
  await manager.stop();
});

it('keeps the spelling of the PATH variable and never adds a second one', async () => {
  const keys: string[][] = [];
  const manager = await createHostProviderDiscovery({ stateDir: await root(), env: { Path: 'C:\\a' }, platform: 'win32', registry: registryOf('C:\\m', undefined).port, prepare: async () => undefined,
    create: async (id, scanEnv) => { keys.push(Object.keys(scanEnv ?? {}).filter(key => key.toUpperCase() === 'PATH')); return registration(id); } });
  expect(keys[0]).toEqual(['Path']);
  await manager.stop();
});

it('leaves the PATH alone on macOS and Linux', async () => {
  for (const platform of ['darwin', 'linux'] as const) {
    const registry = registryOf('x', 'y'); const paths: Array<string | undefined> = [];
    const manager = await createHostProviderDiscovery({ stateDir: await root(), env: { PATH: '/usr/bin' }, platform, registry: registry.port, prepare: async () => undefined,
      create: async (id, scanEnv) => { paths.push(scanEnv?.PATH); return registration(id); } });
    expect(registry.reads).toEqual([]); expect(new Set(paths)).toEqual(new Set(['/usr/bin'])); await manager.stop();
  }
});

it('shows which executable each provider runs and where that choice came from', async () => {
  const stateDir = await root();
  await writeFile(join(stateDir, 'provider-settings.json'), JSON.stringify({ disabled: ['pi'], executables: { claude: '/opt/claude/bin/claude' } }));
  const manager = await createHostProviderDiscovery({ stateDir, env: { AGENT_HOST_CODEX: '/usr/local/bin/codex', AGENT_HOST_CLAUDE: '/ignored/claude' }, prepare: async () => undefined,
    create: async (id, env) => registrationOf(id, id === 'claude' ? env?.AGENT_HOST_CLAUDE : id === 'codex' ? env?.AGENT_HOST_CODEX : `/bin/${id}`, '9.9.9') });
  expect(providerState(manager, 'claude')?.executable).toEqual({ source: 'setting', configuredPath: '/opt/claude/bin/claude', path: '/opt/claude/bin/claude', version: '9.9.9' });
  expect(providerState(manager, 'codex')?.executable).toEqual({ source: 'environment', configuredPath: '/usr/local/bin/codex', path: '/usr/local/bin/codex', version: '9.9.9' });
  expect(providerState(manager, 'copilot')?.executable).toEqual({ source: 'automatic', path: '/bin/copilot', version: '9.9.9' });
  expect(providerState(manager, 'pi')).toMatchObject({ state: 'disabled', executable: { source: 'automatic' } });
  await manager.stop();
});

it('gives the provider the website choice before the environment variable, and the AGENT_REMOTE_CODEX_EXECUTABLE alias counts as environment', async () => {
  const stateDir = await root(); const seen: Record<string, NodeJS.ProcessEnv | undefined> = {};
  await writeFile(join(stateDir, 'provider-settings.json'), JSON.stringify({ disabled: [], executables: { codex: '/chosen/codex' } }));
  const manager = await createHostProviderDiscovery({ stateDir, env: { AGENT_HOST_CODEX: '/env/codex', AGENT_REMOTE_CODEX_EXECUTABLE: '/alias/codex', AGENT_HOST_CLAUDE: '/env/claude', AGENT_REMOTE_X: 'kept' }, prepare: async () => undefined,
    create: async (id, env) => { seen[id] = env; return registration(id); } });
  expect(seen.codex?.AGENT_HOST_CODEX).toBe('/chosen/codex');
  expect(seen.claude?.AGENT_HOST_CLAUDE).toBe('/env/claude');
  expect(providerState(manager, 'claude')?.executable).toMatchObject({ source: 'environment', configuredPath: '/env/claude' });
  await manager.stop();
});

it('checks a chosen executable on the Controller, saves it beside the disabled list, and uses it on the next scan without a restart', async () => {
  const stateDir = await root(); let installed = false;
  const validate = vi.fn(async (_id: string, path: string) => ({ resolved: path, version: '2.1.300' }));
  const seen: Array<string | undefined> = [];
  const manager = await createHostProviderDiscovery({ stateDir, env: {}, executables: { validate, list: async () => [] }, prepare: async () => undefined,
    create: async (id, env) => { if (id === 'claude') { seen.push(env?.AGENT_HOST_CLAUDE); if (!installed || !env?.AGENT_HOST_CLAUDE) throw providerFailure.notFound('Claude Code', { searched: 4 }); return registrationOf(id, env.AGENT_HOST_CLAUDE, '2.1.300'); } return registration(id); } });
  expect(manager.enabled('claude')).toBe(false); installed = true;
  const result = await control(manager, 'POST', '/remote/provider-executable', { providerId: 'claude', path: 'C:\\Tools\\claude.exe', revision: manager.snapshot().revision });
  expect(result.status).toBe(200);
  expect(validate).toHaveBeenCalledWith('claude', 'C:\\Tools\\claude.exe', expect.any(Object));
  expect(manager.enabled('claude')).toBe(true); expect(seen.at(-1)).toBe('C:\\Tools\\claude.exe');
  expect(JSON.parse(String(result.body)).providers.find((item: { providerId: string }) => item.providerId === 'claude').executable).toMatchObject({ source: 'setting', path: 'C:\\Tools\\claude.exe', version: '2.1.300' });
  expect(JSON.parse(await readFile(join(stateDir, 'provider-settings.json'), 'utf8'))).toEqual({ disabled: [], executables: { claude: 'C:\\Tools\\claude.exe' } });
  await control(manager, 'POST', '/remote/provider-settings', { providerId: 'pi', enabled: false, revision: manager.snapshot().revision });
  expect(JSON.parse(await readFile(join(stateDir, 'provider-settings.json'), 'utf8'))).toEqual({ disabled: ['pi'], executables: { claude: 'C:\\Tools\\claude.exe' } });
  await manager.stop();
  const restarted = await createHostProviderDiscovery({ stateDir, env: {}, executables: { validate, list: async () => [] }, prepare: async () => undefined, create: async (id, env) => registrationOf(id, env?.AGENT_HOST_CLAUDE) });
  expect(providerState(restarted, 'claude')?.executable).toMatchObject({ source: 'setting', configuredPath: 'C:\\Tools\\claude.exe' });
  await restarted.stop();
});

it('refuses a choice that fails its check and leaves the saved setting and the provider as they were', async () => {
  const stateDir = await root();
  await writeFile(join(stateDir, 'provider-settings.json'), JSON.stringify({ disabled: [], executables: { claude: '/good/claude' } }));
  const manager = await createHostProviderDiscovery({ stateDir, env: {}, prepare: async () => undefined, create: async (id, env) => registrationOf(id, env?.AGENT_HOST_CLAUDE),
    executables: { list: async () => [], validate: async () => { throw providerFailure.versionTooOld('Claude Code', '2.0.0', '2.1.247'); } } });
  const before = manager.snapshot().revision, saved = await readFile(join(stateDir, 'provider-settings.json'), 'utf8');
  const result = await control(manager, 'POST', '/remote/provider-executable', { providerId: 'claude', path: '/old/claude', revision: before });
  expect(result.status).toBe(422);
  expect(JSON.parse(String(result.body))).toEqual({ error: 'Claude Code 2.0.0 is older than the 2.1.247 this Controller needs.', code: 'version_too_old', data: { found: '2.0.0', minimum: '2.1.247' } });
  expect(await readFile(join(stateDir, 'provider-settings.json'), 'utf8')).toBe(saved);
  expect(manager.snapshot().revision).toBe(before); expect(manager.enabled('claude')).toBe(true);
  await manager.stop();
});

it('removes the choice with null so the provider is found automatically again', async () => {
  const stateDir = await root();
  await writeFile(join(stateDir, 'provider-settings.json'), JSON.stringify({ disabled: ['pi'], executables: { claude: '/x/claude', codex: '/x/codex' } }));
  const validate = vi.fn();
  const manager = await createHostProviderDiscovery({ stateDir, env: {}, prepare: async () => undefined, create: async (id, env) => registrationOf(id, env?.AGENT_HOST_CLAUDE), executables: { list: async () => [], validate } });
  const result = await control(manager, 'POST', '/remote/provider-executable', { providerId: 'claude', path: null, revision: manager.snapshot().revision });
  expect(result.status).toBe(200); expect(validate).not.toHaveBeenCalled();
  expect(JSON.parse(await readFile(join(stateDir, 'provider-settings.json'), 'utf8'))).toEqual({ disabled: ['pi'], executables: { codex: '/x/codex' } });
  expect(providerState(manager, 'claude')?.executable).toMatchObject({ source: 'automatic' });
  await manager.stop();
});

it('rejects stale revisions, unknown providers and malformed changes', async () => {
  const manager = await createHostProviderDiscovery({ stateDir: await root(), env: {}, prepare: async () => undefined, create: async id => registration(id), executables: { list: async () => [], validate: async (_id, path) => ({ resolved: path, version: '1.0.0' }) } });
  const revision = manager.snapshot().revision, path = '/remote/provider-executable';
  expect((await control(manager, 'POST', path, { providerId: 'claude', path: '/a/claude', revision: 'stale' })).status).toBe(409);
  expect((await control(manager, 'POST', path, { providerId: 'ghost', path: '/a/ghost', revision })).status).toBe(400);
  expect((await control(manager, 'POST', path, { providerId: 'claude', revision })).status).toBe(400);
  expect((await control(manager, 'POST', path, { providerId: 'claude', path: '', revision })).status).toBe(400);
  expect((await manager.control({ method: 'POST', path, body: '{' })).status).toBe(400);
  await manager.stop();
});

it('starts a provider that is already running on the chosen executable at the next scan, without a restart or a restart notice', async () => {
  const stateDir = await root();
  const created: Array<{ id: string; path: string }> = [];
  const manager = await createHostProviderDiscovery({ stateDir, env: {}, prepare: async () => undefined,
    create: async (id, env) => { const path = env?.AGENT_HOST_CLAUDE ?? '/auto/claude'; created.push({ id, path }); return registrationOf(id, path, path === '/auto/claude' ? '2.1.250' : '2.1.300'); },
    executables: { list: async () => [], validate: async (_id, path) => ({ resolved: path, version: '2.1.300' }) } });
  const registered = vi.fn(); manager.onRegistration(registered);
  const before = manager.registrations.find(item => item.directory.providerId === 'claude')!;
  await control(manager, 'POST', '/remote/provider-executable', { providerId: 'claude', path: '/new/claude', revision: manager.snapshot().revision });
  expect(created.filter(item => item.id === 'claude').map(item => item.path)).toEqual(['/auto/claude', '/new/claude']);
  expect(providerState(manager, 'claude')?.executable).toEqual({ source: 'setting', configuredPath: '/new/claude', path: '/new/claude', version: '2.1.300' });
  expect(manager.registrations.filter(item => item.directory.providerId === 'claude')).toEqual([before]);
  expect(registered).not.toHaveBeenCalled();
  await manager.refresh();
  expect(created.filter(item => item.id === 'claude')).toHaveLength(2);
  await manager.stop();
});

it('closes the registration it replaced once no session runs on it, and keeps the old one for a running session', async () => {
  const stateDir = await root();
  const made: Array<{ id: string; path: string; registration: AgentHostProviderRegistration }> = [];
  const manager = await createHostProviderDiscovery({ stateDir, env: {}, prepare: async () => undefined,
    create: async (id, env) => { const path = env?.AGENT_HOST_CLAUDE ?? '/auto/claude'; const value = registrationOf(id, path); made.push({ id, path, registration: value }); return value; },
    executables: { list: async () => [], validate: async (_id, path) => ({ resolved: path, version: '2.1.300' }) } });
  const facade = manager.registrations.find(item => item.directory.providerId === 'claude')!;
  const session = { dispose: vi.fn(async () => undefined) };
  made.find(item => item.id === 'claude' && item.path === '/auto/claude')!.registration.directory.open = vi.fn(async () => session as never);
  await facade.directory.open('native-1');
  await control(manager, 'POST', '/remote/provider-executable', { providerId: 'claude', path: '/new/claude', revision: manager.snapshot().revision });
  const [old, next] = ['/auto/claude', '/new/claude'].map(path => made.find(item => item.id === 'claude' && item.path === path)!.registration);
  expect(old!.directory.close).not.toHaveBeenCalled();
  await facade.directory.create({} as never);
  expect(next!.directory.create).toHaveBeenCalledTimes(1); expect(old!.directory.create).not.toHaveBeenCalled();
  await session.dispose();
  expect(old!.directory.close).toHaveBeenCalledTimes(1);
  await manager.stop();
});

it('keeps serving on the old executable and says why when the new one will not start', async () => {
  const stateDir = await root(); let failing = false;
  const manager = await createHostProviderDiscovery({ stateDir, env: {}, prepare: async () => undefined,
    create: async (id, env) => { if (failing && id === 'claude') throw providerFailure.versionExited('Claude Code', 1); return registrationOf(id, env?.AGENT_HOST_CLAUDE ?? '/auto/claude'); },
    executables: { list: async () => [], validate: async (_id, path) => ({ resolved: path, version: '2.1.300' }) } });
  failing = true;
  await control(manager, 'POST', '/remote/provider-executable', { providerId: 'claude', path: '/new/claude', revision: manager.snapshot().revision });
  expect(providerState(manager, 'claude')).toMatchObject({ state: 'unavailable', reasonCode: 'version_check_failed' });
  // The row describes the choice that failed, never the program the old registration still runs for its sessions.
  expect(providerState(manager, 'claude')!.executable).toEqual({ source: 'setting', configuredPath: '/new/claude' });
  expect(manager.registrations.filter(item => item.directory.providerId === 'claude')).toHaveLength(1);
  failing = false; await manager.refresh();
  expect(providerState(manager, 'claude')).toMatchObject({ state: 'enabled', executable: { path: '/new/claude' } });
  await manager.stop();
});

it('lists the candidates the Host can find, marking the one in use', async () => {
  const list = vi.fn(async () => [{ path: '/a/claude', source: 'path' as const, version: '2.1.250' }]);
  const manager = await createHostProviderDiscovery({ stateDir: await root(), env: { PATH: '/a' }, prepare: async () => undefined, create: async id => registrationOf(id, `/a/${id}`), executables: { list, validate: vi.fn() } });
  const result = await control(manager, 'GET', '/remote/provider-executable?providerId=claude');
  expect(result.status).toBe(200);
  expect(JSON.parse(String(result.body))).toEqual({ providerId: 'claude', candidates: [{ path: '/a/claude', source: 'path', version: '2.1.250' }] });
  expect(list).toHaveBeenCalledWith('claude', expect.objectContaining({ PATH: expect.any(String) }), ['/a/claude']);
  expect((await control(manager, 'GET', '/remote/provider-executable?providerId=ghost')).status).toBe(400);
  expect((await control(manager, 'GET', '/remote/provider-executable')).status).toBe(400);
  await manager.stop();
});

it('does not run the candidate listing with the Controller\'s own secrets', async () => {
  const list = vi.fn(async () => []);
  const manager = await createHostProviderDiscovery({ stateDir: await root(), env: { AGENT_HOST_REMOTE_KEY: 'k', PATH: '/a' }, prepare: async () => undefined, create: async id => registration(id), executables: { list, validate: vi.fn() } });
  await control(manager, 'GET', '/remote/provider-executable?providerId=claude');
  const env = (list.mock.calls[0] as unknown as [string, NodeJS.ProcessEnv])[1];
  expect(env.AGENT_HOST_REMOTE_KEY).toBeUndefined();
  await manager.stop();
});

it('refuses a saved executables map that is not paths by provider', async () => {
  const stateDir = await root();
  await writeFile(join(stateDir, 'provider-settings.json'), JSON.stringify({ disabled: [], executables: { claude: 5 } }));
  await expect(createHostProviderDiscovery({ stateDir, env: {}, create: vi.fn() })).rejects.toThrow('refusing to discard');
});

it('never probes another native CLI when restricted to Codex, including refresh and executable checks', async () => {
  const create = vi.fn(async (id: string) => registration(id));
  const executables = { list: vi.fn(), validate: vi.fn() };
  const manager = await createHostProviderDiscovery({ stateDir: await root(), env: { AGENT_HOST_CODEX_ONLY: '1' }, create, executables });
  await manager.refresh();
  expect(create.mock.calls).toHaveLength(1);
  expect(create.mock.calls[0]?.[0]).toBe('codex');
  expect(manager.snapshot().providers.filter(item => item.state === 'enabled').map(item => item.providerId)).toEqual(['codex']);
  await manager.control({ method: 'GET', path: '/remote/provider-executable?providerId=claude' });
  await manager.control({ method: 'POST', path: '/remote/provider-executable', body: JSON.stringify({ providerId: 'claude', path: '/bin/claude', revision: manager.snapshot().revision }) });
  expect(executables.list).not.toHaveBeenCalled();
  expect(executables.validate).not.toHaveBeenCalled();
  await manager.stop();
});
