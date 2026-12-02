import { createRequire } from 'node:module';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { copilotExecutable } from './copilot-executable.js';
import { ProviderUnavailableError } from './provider-failure.js';

const folder = () => mkdtemp(join(tmpdir(), 'arc-copilot-executable-'));
const reasonOf = async (work: Promise<unknown>) => {
  const error = await work.then(() => undefined, (failure: unknown) => failure);
  expect(error).toBeInstanceOf(ProviderUnavailableError);
  return error as ProviderUnavailableError;
};

describe('a Copilot that cannot start says why', () => {
  it('names the configured path that does not exist', async () => {
    const missing = join(await folder(), 'copilot');
    const failure = await reasonOf(copilotExecutable(missing, { PATH: '' }));
    expect(failure.code).toBe('not_found');
    expect(failure.message).toContain(missing);
  });

  it('counts the PATH folders searched for a JavaScript entry given by name', async () => {
    const [one, two] = [await folder(), await folder()];
    const failure = await reasonOf(copilotExecutable('copilot.js', { PATH: [one, two].join(':') }));
    expect(failure.code).toBe('not_found');
    expect(failure.data).toEqual({ searched: 2 });
  });

  it('says the native binary of the npm loader is missing', async () => {
    const root = await folder(), loader = join(root, 'node_modules', '@github', 'copilot');
    await mkdir(loader, { recursive: true });
    await writeFile(join(loader, 'package.json'), JSON.stringify({ name: '@github/copilot' }));
    await writeFile(join(loader, 'npm-loader.js'), '');
    // Where the test runner itself can resolve this platform's native package, the loader finds it and starts it instead.
    const nativePackage = `@github/copilot-${process.platform}-${process.arch}`;
    let reachable: string | undefined;
    try { reachable = createRequire(join(loader, 'npm-loader.js')).resolve(nativePackage); } catch { reachable = undefined; }
    if (reachable) { expect(await copilotExecutable(join(loader, 'npm-loader.js'), { PATH: '' })).toBe(reachable); return; }
    const failure = await reasonOf(copilotExecutable(join(loader, 'npm-loader.js'), { PATH: '' }));
    expect(failure.code).toBe('shim_entry_missing');
    expect(failure.message).toMatch(/native binary/);
  });
});
