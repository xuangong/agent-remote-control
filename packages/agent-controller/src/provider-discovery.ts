import { prepareSharedCodex } from './codex-shared-startup.js';
import { OpenCodeServerError, prepareOpenCodeServer } from './opencode-server.js';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { atomicWriteFile } from '@orchardworks/agent-platform';
import { isHostProviderChange, isHostProviderExecutableChange, type HostProviderCandidate, type HostProviderExecutable, type HostProviderState, type HostProviderSettings } from '@orchardworks/agent-remote-protocol';
import { sanitizeNativeEnvironment } from './execution-policy.js';
import { createRegistryPort, windowsPathFromRegistry, type RegistryPort } from './platform/executables/windows-path.js';
import { ProviderUnavailableError } from './provider-failure.js';
import { executablePorts, listCandidates, validateExecutable, type ExecutablePorts } from './provider-executables.js';
import { providerNatives } from './provider-natives.js';
import { createSwappableRegistration, type SwappableRegistration } from './provider-swap.js';
import { createHostRegistrations, hostProviderIds } from './registrations.js';
import type { AgentHostProviderRegistration } from './host.js';
import type { AgentRemoteHttpResult, RemoteHostControlRequest } from '@orchardworks/agent-session-runtime';

const names: Record<string, string> = { codex: 'Codex', claude: 'Claude Code', copilot: 'GitHub Copilot', opencode: 'OpenCode', pi: 'pi' };
type ProviderId = typeof hostProviderIds[number];
const isProviderId = (value: unknown): value is ProviderId => hostProviderIds.some(id => id === value);
const hasControlCharacter = (value: string) => /[\x00-\x1f\x7f]/.test(value);
const pathKeyOf = (env: NodeJS.ProcessEnv) => Object.keys(env).sort().find(name => name.toUpperCase() === 'PATH');
const executableRoute = '/remote/provider-executable';

/** What choosing an executable needs from the machine; replaced in tests. */
export interface HostProviderExecutables {
  list(providerId: ProviderId, env: NodeJS.ProcessEnv, current: readonly string[]): Promise<HostProviderCandidate[]>;
  validate(providerId: ProviderId, path: string, env: NodeJS.ProcessEnv): Promise<{ resolved: string; version: string }>;
}
/** The Host's listing and checks of executables on a machine: this one, or the files and `--version` answers a test supplies. */
export function hostProviderExecutables(ports: ExecutablePorts = executablePorts): HostProviderExecutables {
  return {
    list: (providerId, env, current) => listCandidates(providerId, env, ports, current),
    validate: (providerId, path, env) => validateExecutable(providerId, path, env, ports),
  };
}
export type { ExecutablePorts } from './provider-executables.js';

export interface HostProviderDiscovery {
  readonly registrations: AgentHostProviderRegistration[];
  enabled(providerId: string): boolean;
  snapshot(): HostProviderSettings;
  refresh(): Promise<void>;
  subscribe(listener: () => void): () => void;
  onRegistration(listener: (registration: AgentHostProviderRegistration) => void): void;
  control(request: RemoteHostControlRequest): Promise<AgentRemoteHttpResult>;
  stop(): Promise<void>;
}

/** The saved preferences: providers the person turned off, and the executable each coding agent was told to use. Unknown provider ids are kept. */
function readSettings(text: string): { disabled: string[]; executables: Record<string, string> } {
  const saved = JSON.parse(text);
  const id = (value: unknown) => typeof value === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(value);
  if (!Array.isArray(saved.disabled) || saved.disabled.length > 64 || saved.disabled.some((value: unknown) => !id(value))) throw new Error('Invalid provider settings.');
  const executables = saved.executables ?? {};
  if (!executables || typeof executables !== 'object' || Array.isArray(executables) || Object.keys(executables).length > 64
    || Object.entries(executables).some(([key, value]) => !id(key) || typeof value !== 'string' || !value || value.length > 1024 || hasControlCharacter(value))) throw new Error('Invalid provider settings.');
  return { disabled: [...new Set<string>(saved.disabled)], executables: { ...executables } };
}

export async function createHostProviderDiscovery(options: {
  stateDir: string; env: NodeJS.ProcessEnv; onDiagnostic?: (line: string) => void;
  /** Starts one provider; `env` is the Controller's environment as this scan sees it, with the website's executable choice applied. */
  create?: (providerId: string, env?: NodeJS.ProcessEnv) => Promise<AgentHostProviderRegistration>;
  prepare?: (env?: NodeJS.ProcessEnv) => Promise<unknown>;
  platform?: NodeJS.Platform;
  registry?: RegistryPort;
  executables?: HostProviderExecutables;
}): Promise<HostProviderDiscovery> {
  const path = join(options.stateDir, 'provider-settings.json');
  const platform = options.platform ?? process.platform;
  const registry = options.registry ?? createRegistryPort(options.env);
  const machine = options.executables ?? hostProviderExecutables();
  let disabled: string[] = [], executables: Record<string, string> = {};
  try { ({ disabled, executables } = readSettings(await readFile(path, 'utf8'))); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('Could not read Host provider preferences; refusing to discard disabled providers.'); }
  const registrations: AgentHostProviderRegistration[] = [];
  /** The executable choice each provider's newest registration started with, and the registration the Host holds for it. */
  const registeredWith = new Map<string, string | undefined>();
  const swappable = new Map<string, SwappableRegistration>();
  const listeners = new Set<() => void>();
  let register: ((registration: AgentHostProviderRegistration) => void) | undefined;
  const states = new Map<string, HostProviderState>();
  let revision = randomUUID(), closed = false;
  let pending: Promise<unknown> = Promise.resolve();
  function serialize<T>(work: () => Promise<T>): Promise<T> {
    const result = pending.then(() => { if (closed) throw new Error('Provider discovery is closed.'); return work(); });
    pending = result.catch(() => undefined); return result;
  }
  const create = options.create ?? (async (providerId: string, env: NodeJS.ProcessEnv = options.env) => {
    if (providerId === 'codex') {
      await prepareSharedCodex(options.stateDir, env);
      if (env.AGENT_HOST_CODEX_CONNECTION !== undefined) options.env.AGENT_HOST_CODEX_CONNECTION = env.AGENT_HOST_CODEX_CONNECTION;
    }
    return (await createHostRegistrations({ ...env, AGENT_HOST_PROVIDERS: providerId, AGENT_HOST_PROVIDER_DISCOVERY: '1' }, options.onDiagnostic))[0]!;
  });
  const prepare = options.prepare ?? (options.create ? async () => undefined
    : (env: NodeJS.ProcessEnv = options.env) => prepareOpenCodeServer(options.stateDir, env, { onDiagnostic: options.onDiagnostic }));
  function publish() { revision = randomUUID(); for (const listener of listeners) listener(); }

  /** The Controller's environment as a program started now would see it: on Windows, with the PATH an installer registered after the Controller started. */
  async function currentEnvironment(): Promise<NodeJS.ProcessEnv> {
    if (platform !== 'win32') return options.env;
    return { ...options.env, [pathKeyOf(options.env) ?? pathKeyOf(process.env) ?? 'Path']: await windowsPathFromRegistry(options.env, registry) };
  }
  /** The same environment for one provider, with the website's choice of executable in the variable that names it. */
  function providerEnvironment(base: NodeJS.ProcessEnv, providerId: ProviderId): NodeJS.ProcessEnv {
    const chosen = executables[providerId];
    return chosen === undefined ? { ...base } : { ...base, [providerNatives[providerId].overrides[0]!]: chosen };
  }
  /** An unavailable provider describes the choice that failed, not the program its earlier registration still runs for open sessions. */
  function executableOf(providerId: ProviderId, running = true): HostProviderExecutable {
    const setting = executables[providerId], fromEnvironment = providerNatives[providerId].overrides.map(name => options.env[name]).find(value => value);
    const registration = running ? registrations.find(item => item.directory.providerId === providerId) : undefined;
    const configuredPath = setting ?? fromEnvironment;
    return {
      source: setting !== undefined ? 'setting' : fromEnvironment ? 'environment' : 'automatic',
      ...(configuredPath ? { configuredPath } : {}),
      ...(registration?.nativeExecutable ? { path: registration.nativeExecutable } : {}),
      ...(registration?.nativeVersion ? { version: registration.nativeVersion } : {}),
    };
  }
  const stateOf = (providerId: ProviderId, state: HostProviderState['state'], reason?: Pick<HostProviderState, 'reason' | 'reasonCode' | 'reasonData'>): HostProviderState =>
    ({ providerId, displayName: names[providerId]!, state, ...reason, executable: executableOf(providerId, state !== 'unavailable') });

  // A Codex-only instance must not probe other native executables, even for their versions.
  const excluded = (id: string) => options.env.AGENT_HOST_CODEX_ONLY === '1' && id !== 'codex';
  async function scan() {
    const before = JSON.stringify(hostProviderIds.map(id => states.get(id)));
    const base = await currentEnvironment();
    await Promise.all(hostProviderIds.map(async providerId => {
      if (excluded(providerId) || disabled.includes(providerId)) { states.set(providerId, stateOf(providerId, 'disabled')); return; }
      const env = providerEnvironment(base, providerId);
      try {
        if (providerId === 'opencode') {
          if ((options.env.AGENT_HOST_OPENCODE_TRUST_SHARED ?? '1') !== '1' && options.env.AGENT_HOST_TRUSTED_FULL_CONTROL !== '1') {
            throw new OpenCodeServerError('opencode_execution_restricted', 'OpenCode shared server permissions cannot be restricted by the Host. Explicitly trust the native server permissions to connect.');
          }
          await prepare(env);
        }
        const existing = swappable.get(providerId);
        if (existing && registeredWith.get(providerId) !== executables[providerId]) {
          // The choice changed: new sessions start on the new program, and the old registration closes when its last session ends.
          const value = await create(providerId, env);
          if (closed) { await value.directory.close(); return; }
          existing.replace(value);
          registeredWith.set(providerId, executables[providerId]);
        }
        if (existing) {
          const changed = states.get(providerId)?.state !== 'enabled';
          states.set(providerId, stateOf(providerId, 'enabled'));
          if (changed) options.onDiagnostic?.(JSON.stringify({ event: 'provider_discovered', providerId, outcome: 'available' }));
          return;
        }
        const value = await create(providerId, env);
        if (closed) { await value.directory.close(); return; }
        const held = createSwappableRegistration(value);
        try { register?.(held.registration); } catch (error) { await value.directory.close(); throw error; }
        registrations.push(held.registration);
        swappable.set(providerId, held);
        registeredWith.set(providerId, executables[providerId]);
        states.set(providerId, stateOf(providerId, 'enabled'));
        options.onDiagnostic?.(JSON.stringify({ event: 'provider_discovered', providerId, outcome: 'available' }));
      } catch (error) {
        const known = providerId === 'opencode' && error instanceof OpenCodeServerError ? error : undefined;
        const failure = error instanceof ProviderUnavailableError ? error : undefined;
        const reason = known?.message ?? failure?.message.slice(0, 2000) ?? 'No supported installation or reachable service was found. Check the native version and Controller environment.';
        const next = stateOf(providerId, 'unavailable', { reason, ...(failure ? { reasonCode: failure.code, ...(Object.keys(failure.data).length ? { reasonData: failure.data } : {}) } : {}) });
        const changed = JSON.stringify(states.get(providerId)) !== JSON.stringify(next);
        states.set(providerId, next);
        if (changed) options.onDiagnostic?.(JSON.stringify({ event: 'provider_discovered', providerId, outcome: 'unavailable', ...(known ? { code: known.code, reason } : failure ? { code: failure.code, reason, ...failure.data } : {}) }));
      }
    }));
    registrations.sort((left, right) => hostProviderIds.indexOf(left.directory.providerId as ProviderId) - hostProviderIds.indexOf(right.directory.providerId as ProviderId));
    if (before !== JSON.stringify(hostProviderIds.map(id => states.get(id)))) publish();
  }
  const snapshot = (): HostProviderSettings => ({ revision, providers: hostProviderIds.map(id => states.get(id)!) });
  async function persist(next: { disabled: string[]; executables: Record<string, string> }) {
    await mkdir(options.stateDir, { recursive: true, mode: 0o700 });
    await atomicWriteFile(path, JSON.stringify({ disabled: next.disabled, ...(Object.keys(next.executables).length ? { executables: next.executables } : {}) }) + '\n');
    disabled = next.disabled; executables = next.executables;
  }
  const json = (status: number, body: unknown): AgentRemoteHttpResult => ({ status, body: JSON.stringify(body) });

  /** Candidates the Host can find for one coding agent. Reads only; it does not wait for a scan. */
  async function candidates(providerId: unknown): Promise<AgentRemoteHttpResult> {
    if (!isProviderId(providerId) || excluded(providerId)) return json(400, { error: 'Unknown provider.' });
    const registration = registrations.find(item => item.directory.providerId === providerId);
    const current = [executables[providerId], registration?.nativeExecutable].filter((value): value is string => Boolean(value));
    return json(200, { providerId, candidates: await machine.list(providerId, sanitizeNativeEnvironment(await currentEnvironment()), current) });
  }
  async function chooseExecutable(body: string | undefined): Promise<AgentRemoteHttpResult> {
    let input: unknown; try { input = JSON.parse(body ?? ''); } catch { return json(400, { error: 'Invalid provider executable.' }); }
    if (!isHostProviderExecutableChange(input)) return json(400, { error: 'Invalid provider executable.' });
    const change = input;
    if (!isProviderId(change.providerId) || excluded(change.providerId)) return json(400, { error: 'Unknown provider.' });
    const providerId = change.providerId;
    if (change.path !== null && hasControlCharacter(change.path)) return json(400, { error: 'Invalid provider executable.' });
    if (change.revision !== revision) return json(409, { error: 'Provider settings changed. Refresh before trying again.' });
    if (change.path !== null) {
      try { await machine.validate(providerId, change.path, sanitizeNativeEnvironment(await currentEnvironment())); }
      catch (error) {
        if (!(error instanceof ProviderUnavailableError)) throw error;
        return json(422, { error: error.message.slice(0, 2000), code: error.code, ...(Object.keys(error.data).length ? { data: error.data } : {}) });
      }
    }
    const next = { ...executables }; if (change.path === null) delete next[providerId]; else next[providerId] = change.path;
    await persist({ disabled, executables: next });
    await scan();
    return json(200, snapshot());
  }

  await scan();
  return {
    registrations, snapshot,
    enabled: id => states.get(id)?.state === 'enabled',
    refresh: () => serialize(scan),
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    onRegistration(listener) { register = listener; },
    async control(request) {
      if (request.path.split('?')[0] === executableRoute) {
        if (request.method === 'GET') return candidates(new URL(request.path, 'http://host').searchParams.get('providerId')).catch(() => json(503, { error: 'Could not list the executables on this computer.' }));
        return serialize(() => chooseExecutable(request.body)).catch(() => json(503, { error: 'Could not confirm the executable. Refresh before retrying.' }));
      }
      if (request.method === 'GET') return json(200, snapshot());
      let input: unknown; try { input = JSON.parse(request.body ?? ''); } catch { return json(400, { error: 'Invalid provider settings.' }); }
      if (!isHostProviderChange(input)) return json(400, { error: 'Invalid provider settings.' });
      const change = input;
      return serialize(async () => {
        if ('refresh' in change) { await scan(); return json(200, snapshot()); }
        if (!isProviderId(change.providerId) || excluded(change.providerId)) return json(400, { error: 'Unknown provider.' });
        if (change.revision !== revision) return json(409, { error: 'Provider settings changed. Refresh before trying again.' });
        const next = change.enabled ? disabled.filter(id => id !== change.providerId) : [...new Set([...disabled, change.providerId])];
        await persist({ disabled: next, executables });
        await scan();
        return json(200, snapshot());
      }).catch(() => json(503, { error: 'Could not confirm provider preferences. Refresh before retrying.' }));
    },
    async stop() { closed = true; listeners.clear(); await pending; },
  };
}
