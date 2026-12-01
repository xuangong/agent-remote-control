import { execFile } from 'node:child_process';
import { win32 } from 'node:path';
import { promisify } from 'node:util';

export const registryPathUserKey = 'HKCU\\Environment';
export const registryPathMachineKey = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment';

/** Reads the raw `Path` value of a registry environment key; undefined when the key has none. */
export interface RegistryPort { read(key: string): Promise<string | undefined> }

type RegistryQuery = (file: string, args: string[], options: { windowsHide: true; timeout: number; encoding: 'utf8' }) => Promise<{ stdout: string }>;

/** The value of `Path` in `reg query` output, whichever string type it is stored as. */
export function parseRegistryPath(output: string): string | undefined {
  return /^\s+Path\s+REG_(?:EXPAND_)?SZ\s+(.+?)\s*$/im.exec(output)?.[1];
}

/** `reg.exe` run by its full path, never through a shell. A key that cannot be read has no value. */
export function createRegistryPort(env: NodeJS.ProcessEnv = process.env, run: RegistryQuery = promisify(execFile) as unknown as RegistryQuery): RegistryPort {
  const reg = win32.join(env.SystemRoot ?? env.SYSTEMROOT ?? 'C:\\Windows', 'System32', 'reg.exe');
  return { read: async key => { try { return parseRegistryPath((await run(reg, ['query', key, '/v', 'Path'], { windowsHide: true, timeout: 5000, encoding: 'utf8' })).stdout); } catch { return undefined; } } };
}

function expand(entry: string, env: NodeJS.ProcessEnv): string | undefined {
  let unresolved = false;
  const names = new Map(Object.keys(env).map(key => [key.toUpperCase(), key]));
  const value = entry.replace(/%([^%]+)%/g, (_match, name: string) => {
    const key = names.get(name.toUpperCase());
    if (key === undefined || !env[key]) { unresolved = true; return ''; }
    return env[key]!;
  });
  return unresolved ? undefined : value;
}

/** The process PATH followed by what the machine and the user registered since, without repeats. Entries are expanded; one that names an undefined variable is dropped. */
export function mergeWindowsPath(processPath: string, machine: string | undefined, user: string | undefined, env: NodeJS.ProcessEnv): string {
  const seen = new Set<string>(), merged: string[] = [];
  for (const source of [processPath, machine, user]) for (const raw of (source ?? '').split(';')) {
    const entry = expand(raw.trim().replace(/^"|"$/g, ''), env);
    if (!entry) continue;
    const identity = entry.replace(/[\\/]+$/, '').toLowerCase();
    if (seen.has(identity)) continue;
    seen.add(identity); merged.push(entry);
  }
  return merged.join(';');
}

/** The PATH a program started now would get: the Controller's own, plus folders installers registered after the Controller started. */
export async function windowsPathFromRegistry(env: NodeJS.ProcessEnv, registry: RegistryPort): Promise<string> {
  const key = Object.keys(env).sort().find(name => name.toUpperCase() === 'PATH');
  const [machine, user] = await Promise.all([registryPathMachineKey, registryPathUserKey].map(name => registry.read(name).catch(() => undefined)));
  return mergeWindowsPath(key ? env[key] ?? '' : '', machine, user, env);
}
