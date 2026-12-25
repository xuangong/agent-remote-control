import { PROTOCOL_VERSION } from '@orchardworks/agent-remote-protocol';
import { mkdtemp, readFile, readdir, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { requestLauncherRestart, RETRY_BASE_MS, commandFailure, ControllerUpdateStepError, controllerNpm, createControllerUpdater, installControllerRelease, pruneControllerPackages, refreshInstalledLauncher, removeUnusedClaudeRuntime } from './controller-update.js';
const roots: string[] = [];
afterEach(async () => { vi.useRealTimers(); for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
async function directory() { const root = await mkdtemp(join(tmpdir(), 'controller-update-')); roots.push(root); return root; }
const identity = { version: '0.1.0', revision: 'a'.repeat(40), platform: 'darwin', arch: 'arm64', nodeMajor: 22, remoteUpdate: true };
const release = { protocolVersion: '1.8.0', version: '0.2.0', revision: 'b'.repeat(40), asset: 'orchardworks-agent-remote-controller-0.2.0.tgz', sha256: 'c'.repeat(64), nodeMajor: 22, platforms: ['darwin-arm64'] };
it.each(['darwin-arm64', 'win32-x64', 'linux-x64', 'linux-arm64'])('activates a verified %s update immediately and deduplicates retries', async platform => {
  const [os, arch] = platform.split('-');
  const stateDir = await directory(); let installations = 0;
  const beginRestart = vi.fn(() => true), restart = vi.fn();
  const updater = createControllerUpdater({ stateDir, identity: { ...identity, platform: os!, arch: arch! },
    release: async () => ({ ...release, platforms: [platform] }),
    install: async () => { installations++; }, beginRestart, restart });
  try {
    await updater.request('0.2.0', 'operation-one');
    await expect.poll(() => restart.mock.calls.length).toBe(1);
    expect(restart).toHaveBeenCalledWith('0.2.0', false, 'operation-one');
    expect(beginRestart).toHaveBeenCalledTimes(1);
    await updater.request('0.2.0', 'operation-one');
    await expect(updater.request('0.2.0', 'operation-two')).rejects.toThrow('already pending');
    expect(installations).toBe(1); expect(restart).toHaveBeenCalledTimes(1);
    expect(JSON.parse(await readFile(join(stateDir, 'controller-updates/status.json'), 'utf8'))).toMatchObject({ phase: 'restarting', operationId: 'operation-one' });
  } finally { await updater.close(); }
});
it('fails explicitly when restart admission is unavailable instead of polling indefinitely', async () => {
  const beginRestart = vi.fn(() => false), restart = vi.fn();
  const updater = createControllerUpdater({ stateDir: await directory(), identity,
    release: async () => release, install: async () => {}, beginRestart, restart });
  try {
    await updater.request('0.2.0', 'operation-one');
    await expect.poll(() => updater.status()).toMatchObject({ phase: 'failed', message: expect.stringContaining('already stopping') });
    expect(beginRestart).toHaveBeenCalledTimes(1);
    expect(restart).not.toHaveBeenCalled();
  } finally { await updater.close(); }
});
it('reports a failed download without stopping the running Controller and allows explicit retry after its back-off', async () => {
  const stateDir = await directory(); let attempts = 0; const restart = vi.fn(); let now = 1_000_000;
  const updater = createControllerUpdater({ stateDir, identity, release: async () => release, now: () => now,
    install: async () => { attempts++; throw new Error('Network unavailable'); }, beginRestart: () => true, restart });
  try {
    await updater.request('0.2.0', 'operation-one');
    await expect.poll(async () => (await updater.status()).phase).toBe('failed');
    expect(restart).not.toHaveBeenCalled();
    now += RETRY_BASE_MS;
    await updater.request('0.2.0', 'operation-one');
    await expect.poll(() => attempts).toBe(2);
    await expect(updater.request('0.1.0', 'operation-old')).rejects.toThrow();
  } finally { await updater.close(); }
});
it('backs off repeated failures of one version: a retry inside the wait answers with the failure and installs nothing', async () => {
  const stateDir = await directory(); let attempts = 0; let now = 1_000_000;
  const updater = createControllerUpdater({ stateDir, identity, release: async () => release, now: () => now,
    install: async () => { attempts++; throw new Error('Controller update failed at install: exit code 1\nnpm error code ENOTCACHED'); }, beginRestart: () => true, restart: vi.fn() });
  try {
    await updater.request('0.2.0', 'operation-one');
    await expect.poll(() => updater.status()).toMatchObject({ phase: 'failed', failures: 1, retryAfter: now + RETRY_BASE_MS,
      message: expect.stringContaining('npm error code ENOTCACHED') });
    for (const operation of ['operation-one', 'operation-two']) expect(await updater.request('0.2.0', operation)).toMatchObject({ phase: 'failed', failures: 1 });
    expect(attempts).toBe(1);
    now += RETRY_BASE_MS;
    await updater.request('0.2.0', 'operation-one');
    await expect.poll(() => updater.status()).toMatchObject({ phase: 'failed', failures: 2, retryAfter: now + 2 * RETRY_BASE_MS });
    now += RETRY_BASE_MS;
    expect(await updater.request('0.2.0', 'operation-one')).toMatchObject({ phase: 'failed', failures: 2 });
    expect(attempts).toBe(2);
    // The wait survives a restart of the Controller: it is read back from the saved status.
    await updater.close();
    const restarted = createControllerUpdater({ stateDir, identity, release: async () => release, now: () => now,
      install: async () => { attempts++; }, beginRestart: () => true, restart: vi.fn() });
    expect(await restarted.request('0.2.0', 'operation-three')).toMatchObject({ phase: 'failed', failures: 2 });
    expect(attempts).toBe(2);
    await restarted.close();
  } finally { await updater.close(); }
});
it('rejects tampered packages before npm or any current installation is changed', async () => {
  const root = await directory(); await mkdir(join(root, 'controller-updates')); await writeFile(join(root, 'controller-updates/current.json'), '{"version":"0.1.0"}');
  await expect(installControllerRelease(root, release, (async () => new Response('not-the-package')) as typeof fetch)).rejects.toThrow('checksum');
  expect(await readFile(join(root, 'controller-updates/current.json'), 'utf8')).toBe('{"version":"0.1.0"}');
});
it('reopens admission when launcher activation fails', async () => {
  const stateDir = await directory(); let draining = false;
  const updater = createControllerUpdater({ stateDir, identity, release: async () => release, install: async () => {},
    beginRestart: () => { draining = true; return true; }, cancelRestart: () => { draining = false; },
    restart: async () => { throw new Error('Launcher disconnected'); } });
  try {
    await updater.request('0.2.0', 'operation-one');
    await expect.poll(async () => (await updater.status()).phase).toBe('failed');
    expect(draining).toBe(false);
  } finally { await updater.close(); }
});
it('keeps the Controller running when a failed update cannot persist its status', async () => {
  const stateDir = await directory(); const restart = vi.fn();
  const updater = createControllerUpdater({ stateDir, identity, release: async () => release,
    install: async () => {
      const path = join(stateDir, 'controller-updates/status.json');
      await rm(path); await mkdir(path);
      throw new Error('Installation failed');
    }, beginRestart: () => true, restart });
  try {
    await updater.request('0.2.0', 'operation-one');
    await expect.poll(() => updater.status(), { timeout: 3000 }).toMatchObject({ phase: 'failed', message: expect.stringContaining('could not be saved') });
    expect(restart).not.toHaveBeenCalled();
  } finally { await updater.close(); }
});
it.each(['', 'bound-installation'])('accepts a later version after observing legacy activation on %s', async installationId => {
  const stateDir = await directory(); const path = join(stateDir, 'controller-updates/status.json');
  await mkdir(join(stateDir, 'controller-updates'));
  const prior = { phase: 'restarting', version: '0.2.0', operationId: 'previous-update', updatedAt: Date.now() };
  await writeFile(path, JSON.stringify(prior));
  const updater = createControllerUpdater({ stateDir, installationId, identity: { ...identity, version: '0.2.0' },
    release: async () => ({ ...release, version: '0.3.0' }), install: async () => {}, beginRestart: () => true, restart: () => {} });
  try {
    expect((await updater.status()).phase).toBe('restarting');
    await writeFile(path, JSON.stringify({ ...prior, phase: 'succeeded' }));
    expect((await updater.status()).phase).toBe('succeeded');
    expect((await updater.operation(prior.operationId)).outcome).toBe('unknown');
    await expect(updater.request(prior.version, prior.operationId, true)).rejects.toThrow('unknown');
    expect((await updater.request('0.3.0', 'next-update')).version).toBe('0.3.0');
    await expect.poll(async () => (await updater.status()).phase).toBe('restarting');
  } finally { await updater.close(); }
});

it.each(['bin/node_modules/npm', 'lib/node_modules/npm', 'share/nodejs/npm', 'share/npm'])(
  'finds npm in the %s installation layout without relying on PATH', async layout => {
    const root = await directory();
    const npm = join(root, layout, 'bin/npm-cli.js');
    await mkdir(join(root, layout, 'bin'), { recursive: true });
    await writeFile(npm, '');
    expect(await controllerNpm(join(root, 'bin/node'))).toBe(npm);
  });
it('fails explicitly when the Node installation has no npm', async () => {
  await expect(controllerNpm(join(await directory(), 'bin/node'))).rejects.toThrow('Install npm');
});

it('clean install activates fresh files immediately even for the current version', async () => {
  const root = await directory();
  const install = vi.fn(async () => {}), restart = vi.fn();
  const updater = createControllerUpdater({ stateDir: root, identity: { ...identity, version: release.version },
    release: async () => release, install, beginRestart: () => true, restart });
  try {
    await updater.request(release.version, 'clean-install-intent', true);
    await expect.poll(() => restart.mock.calls.length).toBe(1);
    expect(install).toHaveBeenCalledWith(release, true);
    expect(restart).toHaveBeenCalledWith(release.version, true, 'clean-install-intent');
    expect((await updater.status()).phase).toBe('restarting');
  } finally { await updater.close(); }
});

it('installs across a session protocol change while retaining platform checks', async () => {
  const stateDir = await directory();
  const restart = vi.fn();
  const updater = createControllerUpdater({ stateDir, identity,
    release: async () => ({ ...release, protocolVersion: '1.8.0' }),
    install: async () => {}, beginRestart: () => true, restart });
  try {
    await updater.request(release.version, 'protocol-upgrade');
    await expect.poll(async () => (await updater.status()).phase).toBe('restarting');
    await expect.poll(() => restart.mock.calls.length).toBe(1);
    expect(restart).toHaveBeenCalledWith(release.version, false, 'protocol-upgrade');
  } finally { await updater.close(); }
});

async function installed(stateDir: string, names: string[], saved?: string, status?: string) {
  for (const name of names) await mkdir(join(stateDir, 'controller-updates/packages', name, 'node_modules'), { recursive: true });
  if (saved) await writeFile(join(stateDir, 'controller-updates/current.json'), JSON.stringify({ version: saved }));
  if (status) await writeFile(join(stateDir, 'controller-updates/status.json'), JSON.stringify({ phase: status }));
  return async () => (await readdir(join(stateDir, 'controller-updates/packages'))).sort();
}
it('prunes releases older than the newest previous one once the running release is committed', async () => {
  const stateDir = await directory();
  const names = ['0.2.9', '0.2.10', '0.2.53', '0.2.54', '0.2.55', '0.2.56', '0.2.52.local-72e55b16', '0.2.57.staging-abc', '0.2.55.clean-backup'];
  const remaining = await installed(stateDir, names, '0.2.55', 'succeeded');
  expect((await pruneControllerPackages(stateDir, '0.2.55')).sort()).toEqual(['0.2.10', '0.2.53', '0.2.9']);
  expect(await remaining()).toEqual(['0.2.52.local-72e55b16', '0.2.54', '0.2.55', '0.2.55.clean-backup', '0.2.56', '0.2.57.staging-abc']);
  expect(await pruneControllerPackages(stateDir, '0.2.55')).toEqual([]);
});
it.each([
  ['the launcher has not committed the running release', '0.2.54', 'succeeded'],
  ['an update is in progress', '0.2.55', 'downloading'],
  ['an activation is in progress', '0.2.55', 'restarting'],
])('keeps every release while %s', async (_case, saved, status) => {
  const stateDir = await directory();
  const remaining = await installed(stateDir, ['0.2.53', '0.2.54', '0.2.55'], saved, status);
  expect(await pruneControllerPackages(stateDir, '0.2.55')).toEqual([]);
  expect(await remaining()).toEqual(['0.2.53', '0.2.54', '0.2.55']);
});
it('keeps every release while a clean reinstall journal awaits recovery', async () => {
  const stateDir = await directory();
  const remaining = await installed(stateDir, ['0.2.53', '0.2.54', '0.2.55'], '0.2.55', 'succeeded');
  await writeFile(join(stateDir, 'controller-updates/reinstall.json'), JSON.stringify({ version: '0.2.55' }));
  expect(await pruneControllerPackages(stateDir, '0.2.55')).toEqual([]);
  expect(await remaining()).toEqual(['0.2.53', '0.2.54', '0.2.55']);
});

async function launchers(saved = '0.2.57') {
  const stateDir = await directory();
  const bootstrap = join(stateDir, 'bootstrap/dist'), release = join(stateDir, 'controller-updates/packages/0.2.57/dist');
  await mkdir(bootstrap, { recursive: true }); await mkdir(release, { recursive: true });
  await writeFile(join(bootstrap, 'cli.js'), 'bootstrap cli'); await writeFile(join(bootstrap, 'launcher.js'), 'old launcher');
  await writeFile(join(release, 'launcher.js'), 'new launcher');
  await writeFile(join(stateDir, 'controller-updates/current.json'), JSON.stringify({ version: saved }));
  return { stateDir, installed: join(bootstrap, 'launcher.js'), release: join(release, 'launcher.js') };
}
it('replaces the installed launcher with a checked release launcher and keeps the previous one', async () => {
  const f = await launchers(); const checked: string[] = [];
  const check = async (launcher: string) => { checked.push(launcher); return '{"ok":true}\n'; };
  expect(await refreshInstalledLauncher({ ...f, runningVersion: '0.2.57', check })).toBe('replaced');
  expect(checked).toEqual([f.release]);
  expect(await readFile(f.installed, 'utf8')).toBe('new launcher');
  expect(await readFile(f.installed + '.previous', 'utf8')).toBe('old launcher');
  expect(await refreshInstalledLauncher({ ...f, runningVersion: '0.2.57', check })).toBe('current');
  expect(checked).toHaveLength(1);
});
it('leaves the installed launcher alone unless the running release is committed and its launcher passes the check', async () => {
  const uncommitted = await launchers('0.2.56');
  expect(await refreshInstalledLauncher({ ...uncommitted, runningVersion: '0.2.57', check: async () => '{"ok":true}' })).toBe('skipped');
  const f = await launchers();
  expect(await refreshInstalledLauncher({ ...f, installed: undefined, runningVersion: '0.2.57' })).toBe('skipped');
  expect(await refreshInstalledLauncher({ ...f, installed: f.release, runningVersion: '0.2.57' })).toBe('skipped');
  await expect(refreshInstalledLauncher({ ...f, runningVersion: '0.2.57', check: async () => { throw new Error('crashed'); } })).rejects.toThrow('crashed');
  await expect(refreshInstalledLauncher({ ...f, runningVersion: '0.2.57', check: async () => '{"ok":false}' })).rejects.toThrow('could not read');
  expect(await readFile(f.installed, 'utf8')).toBe('old launcher');
  await expect(readFile(f.installed + '.previous')).rejects.toMatchObject({ code: 'ENOENT' });
});

it('removes only the Claude SDK platform runtime from an installed release', async () => {
  const nodeModules = join(await directory(), 'node_modules');
  for (const name of ['@anthropic-ai/claude-agent-sdk', '@anthropic-ai/claude-agent-sdk-darwin-arm64', '@anthropic-ai/claude-agent-sdk-linux-x64-musl', '@anthropic-ai/sdk', '@github/copilot-darwin-arm64'])
    await mkdir(join(nodeModules, name), { recursive: true });
  await removeUnusedClaudeRuntime(nodeModules);
  expect((await readdir(join(nodeModules, '@anthropic-ai'))).sort()).toEqual(['claude-agent-sdk', 'sdk']);
  expect(await readdir(join(nodeModules, '@github'))).toEqual(['copilot-darwin-arm64']);
  await removeUnusedClaudeRuntime(join(nodeModules, 'missing'));
});

it('names the failed step and keeps the end of what the tool printed', () => {
  const npmOutput = ['npm http fetch GET https://mirrors.example/npm/zod attempt 1 failed', ...Array.from({ length: 20 }, (_, index) => `npm verbose line ${index}`),
    'npm error code ETIMEDOUT', 'npm error network request to https://mirrors.example/npm/zod failed'].join('\n');
  const timedOut = commandFailure(Object.assign(new Error('Command failed'), { killed: true, signal: 'SIGTERM', stderr: npmOutput }), 240000);
  expect(timedOut.split('\n')[0]).toBe('timed out after 240 s');
  expect(timedOut).toContain('npm error network request to https://mirrors.example/npm/zod failed');
  expect(timedOut).not.toContain('attempt 1 failed');
  expect(commandFailure(Object.assign(new Error('Command failed'), { code: 1, stderr: '', stdout: 'Error: Cannot find module zod' }), 1000))
    .toBe('exit code 1\nError: Cannot find module zod');
  expect(commandFailure(Object.assign(new Error('spawn node ENOENT'), { code: 'ENOENT' }), 1000)).toBe('ENOENT: spawn node ENOENT');
  const verbose = commandFailure({ code: 1, stderr: 'npm warn ' + 'x'.repeat(5000) + '\nnpm error code TAR_BAD_ARCHIVE' }, 240000);
  const failed = new ControllerUpdateStepError('install', verbose);
  expect(failed.message).toMatch(/^Controller update failed at install: exit code 1\n….*\nnpm error code TAR_BAD_ARCHIVE$/);
  expect(failed.message.length).toBeLessThanOrEqual(900);
  const long = new ControllerUpdateStepError('install', 'x'.repeat(5000) + 'npm error the real cause');
  expect(long.message.startsWith('Controller update failed at install: …')).toBe(true);
  expect(long.message.endsWith('npm error the real cause')).toBe(true);
  expect(long.message.length).toBeLessThanOrEqual(1000);
});
it('reports the download step with the HTTP status when the release download fails', async () => {
  await expect(installControllerRelease(await directory(), release, (async () => new Response('missing', { status: 404 })) as typeof fetch))
    .rejects.toThrow('Controller update failed at download: HTTP 404');
});

it('names the download URL and the network cause when the release download fails or stops', async () => {
  const refused = Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('connect ECONNREFUSED 140.82.112.3:443'), { code: 'ECONNREFUSED' }) });
  await expect(installControllerRelease(await directory(), release, (async () => { throw refused; }) as typeof fetch))
    .rejects.toThrow(/^Controller update failed at download: Could not fetch https:\/\/github\.com\/.*controller-v0\.2\.0\/orchardworks-agent-remote-controller-0\.2\.0\.tgz: connection refused \(ECONNREFUSED: connect ECONNREFUSED 140\.82\.112\.3:443\)\./);
  const reset = Object.assign(new TypeError('terminated'), { cause: Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' }) });
  const stopping = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array([1])); }, pull() { throw reset; } });
  await expect(installControllerRelease(await directory(), release, (async () => new Response(stopping)) as typeof fetch))
    .rejects.toThrow(/at download: The download of https:\/\/github\.com\/\S+ stopped: connection reset \(UND_ERR_SOCKET: other side closed\)\./);
});

it('rejects before download and rechecks before activation if the owner pin changes', async () => {
  let ready = false;
  const lookup = vi.fn(async () => release);
  const beginRestart = vi.fn(() => true);
  const updater = createControllerUpdater({ stateDir: await directory(), identity, release: lookup,
    checkOwnerKey: async () => { if (!ready) throw new Error('owner key mismatch'); },
    install: async () => { ready = false; }, beginRestart, restart: vi.fn() });
  try {
    await expect(updater.request('0.2.0', 'initial-request')).rejects.toThrow('owner key mismatch');
    await expect(updater.request('0.2.0', 'refused-request')).rejects.toMatchObject({
      receipt: { operationId: 'refused-request', version: '0.2.0', dispatched: false, code: 'owner_key_required' },
    });
    expect(lookup).not.toHaveBeenCalled();
    expect((await updater.status()).phase).toBe('idle');
    ready = true;
    await updater.request('0.2.0', 'second-request');
    await expect.poll(() => updater.status()).toMatchObject({ phase: 'failed', operationId: 'second-request', message: 'owner key mismatch' });
    expect(beginRestart).not.toHaveBeenCalled();
  } finally { await updater.close(); }
});

it('keeps uncertain activation bound to its installation, version and install mode across later operations', async () => {
  const stateDir = await directory();
  const install = vi.fn(async () => {});
  const options = { stateDir, installationId: 'installation-A', identity, install, beginRestart: () => true,
    release: async (version: string) => ({ ...release, version }), restart: () => { throw new Error('Lost acknowledgement'); } };
  const first = createControllerUpdater(options);
  await first.request('0.2.0', 'uncertain-one');
  await expect.poll(() => first.status()).toMatchObject({ phase: 'failed' });
  await first.close();
  const second = createControllerUpdater(options);
  const path = join(stateDir, 'controller-updates/status.json');
  const snapshot = await readFile(path, 'utf8');
  expect(await second.operation('uncertain-one')).toMatchObject({ outcome: 'unknown', version: '0.2.0', clean: false });
  expect(await readFile(path, 'utf8')).toBe(snapshot);
  expect(await createControllerUpdater({ ...options, installationId: 'installation-B' }).operation('uncertain-one')).toEqual({ outcome: 'unknown' });
  await second.request('0.3.0', 'later-operation');
  await expect.poll(() => second.status()).toMatchObject({ phase: 'failed' });
  await second.close();
  const third = createControllerUpdater(options);
  expect(await third.operation('uncertain-one')).toMatchObject({ outcome: 'unknown', version: '0.2.0' });
  await expect(third.request('0.2.0', 'uncertain-one')).rejects.toThrow('unknown');
  await expect(third.request('0.4.0', 'uncertain-one')).rejects.toThrow('different target');
  await expect(third.request('0.2.0', 'uncertain-one', true)).rejects.toThrow('different target');
  expect(install).toHaveBeenCalledTimes(2);
});

it('keeps an unbound legacy record after a later refusal and allows explicit retry before activation', async () => {
  const stateDir = await directory();
  let now = 1;
  const install = vi.fn(async () => {});
  const options = { stateDir, identity, install, now: () => now, release: async (version: string) => ({ ...release, version }),
    beginRestart: () => false, restart: vi.fn() };
  const path = join(stateDir, 'controller-updates/status.json');
  await mkdir(join(stateDir, 'controller-updates'));
  await writeFile(path, JSON.stringify({ phase: 'succeeded', operationId: 'legacy-done', version: '0.2.0', updatedAt: 0 }));
  const updater = createControllerUpdater(options);
  await updater.request('0.3.0', 'refused-one');
  await expect.poll(() => updater.status()).toMatchObject({ phase: 'failed' });
  await updater.close();
  const next = createControllerUpdater(options);
  expect(await next.operation('refused-one')).toMatchObject({ outcome: 'absent' });
  expect(await next.operation('legacy-done')).toMatchObject({ outcome: 'unknown', version: '0.2.0' });
  await expect(next.request('0.2.0', 'legacy-done')).rejects.toThrow('unknown');
  now += RETRY_BASE_MS;
  await next.request('0.3.0', 'refused-one');
  await expect.poll(() => next.status()).toMatchObject({ phase: 'failed', failures: 2 });
  await next.close();
  expect(install).toHaveBeenCalledTimes(2);
});

it('writes intent before dispatch and retains it when another writer replaces the latest snapshot', async () => {
  const stateDir = await directory();
  const path = join(stateDir, 'controller-updates/status.json');
  const options = { stateDir, identity, installationId: 'installation-A', release: async () => release, install: vi.fn(),
    beginRestart: () => true, restart: vi.fn(async () => {
      await writeFile(path, JSON.stringify({ phase: 'idle', updatedAt: 1 }));
    }) };
  const updater = createControllerUpdater(options);
  await updater.request(release.version, 'before-dispatch');
  await expect.poll(() => options.restart.mock.calls.length).toBe(1);
  await updater.close();
  const restarted = createControllerUpdater(options);
  expect(await restarted.operation('before-dispatch')).toEqual({ outcome: 'unknown', version: release.version, clean: false });
  await expect(restarted.request(release.version, 'before-dispatch')).rejects.toThrow('unknown');
  expect(options.install).toHaveBeenCalledTimes(1);
});

it('retains launcher success even when the acknowledgement is lost', async () => {
  const stateDir = await directory();
  const path = join(stateDir, 'controller-updates/status.json');
  const options = { stateDir, identity, installationId: 'installation-A', release: async () => release, install: vi.fn(),
    beginRestart: () => true, restart: async () => {
      const entry = JSON.parse(await readFile(path, 'utf8'));
      await writeFile(path, JSON.stringify({ ...entry, phase: 'succeeded' }));
      throw new Error('Lost acknowledgement');
    } };
  const updater = createControllerUpdater(options);
  await updater.request(release.version, 'late-failure');
  await expect.poll(() => updater.status()).toMatchObject({ phase: 'succeeded' });
  await updater.close();
  const restarted = createControllerUpdater(options);
  expect(await restarted.operation('late-failure')).toEqual({ outcome: 'applied', version: release.version, clean: false });
  const response = await restarted.request(release.version, 'late-failure');
  expect(response.phase).toBe('succeeded');
  expect(response).not.toHaveProperty('activation');
  expect(options.install).toHaveBeenCalledTimes(1);
});

it('treats unreadable receipts as unknown without dispatching or changing the record', async () => {
  const stateDir = await directory();
  const path = join(stateDir, 'controller-updates/status.json');
  await mkdir(join(stateDir, 'controller-updates'));
  await writeFile(path, '{');
  const install = vi.fn();
  const updater = createControllerUpdater({ stateDir, identity, install, beginRestart: () => true, restart: vi.fn() });
  expect(await updater.operation('missing-record')).toEqual({ outcome: 'unknown' });
  await expect(updater.request('0.2.0', 'missing-record')).rejects.toThrow();
  expect(install).not.toHaveBeenCalled();
  expect(await readFile(path, 'utf8')).toBe('{');
});

it.each(['succeeded','failed','bogus'])('does not trust a %s head that contradicts a recorded dispatch', async phase => {
  const stateDir = await directory();
  const install = vi.fn();
  const options = { stateDir, installationId: 'original-installation', identity, install, release: async () => release, beginRestart: () => true, restart: vi.fn() };
  const first = createControllerUpdater(options);
  await first.request(release.version, 'recorded-dispatch');
  await expect.poll(() => options.restart.mock.calls.length).toBe(1);
  await first.close();
  const path = join(stateDir, 'controller-updates/status.json');
  const head = JSON.parse(await readFile(path,'utf8'));
  head.activation.dispatched = false;
  head.phase = phase;
  await writeFile(path, JSON.stringify(head));
  const next = createControllerUpdater(options);
  expect(await next.operation('recorded-dispatch')).toMatchObject({ outcome: 'unknown' });
  await expect(next.request(release.version, 'recorded-dispatch')).rejects.toThrow();
  expect(install).toHaveBeenCalledTimes(1);
});

it('never adopts an unbound legacy success into another installation or clean reinstall', async () => {
  const stateDir = await directory();
  await mkdir(join(stateDir, 'controller-updates'));
  await writeFile(join(stateDir, 'controller-updates/status.json'), JSON.stringify({ phase: 'succeeded', operationId: 'legacy-done', version: release.version, updatedAt: 9 }));
  const install = vi.fn();
  const updater = createControllerUpdater({ stateDir, installationId: 'new-installation', identity, install, release: async () => release, beginRestart: () => true, restart: vi.fn() });
  expect((await updater.status()).phase).toBe('idle');
  expect(await updater.operation('legacy-done')).toMatchObject({ outcome: 'unknown', version: release.version });
  await expect(updater.request(release.version,'legacy-done',true)).rejects.toThrow();
  expect(install).not.toHaveBeenCalled();
});

it('does not settle a second same-version dispatch with a timed-out or untagged reply', async () => {
  vi.useFakeTimers();
  const send = Object.getOwnPropertyDescriptor(process,'send');
  const connected = Object.getOwnPropertyDescriptor(process,'connected');
  const sent = vi.fn();
  const reply = (operationId?: string) => process.emit('message', { type: 'controller-update-rejected', version: release.version, operationId }, undefined);
  try {
    vi.stubEnv('AGENT_HOST_UPDATE_OPERATION','1');
    Object.defineProperty(process,'connected',{ configurable:true, value:true });
    Object.defineProperty(process,'send',{ configurable:true, value:sent });
    const first = expect(requestLauncherRestart(release.version,false,'old-operation')).rejects.toThrow('did not acknowledge');
    await vi.advanceTimersByTimeAsync(10250);
    await first;
    const finished = vi.fn();
    const second = requestLauncherRestart(release.version,false,'new-operation').then(()=>finished('accepted'),()=>finished('rejected'));
    await vi.advanceTimersByTimeAsync(250);
    reply('old-operation');
    reply();
    await vi.advanceTimersByTimeAsync(1);
    process.emit('message',{type:'controller-update-accepted',version:release.version,operationId:'new-operation'},undefined);
    await second;
    expect(finished).toHaveBeenCalledWith('accepted');
    expect(sent.mock.calls.map(call=>call[0].operationId)).toEqual(['old-operation','new-operation']);
  } finally {
    vi.unstubAllEnvs();
    if(send) Object.defineProperty(process,'send',send); else Reflect.deleteProperty(process,'send');
    if(connected) Object.defineProperty(process,'connected',connected); else Reflect.deleteProperty(process,'connected');
  }
});

it('does not send an operation to a launcher without tagged acknowledgements', async () => {
  vi.useFakeTimers();
  vi.stubEnv('AGENT_HOST_UPDATE_OPERATION',undefined);
  try {
    const refused = expect(requestLauncherRestart(release.version,false,'new-operation')).rejects.toThrow('operation-aware');
    await vi.advanceTimersByTimeAsync(250);
    await refused;
  } finally { vi.unstubAllEnvs(); }
});

it.each(['checksum', 'revision', 'protocol', 'revoked', 'approval removed'])('blocks trusted activation after a %s change', async change => {
  const install = vi.fn(async () => {});
  const beginRestart = vi.fn(() => true);
  const updater = createControllerUpdater({ stateDir: await directory(), identity,
    checkOwnerKey: async op => {
      if (op?.subject !== 'alice' || (change === 'approval removed' && install.mock.calls.length)) throw new Error('Missing local approval');
    },
    release: async () => ({ ...release, protocolVersion: change === 'protocol' ? 'old' : PROTOCOL_VERSION }),
    install, beginRestart, restart: vi.fn() });
  const pin = { operationId: 'update-123', version: release.version, revision: change === 'revision' ? 'd'.repeat(40) : release.revision,
    sha256: change === 'checksum' ? 'd'.repeat(64) : release.sha256 };
  const operation = { version: 'arc-device-v2', origin: 'https://relay.example', namespace: 'issuer', subject: 'alice',
    connectionId: 'connection', nonce: 'nonce', expiresAt: 100, action: pin,
    grant: { id: 'approval', hostId: 'host', installationId: 'installation', scope: 'controller-update',
      publicKey: 'B' + 'A'.repeat(86) + '=', createdAt: 1 } } as const;
  await updater.request(pin.version, pin.operationId, false, { operation, authorizeRestart: async () => change !== 'revoked' });
  await expect.poll(() => updater.status()).toMatchObject({ phase: 'failed' });
  expect(install).toHaveBeenCalledTimes(change === 'revoked' || change === 'approval removed' ? 1 : 0);
  expect(beginRestart).not.toHaveBeenCalled();
  await updater.close();
});
