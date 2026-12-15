import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { ALLOWED_FOLDERS_LIMIT, AllowedFolderError, AllowedFolders } from './allowed-folders.js';

const cleanup: string[] = [];
afterEach(async () => { for (const path of cleanup.splice(0)) await rm(path, { recursive: true, force: true }); });
async function folder() { const path = await realpath(await mkdtemp(join(tmpdir(), 'arc-allowed-'))); cleanup.push(path); return path; }

it('remembers an allowed folder once, resolved through its symlinks, across a restart', async () => {
  const state = await folder(), home = await folder(), renders = await folder();
  await symlink(renders, join(state, 'renders-link'));
  const file = join(state, 'allowed-folders.json');
  const folders = new AllowedFolders(file, home);
  await folders.allow(join(state, 'renders-link'));
  await folders.allow(renders);
  expect(await folders.list()).toEqual([renders]);
  expect(await new AllowedFolders(file, home).list()).toEqual([renders]);
});

it('refuses a folder too broad to allow, a missing one and a file, and keeps at most the newest folders', async () => {
  const state = await folder(), home = await folder();
  const folders = new AllowedFolders(undefined, join(home, 'person'));
  await mkdir(join(home, 'person', 'projects'), { recursive: true });
  for (const broad of ['/', home, join(home, 'person')]) await expect(folders.allow(broad)).rejects.toBeInstanceOf(AllowedFolderError);
  await expect(folders.allow(join(state, 'missing'))).rejects.toThrow('does not exist');
  await writeFile(join(state, 'file.txt'), 'x');
  await expect(folders.allow(join(state, 'file.txt'))).rejects.toThrow('does not exist');
  await expect(folders.allow('relative')).rejects.toThrow('absolute');
  await folders.allow(join(home, 'person', 'projects'));
  for (let index = 0; index < ALLOWED_FOLDERS_LIMIT; index += 1) { await mkdir(join(state, `f${index}`)); await folders.allow(join(state, `f${index}`)); }
  const listed = await folders.list();
  expect(listed).toHaveLength(ALLOWED_FOLDERS_LIMIT);
  expect(listed).not.toContain(join(home, 'person', 'projects'));
});

it('reads an unreadable file as no folders', async () => {
  const state = await folder();
  await writeFile(join(state, 'allowed-folders.json'), '{not json');
  expect(await new AllowedFolders(join(state, 'allowed-folders.json')).list()).toEqual([]);
});
