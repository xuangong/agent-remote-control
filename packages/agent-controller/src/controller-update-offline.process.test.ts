import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, expect, it, vi } from 'vitest';
import { controllerNpm, installControllerRelease } from './controller-update.js';

/**
 * The real npm installs a release package built the way `scripts/build-agent-host.mjs` builds one: its dependencies bundled, the
 * Copilot runtime an optional platform dependency. The registry is unreachable and the npm cache is empty.
 */
const exec = promisify(execFile);
const roots: string[] = [];
const servers: Server[] = [];
afterEach(async () => { vi.unstubAllEnvs(); for (const server of servers.splice(0)) server.close(); for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
async function directory() { const root = await mkdtemp(join(tmpdir(), 'controller-update-process-')); roots.push(root); return root; }
const revision = 'b'.repeat(40);
const copilotPlatform = process.platform === 'linux' && !(process.report.getReport() as { header?: { glibcVersionRuntime?: string } }).header?.glibcVersionRuntime ? 'linuxmusl' : process.platform;
const copilotRuntime = `@github/copilot-${copilotPlatform}-${process.arch}`;

async function releasePackage(root: string, options: { bundleDependency?: boolean } = {}) {
  const stage = join(root, 'package-stage');
  const write = async (path: string, content: string) => { await mkdir(join(stage, path, '..'), { recursive: true }); await writeFile(join(stage, path), content); };
  await write('package.json', JSON.stringify({ name: '@orchardworks/agent-remote-controller', version: '0.2.0', type: 'module',
    dependencies: { 'release-dependency': '1.0.0', '@github/copilot': '1.0.83' }, bundleDependencies: ['@github/copilot', 'release-dependency'],
    optionalDependencies: { [copilotRuntime]: '1.0.83' }, files: ['dist', 'build-info.json'] }));
  await write('build-info.json', JSON.stringify({ version: '0.2.0', revision, dirty: false }));
  await write('dist/cli.js', "import { version } from 'release-dependency';\nconsole.log(version);\n");
  if (options.bundleDependency !== false) {
    await write('node_modules/release-dependency/package.json', JSON.stringify({ name: 'release-dependency', version: '1.0.0', type: 'module', exports: './index.js' }));
    await write('node_modules/release-dependency/index.js', "export const version = '0.2.0';\n");
  }
  await write('node_modules/@github/copilot/package.json', JSON.stringify({ name: '@github/copilot', version: '1.0.83', optionalDependencies: { [copilotRuntime]: '1.0.83' } }));
  const npm = await controllerNpm();
  const { stdout } = await exec(process.execPath, [npm, 'pack', '--offline', '--ignore-scripts', '--json', '--pack-destination', root], { cwd: stage, timeout: 30000 });
  const bytes = await readFile(join(root, JSON.parse(stdout)[0].filename));
  return { bytes, release: { protocolVersion: '1.8.0', version: '0.2.0', revision, asset: 'orchardworks-agent-remote-controller-0.2.0.tgz',
    sha256: createHash('sha256').update(bytes).digest('hex'), nodeMajor: 22, platforms: [`${process.platform}-${process.arch}`] } };
}
/** An installation of the running Controller with the Copilot runtime npm fetched for it at its first install. */
async function runningInstallation(root: string) {
  const running = join(root, 'running');
  await mkdir(join(running, 'dist'), { recursive: true }); await writeFile(join(running, 'dist/cli.js'), '');
  await mkdir(join(running, 'node_modules/@github/copilot'), { recursive: true });
  await writeFile(join(running, 'node_modules/@github/copilot/package.json'), JSON.stringify({ name: '@github/copilot', version: '1.0.83' }));
  await mkdir(join(running, 'node_modules', copilotRuntime), { recursive: true });
  await writeFile(join(running, 'node_modules', copilotRuntime, 'package.json'), JSON.stringify({ name: copilotRuntime, version: '1.0.83' }));
  await writeFile(join(running, 'node_modules', copilotRuntime, 'copilot'), '#!/bin/sh\n', { mode: 0o755 });
  return pathToFileURL(join(running, 'dist/cli.js')).href;
}
/** A registry that fails every request and counts them, with an empty npm cache: an update must not ask it anything. */
async function unreachableRegistry(root: string) {
  const requests: string[] = [];
  const server = createServer((request, response) => { requests.push(request.url ?? ''); response.writeHead(503).end(); });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  servers.push(server);
  vi.stubEnv('npm_config_registry', `http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
  vi.stubEnv('npm_config_cache', join(root, 'empty-npm-cache'));
  vi.stubEnv('npm_config_fetch_retries', '0');
  return requests;
}

it('installs a release without asking the registry anything (it fails every request) and with an empty npm cache, carrying the Copilot runtime forward', { timeout: 60000 }, async () => {
  const root = await directory();
  const { bytes, release } = await releasePackage(root);
  const runningModule = await runningInstallation(root);
  const registryRequests = await unreachableRegistry(root);
  const state = join(root, 'state');
  await installControllerRelease(state, release, (async () => new Response(bytes)) as typeof fetch, false, { runningModule });
  const installed = join(state, 'controller-updates/packages/0.2.0/node_modules/@orchardworks/agent-remote-controller');
  expect(JSON.parse(await readFile(join(installed, 'build-info.json'), 'utf8'))).toMatchObject({ version: '0.2.0', revision });
  const { stdout } = await exec(process.execPath, [join(installed, 'dist/cli.js')], { timeout: 15000 });
  expect(stdout.trim()).toBe('0.2.0');
  const binary = join(installed, 'node_modules', copilotRuntime, 'copilot');
  expect(await readFile(binary, 'utf8')).toBe('#!/bin/sh\n');
  if (process.platform !== 'win32') expect((await stat(binary)).mode & 0o111).not.toBe(0);
  expect(registryRequests).toEqual([]);
});

it('reports the start check with the error the new Controller printed when a dependency is missing', { timeout: 60000 }, async () => {
  const root = await directory();
  const { bytes, release } = await releasePackage(root, { bundleDependency: false });
  await unreachableRegistry(root);
  const state = join(root, 'state');
  const failure = installControllerRelease(state, release, (async () => new Response(bytes)) as typeof fetch, false, { runningModule: await runningInstallation(root) });
  await expect(failure).rejects.toThrow(/^Controller update failed at start check: exit code 1\n[\s\S]*Cannot find package 'release-dependency'/);
  await expect(stat(join(state, 'controller-updates/packages/0.2.0'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it("reports the install step with npm's own error", { timeout: 60000 }, async () => {
  const root = await directory();
  const bytes = Buffer.from('not a package archive');
  await unreachableRegistry(root);
  const release = { protocolVersion: '1.8.0', version: '0.2.0', revision, asset: 'orchardworks-agent-remote-controller-0.2.0.tgz',
    sha256: createHash('sha256').update(bytes).digest('hex'), nodeMajor: 22, platforms: [`${process.platform}-${process.arch}`] };
  await expect(installControllerRelease(join(root, 'state'), release, (async () => new Response(bytes)) as typeof fetch))
    .rejects.toThrow(/^Controller update failed at install: exit code \d+\n[\s\S]*npm error/);
});
