import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { ALLOWED_FOLDERS_LIMIT, AllowedFolderError, AllowedFolders } from './allowed-folders.js';
import { hostPrivateFolders } from './provider-private-folders.js';

const cleanup: string[] = [];
afterEach(async () => { for (const path of cleanup.splice(0)) await rm(path, { recursive: true, force: true }); });
async function folder() { const path = await realpath(await mkdtemp(join(tmpdir(), 'arc-allowed-'))); cleanup.push(path); return path; }
const bot = { providerId: 'codex', nativeSessionId: 'bot' };
const other = { providerId: 'codex', nativeSessionId: 'other' };
const dot = (name: string) => `.${name}`;

it('remembers an allowed folder once for its conversation only, resolved through its symlinks, across a restart', async () => {
  const state = await folder(), home = await folder(), renders = await folder();
  await symlink(renders, join(state, 'renders-link'));
  const file = join(state, 'allowed-folders.json');
  const folders = new AllowedFolders(file, home);
  await folders.allow(bot, join(state, 'renders-link'));
  await folders.allow(bot, renders);
  expect(await folders.list(bot)).toEqual([renders]);
  expect(await folders.list(other)).toEqual([]);
  const restarted = new AllowedFolders(file, home);
  expect(await restarted.list(bot)).toEqual([renders]);
  expect(await restarted.list(other)).toEqual([]);
});

it('refuses the home directory, the filesystem root, their ancestors, never-shared places and symlinks to them', async () => {
  const state = await folder(), base = await folder();
  const home = join(base, 'person');
  for (const name of [dot('ssh'), dot('claude'), dot('aws'), join(dot('config'), 'gh'), 'Library/Keychains', 'projects']) await mkdir(join(home, name), { recursive: true });
  await symlink(home, join(state, 'home-link'));
  await symlink(join(home, dot('ssh')), join(state, 'keys-link'));
  // The Host passes its CLIs' private folders, `.claude` among them.
  const folders = new AllowedFolders(undefined, home, hostPrivateFolders({}));
  for (const refused of ['/', base, home, join(state, 'home-link'), join(state, 'keys-link'), join(home, dot('ssh')), join(home, dot('claude')),
    join(home, dot('aws')), join(home, dot('config'), 'gh'), join(home, 'Library/Keychains')]) {
    await expect(folders.allow(bot, refused), refused).rejects.toBeInstanceOf(AllowedFolderError);
  }
  await expect(folders.allow(bot, join(state, 'missing'))).rejects.toThrow('does not exist');
  await writeFile(join(state, 'file.txt'), 'x');
  await expect(folders.allow(bot, join(state, 'file.txt'))).rejects.toThrow('does not exist');
  await expect(folders.allow(bot, 'relative')).rejects.toThrow('absolute');
  expect(await folders.list(bot)).toEqual([]);
  await folders.allow(bot, join(home, 'projects'));
  expect(await folders.list(bot)).toEqual([join(home, 'projects')]);
});

it('keeps the newest folders of a conversation, and reads an unreadable file as none', async () => {
  const state = await folder(), home = await folder();
  const folders = new AllowedFolders(undefined, home);
  for (let index = 0; index <= ALLOWED_FOLDERS_LIMIT; index += 1) { await mkdir(join(state, `f${index}`)); await folders.allow(bot, join(state, `f${index}`)); }
  const listed = await folders.list(bot);
  expect(listed).toHaveLength(ALLOWED_FOLDERS_LIMIT);
  expect(listed).not.toContain(join(state, 'f0'));
  await writeFile(join(state, 'allowed-folders.json'), '{not json');
  expect(await new AllowedFolders(join(state, 'allowed-folders.json')).list(bot)).toEqual([]);
});
