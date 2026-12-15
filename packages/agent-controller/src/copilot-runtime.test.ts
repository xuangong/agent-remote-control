import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { RUNTIME_RETRY_BASE_MS, controllerInstallationSeeds, createCopilotRuntimeStore } from './copilot-runtime.js';
import { ProviderUnavailableError } from './provider-failure.js';

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
async function directory() { const root = await mkdtemp(join(tmpdir(), 'copilot-runtime-')); roots.push(root); return root; }
const runtime = '@github/copilot-testos-testarch';
const platform = { platforms: ['testos'], arch: 'testarch' };

/** A platform package as npm publishes it: its entry point is the native binary. */
async function writeRuntime(nodeModules: string, version: string) {
  const root = join(nodeModules, runtime);
  await mkdir(root, { recursive: true });
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: runtime, version, exports: { '.': './copilot' } }));
  await writeFile(join(root, 'copilot'), `native ${version}\n`, { mode: 0o755 });
}
async function loader(root: string, version: string) {
  const manifest = join(root, 'bundled/node_modules/@github/copilot/package.json');
  await mkdir(join(manifest, '..'), { recursive: true });
  await writeFile(manifest, JSON.stringify({ name: '@github/copilot', version }));
  return manifest;
}
async function reason(work: Promise<unknown>) {
  const error = await work.then(() => undefined, (failure: unknown) => failure);
  expect(error).toBeInstanceOf(ProviderUnavailableError);
  return error as ProviderUnavailableError;
}

it('says Copilot is being prepared while it fetches the pinned runtime once, then returns its binary and asks discovery to look again', async () => {
  const root = await directory(); const manifest = await loader(root, '1.0.83');
  let finish!: () => void; const fetched: string[] = []; const onReady = vi.fn();
  const store = createCopilotRuntimeStore({ ...platform, directory: join(root, 'store'), onReady,
    install: async (spec, prefix) => { fetched.push(spec); await new Promise<void>(resolve => { finish = resolve; }); await writeRuntime(join(prefix, 'node_modules'), '1.0.83'); } });
  const first = await reason(store.binary(manifest));
  expect(first.code).toBe('runtime_preparing');
  expect(first.message).toContain('1.0.83');
  expect((await reason(store.binary(manifest))).code).toBe('runtime_preparing');
  await vi.waitFor(() => expect(fetched).toEqual([`${runtime}@1.0.83`]));
  finish();
  await vi.waitFor(() => expect(onReady).toHaveBeenCalledTimes(1));
  const binary = await store.binary(manifest);
  expect(await readFile(binary, 'utf8')).toBe('native 1.0.83\n');
  expect(fetched).toHaveLength(1);
  // A new store (the Controller restarted, or a later release) finds the prepared runtime without fetching it again.
  const later = createCopilotRuntimeStore({ ...platform, directory: join(root, 'store'), install: async () => { throw new Error('unexpected fetch'); } });
  expect(await later.binary(manifest)).toBe(binary);
});

it('copies a runtime of the pinned version an earlier installation has instead of fetching it, and ignores one of another version', async () => {
  const root = await directory(); const manifest = await loader(root, '1.0.83');
  await writeRuntime(join(root, 'older/node_modules'), '1.0.80');
  await writeRuntime(join(root, 'first-install/node_modules'), '1.0.83');
  const install = vi.fn(async () => {});
  const store = createCopilotRuntimeStore({ ...platform, directory: join(root, 'store'), install,
    seeds: () => [join(root, 'older/node_modules/@orchardworks/agent-remote-controller/dist/cli.js'), join(root, 'first-install/dist/launcher.js')] });
  const binary = await store.prepare(manifest);
  expect(await readFile(binary, 'utf8')).toBe('native 1.0.83\n');
  if (process.platform !== 'win32') expect((await stat(binary)).mode & 0o111).not.toBe(0);
  expect(install).not.toHaveBeenCalled();
});

it('reports a failed fetch with its cause, waits before trying again, and doubles the wait after each failure', async () => {
  const root = await directory(); const manifest = await loader(root, '1.0.83'); let now = 1_000_000; let attempts = 0;
  const store = createCopilotRuntimeStore({ ...platform, directory: join(root, 'store'), now: () => now,
    install: async () => { attempts++; throw new Error('npm install failed (exit code 1 | npm error code ETIMEDOUT).'); } });
  await expect(store.prepare(manifest)).rejects.toThrow('ETIMEDOUT');
  const failed = await reason(store.binary(manifest));
  expect(failed.code).toBe('runtime_failed');
  expect(failed.message).toContain('npm error code ETIMEDOUT');
  expect(failed.message).toContain(new Date(now + RUNTIME_RETRY_BASE_MS).toISOString());
  expect(attempts).toBe(1);
  now += RUNTIME_RETRY_BASE_MS;
  expect((await reason(store.binary(manifest))).code).toBe('runtime_preparing');
  await vi.waitFor(async () => expect((await reason(store.binary(manifest))).message).toContain(new Date(now + 2 * RUNTIME_RETRY_BASE_MS).toISOString()));
  expect(attempts).toBe(2);
  expect(await readdir(join(root, 'store'))).toEqual([]);
});

it('prepares the runtime a new pinned Copilot version needs and removes the one no release pins any more', async () => {
  const root = await directory(); const fetched: string[] = [];
  const store = createCopilotRuntimeStore({ ...platform, directory: join(root, 'store'),
    install: async (spec, prefix) => { fetched.push(spec); await writeRuntime(join(prefix, 'node_modules'), spec.split('@').at(-1)!); } });
  await store.prepare(await loader(root, '1.0.83'));
  const next = await loader(root, '1.0.90');
  expect((await reason(store.binary(next))).code).toBe('runtime_preparing');
  await vi.waitFor(async () => expect(await readFile(await store.binary(next), 'utf8')).toBe('native 1.0.90\n'));
  expect(fetched).toEqual([`${runtime}@1.0.83`, `${runtime}@1.0.90`]);
  expect(await readdir(join(root, 'store'))).toEqual(['1.0.90']);
});

it('looks for an existing runtime beside the running package and in every release the updater installed, newest first', async () => {
  const root = await directory();
  for (const release of ['0.3.57', '0.3.58']) await mkdir(join(root, 'controller-updates/packages', release), { recursive: true });
  expect(await controllerInstallationSeeds(root, ['/launcher.js', undefined])).toEqual(['/launcher.js',
    ...['0.3.58', '0.3.57'].map(release => join(root, 'controller-updates/packages', release, 'node_modules/@orchardworks/agent-remote-controller/dist/cli.js'))]);
  expect(await controllerInstallationSeeds(join(root, 'none'), [])).toEqual([]);
});
