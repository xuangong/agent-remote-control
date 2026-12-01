import { execFile } from 'node:child_process';
import { delimiter as hostDelimiter, isAbsolute, win32 } from 'node:path';
import { promisify } from 'node:util';
import { nativeInvocation } from './platform/executables/index.js';
import { ProviderUnavailableError, providerFailure } from './provider-failure.js';

/** What a native program's version check needs from the machine; replaced in tests. */
export interface NativeProbePorts {
  platform: NodeJS.Platform;
  execFile(file: string, args: string[], options: { timeout: number; windowsHide: true; env: NodeJS.ProcessEnv }): Promise<{ stdout: string; stderr: string }>;
}
export const nativeProbePorts: NativeProbePorts = { platform: process.platform, execFile: (file, args, options) => promisify(execFile)(file, args, options) };

/** A cold start of a Windows CLI (antivirus scan, npm shim) can take longer than anywhere else. */
export const versionTimeoutMs = (platform: NodeJS.Platform): number => platform === 'win32' ? 15_000 : 5_000;

export function compareVersions(left: string, right: string): number {
  const a = left.split('.').map(Number), b = right.split('.').map(Number);
  for (let index = 0; index < Math.max(a.length, b.length); index++) if ((a[index] ?? 0) !== (b[index] ?? 0)) return (a[index] ?? 0) - (b[index] ?? 0);
  return 0;
}

/** How many folders the PATH names; the Windows key may be spelled `Path`. */
export function searchedDirectories(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): number {
  const key = Object.keys(env).sort().find(name => name.toUpperCase() === 'PATH');
  return (key ? env[key] ?? '' : '').split(platform === 'win32' ? ';' : hostDelimiter).map(entry => entry.trim().replace(/^"|"$/g, '')).filter(Boolean).length;
}

export interface NativeVersionSpec {
  /** The product's name, as the person knows it. */
  name: string;
  minimum: string;
  /** The version in the program's `--version` output, or undefined when it does not look like this product. */
  parse(stdout: string, stderr: string): string | undefined;
  /** A product that starts slowly everywhere waits at least this long. */
  minimumTimeoutMs?: number;
  /** Whether a parsed version may run; defaults to `minimum` or newer. */
  accepts?(version: string): boolean;
}

/** Runs `<executable> --version` and returns the version, or says in a `ProviderUnavailableError` why this executable cannot be used. */
export async function checkNativeVersion(executable: string, env: NodeJS.ProcessEnv, spec: NativeVersionSpec, ports: NativeProbePorts = nativeProbePorts, timeoutMs?: number): Promise<string> {
  const timeout = timeoutMs ?? Math.max(spec.minimumTimeoutMs ?? 0, versionTimeoutMs(ports.platform));
  let output: { stdout: string; stderr: string };
  try {
    const [file, args] = nativeInvocation(executable, ['--version']);
    const result = await ports.execFile(file, args, { timeout, windowsHide: true, env });
    output = result;
  } catch (error) {
    if (error instanceof ProviderUnavailableError) throw error;
    const failed = error as { code?: unknown; killed?: unknown };
    if (failed.code === 'ENOENT') {
      const explicit = isAbsolute(executable) || win32.isAbsolute(executable) || /[/\\]/.test(executable);
      throw providerFailure.notFound(spec.name, explicit ? { path: executable } : { searched: searchedDirectories(env, ports.platform) });
    }
    if (failed.killed === true || failed.code === 'ETIMEDOUT') throw providerFailure.versionTimedOut(spec.name, timeout / 1000);
    if (typeof failed.code === 'number') throw providerFailure.versionExited(spec.name, failed.code);
    throw providerFailure.versionUnreadable(spec.name);
  }
  const version = spec.parse(output.stdout, output.stderr);
  if (!version) throw providerFailure.versionUnreadable(spec.name);
  if (!(spec.accepts?.(version) ?? compareVersions(version, spec.minimum) >= 0)) throw providerFailure.versionTooOld(spec.name, version, spec.minimum);
  return version;
}
