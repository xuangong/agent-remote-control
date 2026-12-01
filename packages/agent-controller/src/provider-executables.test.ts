import { expect, it } from 'vitest';
import { ProviderUnavailableError } from './provider-failure.js';
import { candidateLimit, candidateTimeoutMs, knownDirectories, listCandidates, validateExecutable, type ExecutablePorts } from './provider-executables.js';

/** A fake machine: `files` are the paths that exist, `versions` what each program prints for --version. */
function machine(platform: NodeJS.Platform, files: string[], versions: Record<string, string | Error> = {}) {
  const existing = new Set(files.map(path => platform === 'win32' ? path.toLowerCase() : path));
  const exists = (path: string) => existing.has(platform === 'win32' ? path.toLowerCase() : path);
  const runs: Array<{ file: string; args: string[]; timeout: number }> = [];
  let active = 0, peak = 0;
  const ports: ExecutablePorts = {
    platform,
    files: { isFile: exists, isExecutable: exists },
    probe: {
      platform,
      async execFile(file, args, options) {
        runs.push({ file, args, timeout: options.timeout }); active++; peak = Math.max(peak, active);
        await Promise.resolve(); active--;
        const answer = versions[args[0]?.endsWith('.js') ? args[0] : file];
        if (answer === undefined) throw Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' });
        if (answer instanceof Error) throw answer;
        return { stdout: answer, stderr: '' };
      },
    },
  };
  return { ports, runs, peak: () => peak };
}
const failure = async (promise: Promise<unknown>) => { try { await promise; } catch (error) { return error as ProviderUnavailableError; } throw new Error('expected a failure'); };
const claude = (version: string) => `${version} (Claude Code)\n`;

it('knows where each platform keeps command line programs beside the PATH', () => {
  expect(knownDirectories('win32', { USERPROFILE: 'C:\\Users\\a', APPDATA: 'C:\\Users\\a\\AppData\\Roaming', LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local' })).toEqual([
    'C:\\Users\\a\\.local\\bin', 'C:\\Users\\a\\AppData\\Roaming\\npm', 'C:\\Users\\a\\.opencode\\bin', 'C:\\Users\\a\\AppData\\Local\\Microsoft\\WinGet\\Links']);
  expect(knownDirectories('darwin', { HOME: '/Users/a' })).toContain('/opt/homebrew/bin');
  expect(knownDirectories('linux', { HOME: '/home/a' })).toContain('/home/a/.local/bin');
  expect(knownDirectories('linux', {})).toEqual(['/usr/local/bin', '/usr/bin', '/home/linuxbrew/.linuxbrew/bin']);
});

it('lists Windows candidates from the PATH and the known folders, each with its version or the reason it cannot be used', async () => {
  const home = 'C:\\Users\\a';
  const exe = `${home}\\.local\\bin\\claude.exe`, shim = `${home}\\AppData\\Roaming\\npm\\claude.cmd`;
  const fake = machine('win32', [exe, shim], { [exe]: claude('2.1.250') });
  const env = { Path: `C:\\Windows;${home}\\.local\\bin`, USERPROFILE: home, APPDATA: `${home}\\AppData\\Roaming` };
  const candidates = await listCandidates('claude', env, fake.ports, []);
  expect(candidates).toEqual([
    { path: exe, source: 'path', version: '2.1.250' },
    { path: shim, source: 'known', reasonCode: 'shim_entry_missing' },
  ]);
});

it('uses a Windows shim whose npm package is present', async () => {
  const shim = 'C:\\Users\\a\\AppData\\Roaming\\npm\\claude.cmd', entry = 'C:\\Users\\a\\AppData\\Roaming\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js';
  const fake = machine('win32', [shim, entry], { [entry]: claude('2.1.250') });
  const found = await listCandidates('claude', { PATH: 'C:\\Users\\a\\AppData\\Roaming\\npm' }, fake.ports, []);
  expect(found).toEqual([{ path: shim, source: 'path', version: '2.1.250' }]);
  expect(fake.runs[0]).toMatchObject({ file: process.execPath, args: [entry, '--version'] });
});

it('marks the one in use, lists a path once however it is spelled, and flags an older version', async () => {
  const fake = machine('win32', ['C:\\Tools\\claude.exe'], { 'C:\\Tools\\claude.exe': claude('2.1.100') });
  const found = await listCandidates('claude', { PATH: 'C:\\Tools;c:\\tools' }, fake.ports, ['c:\\tools\\claude.exe']);
  expect(found).toEqual([{ path: 'C:\\Tools\\claude.exe', source: 'path', current: true, reasonCode: 'version_too_old', reasonData: { found: '2.1.100', minimum: '2.1.247' } }]);
});

it('finds Unix programs only where they can be run, in PATH order and then known folders', async () => {
  const fake = machine('linux', ['/usr/bin/claude', '/opt/x/claude', '/home/a/.local/bin/claude'], { '/usr/bin/claude': claude('2.1.250'), '/home/a/.local/bin/claude': claude('2.1.251'), '/opt/x/claude': claude('2.1.249') });
  fake.ports.files.isExecutable = path => path !== '/opt/x/claude';
  const found = await listCandidates('claude', { PATH: '/opt/x:/usr/bin', HOME: '/home/a' }, fake.ports, []);
  expect(found.map(item => [item.path, item.source])).toEqual([['/usr/bin/claude', 'path'], ['/home/a/.local/bin/claude', 'known']]);
});

it('probes a few at a time with a short deadline and never more than the limit', async () => {
  const directories = Array.from({ length: 30 }, (_, index) => `/d${index}`);
  const files = directories.map(directory => `${directory}/claude`);
  const fake = machine('linux', files, Object.fromEntries(files.map(file => [file, claude('2.1.250')])));
  const found = await listCandidates('claude', { PATH: directories.join(':') }, fake.ports, []);
  expect(found).toHaveLength(candidateLimit);
  expect(fake.peak()).toBeLessThanOrEqual(4);
  expect(fake.runs.every(run => run.timeout === candidateTimeoutMs)).toBe(true);
});

it('reports a candidate that never answers as a failed check, not a failed listing', async () => {
  const fake = machine('linux', ['/usr/bin/claude'], { '/usr/bin/claude': Object.assign(new Error('Command failed: /usr/bin/claude --version'), { killed: true }) });
  expect(await listCandidates('claude', { PATH: '/usr/bin' }, fake.ports, [])).toEqual([{ path: '/usr/bin/claude', source: 'path', reasonCode: 'version_check_failed', reasonData: { timeoutSeconds: 8 } }]);
});

it('validates a typed path: absolute, a file, resolvable and new enough', async () => {
  const exe = 'C:\\Tools\\claude.exe', cmd = 'C:\\Tools\\npm\\claude.cmd';
  const fake = machine('win32', [exe, cmd], { [exe]: claude('2.1.250') });
  await expect(validateExecutable('claude', exe, {}, fake.ports)).resolves.toEqual({ resolved: exe, version: '2.1.250' });
  expect(await failure(validateExecutable('claude', 'claude', {}, fake.ports))).toMatchObject({ code: 'not_absolute' });
  expect(await failure(validateExecutable('claude', '..\\claude.exe', {}, fake.ports))).toMatchObject({ code: 'not_absolute' });
  expect(await failure(validateExecutable('claude', 'C:\\Tools\\missing.exe', {}, fake.ports))).toMatchObject({ code: 'not_a_file' });
  expect(await failure(validateExecutable('claude', cmd, {}, fake.ports))).toMatchObject({ code: 'shim_entry_missing' });
  const old = machine('win32', [exe], { [exe]: claude('2.1.1') });
  expect(await failure(validateExecutable('claude', exe, {}, old.ports))).toMatchObject({ code: 'version_too_old', data: { found: '2.1.1', minimum: '2.1.247' } });
});

it('refuses control characters in a typed path before touching the machine', async () => {
  const fake = machine('linux', ['/usr/bin/claude']);
  const error = await failure(validateExecutable('claude', '/usr/bin/claude\n--evil', {}, fake.ports));
  expect(error).toMatchObject({ code: 'not_absolute' });
  expect(error.message).not.toContain('\n');
  expect(fake.runs).toEqual([]);
});

it('applies each provider\'s own version rule', async () => {
  const fake = machine('linux', ['/bin/codex', '/bin/pi'], { '/bin/codex': 'codex-cli 0.147.0\n', '/bin/pi': '0.1.0\n' });
  expect(await failure(validateExecutable('codex', '/bin/codex', {}, fake.ports))).toMatchObject({ code: 'version_too_old', data: { minimum: '0.148.0' } });
  expect(await failure(validateExecutable('pi', '/bin/pi', {}, fake.ports))).toMatchObject({ code: 'version_too_old' });
});
