import { accessSync, constants, statSync } from 'node:fs';
import { delimiter as hostDelimiter, isAbsolute, join, posix, win32 } from 'node:path';
import type { HostProviderCandidate } from '@orchardworks/agent-remote-protocol';
import { checkNativeVersion, nativeProbePorts, type NativeProbePorts } from './native-probe.js';
import { windowsPathDirectories } from './platform/executables/windows-native.js';
import { resolveWindowsNativeExecutable } from './platform/executables/windows-native.js';
import { ProviderUnavailableError, providerFailure } from './provider-failure.js';
import { providerNatives } from './provider-natives.js';

type ProviderId = keyof typeof providerNatives;

/** What the lookup needs from the machine; replaced in tests. */
export interface ExecutablePorts {
  platform: NodeJS.Platform;
  files: { isFile(path: string): boolean; isExecutable(path: string): boolean };
  probe: NativeProbePorts;
}
export const executablePorts: ExecutablePorts = {
  platform: process.platform,
  files: {
    isFile: path => { try { return statSync(path).isFile(); } catch { return false; } },
    isExecutable: path => { try { accessSync(path, constants.X_OK); return true; } catch { return false; } },
  },
  probe: nativeProbePorts,
};

/** A listing waits for each candidate this long; the saved choice itself waits as long as a scan does. */
export const candidateTimeoutMs = 8_000;
export const candidateLimit = 16;
const probesAtOnce = 4;

/** Where each kind of installer puts a command line program, beside the PATH. */
export function knownDirectories(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string[] {
  if (platform === 'win32') {
    const home = env.USERPROFILE, appData = env.APPDATA, local = env.LOCALAPPDATA;
    return [home && win32.join(home, '.local', 'bin'), appData && win32.join(appData, 'npm'), home && win32.join(home, '.opencode', 'bin'), local && win32.join(local, 'Microsoft', 'WinGet', 'Links')].filter((value): value is string => Boolean(value));
  }
  const home = env.HOME;
  const own = (...parts: string[]) => home ? [posix.join(home, ...parts)] : [];
  return platform === 'darwin'
    ? ['/opt/homebrew/bin', '/usr/local/bin', ...own('.local', 'bin'), ...own('.opencode', 'bin'), ...own('.claude', 'local'), ...own('.npm-global', 'bin')]
    : ['/usr/local/bin', '/usr/bin', ...own('.local', 'bin'), ...own('.npm-global', 'bin'), ...own('.opencode', 'bin'), ...own('.claude', 'local'), '/home/linuxbrew/.linuxbrew/bin'];
}

function pathDirectories(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] {
  if (platform === 'win32') return windowsPathDirectories(env);
  const key = Object.keys(env).sort().find(name => name.toUpperCase() === 'PATH');
  return (key ? env[key] ?? '' : '').split(hostDelimiter).map(entry => entry.trim()).filter(Boolean);
}

/** Whether a person-supplied path may be tried at all; the check never runs a shell. */
const hasControlCharacter = (value: string) => /[\x00-\x1f\x7f]/.test(value);

/** Checks one executable the way a scan would use it, and returns what to run and its version; says in a `ProviderUnavailableError` why it cannot be used. */
export async function validateExecutable(providerId: ProviderId, path: string, env: NodeJS.ProcessEnv, ports: ExecutablePorts = executablePorts, timeoutMs?: number): Promise<{ resolved: string; version: string }> {
  const native = providerNatives[providerId];
  const absolute = ports.platform === 'win32' ? win32.isAbsolute(path) : isAbsolute(path);
  if (!absolute || hasControlCharacter(path) || path.length > 1024) throw providerFailure.notAbsolute(path.replace(/[\x00-\x1f\x7f]/g, ''));
  if (!ports.files.isFile(path)) throw providerFailure.notAFile(path);
  const resolved = ports.platform === 'win32' ? resolveWindowsNativeExecutable(path, native.npmEntry, env, ports.files) : path;
  return { resolved, version: await checkNativeVersion(resolved, env, native.spec, ports.probe, timeoutMs) };
}

/** Every program of this name the Host can find, each checked with its version. Only paths and versions leave the Host. */
export async function listCandidates(providerId: ProviderId, env: NodeJS.ProcessEnv, ports: ExecutablePorts = executablePorts, current: readonly string[] = []): Promise<HostProviderCandidate[]> {
  const native = providerNatives[providerId], windows = ports.platform === 'win32';
  const join_ = windows ? win32.join : join;
  const names = windows ? [`${native.command}.exe`, `${native.command}.cmd`] : [native.command];
  const key = (path: string) => windows ? path.toLowerCase() : path;
  const onPath = pathDirectories(env, ports.platform);
  const onPathKeys = new Set(onPath.map(key));
  const places = [...onPath.map(directory => ({ directory, source: 'path' as const })), ...knownDirectories(ports.platform, env).filter(directory => !onPathKeys.has(key(directory))).map(directory => ({ directory, source: 'known' as const }))];
  const found: { path: string; source: 'path' | 'known' }[] = [], seen = new Set<string>();
  for (const { directory, source } of places) for (const name of names) {
    const path = join_(directory, name);
    if (seen.has(key(path)) || !ports.files.isFile(path) || (!windows && !ports.files.isExecutable(path))) continue;
    seen.add(key(path)); found.push({ path, source });
  }
  const chosen = found.slice(0, candidateLimit), currentKeys = new Set(current.map(key));
  const candidates: HostProviderCandidate[] = new Array(chosen.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(probesAtOnce, chosen.length) }, async () => {
    while (next < chosen.length) {
      const index = next++, { path, source } = chosen[index]!;
      const candidate: HostProviderCandidate = { path, source };
      let resolved: string | undefined;
      try { ({ resolved, version: candidate.version } = await validateExecutable(providerId, path, env, ports, candidateTimeoutMs)); }
      catch (error) {
        if (!(error instanceof ProviderUnavailableError)) throw error;
        candidate.reasonCode = error.code as HostProviderCandidate['reasonCode'];
        if (Object.keys(error.data).length) candidate.reasonData = error.data;
      }
      if (currentKeys.has(key(path)) || (resolved !== undefined && currentKeys.has(key(resolved)))) candidate.current = true;
      candidates[index] = candidate;
    }
  }));
  return candidates;
}
