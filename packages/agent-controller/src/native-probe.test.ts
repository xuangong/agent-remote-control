import { expect, it } from 'vitest';
import { ProviderUnavailableError } from './provider-failure.js';
import { checkNativeVersion, compareVersions, searchedDirectories, versionTimeoutMs, type NativeProbePorts } from './native-probe.js';

const spec = { name: 'Claude Code', minimum: '2.1.247', parse: (output: string) => /^(\d+\.\d+\.\d+) \(Claude Code\)$/.exec(output.trim())?.[1] };
function ports(platform: NodeJS.Platform, run: NativeProbePorts['execFile'] = async () => ({ stdout: '2.1.250 (Claude Code)\n', stderr: '' })) {
  const calls: Array<{ file: string; args: string[]; timeout?: number; windowsHide?: boolean; shell?: unknown }> = [];
  const port: NativeProbePorts = { platform, execFile: async (file, args, options) => { calls.push({ file, args, ...options }); return run(file, args, options); } };
  return { port, calls };
}
const failure = async (promise: Promise<unknown>) => { try { await promise; } catch (error) { return error as ProviderUnavailableError; } throw new Error('expected a failure'); };

it('waits 15 seconds for a version on Windows and 5 seconds elsewhere', () => {
  expect(versionTimeoutMs('win32')).toBe(15_000);
  for (const platform of ['darwin', 'linux'] as const) expect(versionTimeoutMs(platform)).toBe(5_000);
});

it('runs the version check without a shell, hidden, with the platform timeout, and returns the version', async () => {
  const win = ports('win32'), mac = ports('darwin');
  expect(await checkNativeVersion('C:\\bin\\claude.exe', { PATH: 'C:\\bin' }, spec, win.port)).toBe('2.1.250');
  await checkNativeVersion('/usr/bin/claude', { PATH: '/usr/bin' }, spec, mac.port);
  expect(win.calls[0]).toMatchObject({ file: 'C:\\bin\\claude.exe', args: ['--version'], timeout: 15_000, windowsHide: true });
  expect(mac.calls[0]).toMatchObject({ timeout: 5_000 });
  expect(win.calls[0]!.shell).toBeUndefined();
});

it('says the executable is too old with the version found and the minimum', async () => {
  const error = await failure(checkNativeVersion('/usr/bin/claude', {}, spec, ports('linux', async () => ({ stdout: '2.1.246 (Claude Code)', stderr: '' })).port));
  expect(error).toBeInstanceOf(ProviderUnavailableError);
  expect(error).toMatchObject({ code: 'version_too_old', data: { found: '2.1.246', minimum: '2.1.247' } });
  expect(error.message).toBe('Claude Code 2.1.246 is older than the 2.1.247 this Controller needs.');
});

it('reports a timeout with the seconds waited, and never the command line', async () => {
  const slow = ports('win32', async () => { throw Object.assign(new Error('Command failed: C:\\secret\\claude.exe --version'), { killed: true, signal: 'SIGTERM', code: null }); });
  const error = await failure(checkNativeVersion('C:\\secret\\claude.exe', {}, spec, slow.port));
  expect(error).toMatchObject({ code: 'version_check_failed', data: { timeoutSeconds: 15 } });
  expect(error.message).toBe('Claude Code did not answer --version within 15 seconds.');
});

it('reports a non-zero exit with its code and none of the program output', async () => {
  const broken = ports('linux', async () => { throw Object.assign(new Error('Command failed'), { code: 3, stderr: 'TOKEN=abc', stdout: 'x' }); });
  const error = await failure(checkNativeVersion('/usr/bin/claude', {}, spec, broken.port));
  expect(error).toMatchObject({ code: 'version_check_failed', data: { exitCode: 3 } });
  expect(error.message).toBe('Claude Code exited with code 3 when asked for its version.');
  expect(JSON.stringify(error)).not.toContain('TOKEN');
});

it('reports output it cannot read as a failed check', async () => {
  const error = await failure(checkNativeVersion('/usr/bin/claude', {}, spec, ports('linux', async () => ({ stdout: 'hello', stderr: '' })).port));
  expect(error).toMatchObject({ code: 'version_check_failed' });
  expect(error.message).toBe('Claude Code did not report a version this Controller understands.');
});

it('reports a command that is not on PATH with the number of folders searched, and an absolute path without it', async () => {
  const missing = ports('linux', async () => { throw Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' }); });
  const onPath = await failure(checkNativeVersion('claude', { PATH: '/a:/b:/c' }, spec, missing.port));
  expect(onPath).toMatchObject({ code: 'not_found', data: { searched: 3 } });
  expect(onPath.message).toBe("Claude Code was not found on the Controller's PATH (3 folders searched).");
  const absolute = await failure(checkNativeVersion('/opt/claude', { PATH: '/a' }, spec, missing.port));
  expect(absolute).toMatchObject({ code: 'not_found', data: {} });
  expect(absolute.message).toBe('Claude Code was not found at /opt/claude.');
});

it('counts PATH folders case-insensitively by key and by the platform delimiter', () => {
  expect(searchedDirectories({ Path: 'C:\\a;C:\\b;;"C:\\c"' }, 'win32')).toBe(3);
  expect(searchedDirectories({ PATH: '/a:/b' }, 'linux')).toBe(2);
  expect(searchedDirectories({}, 'linux')).toBe(0);
});

it('compares dotted versions numerically', () => {
  expect(compareVersions('2.1.247', '2.1.247')).toBe(0);
  expect(compareVersions('2.10.0', '2.9.9')).toBeGreaterThan(0);
  expect(compareVersions('0.147.9', '0.148.0')).toBeLessThan(0);
});
