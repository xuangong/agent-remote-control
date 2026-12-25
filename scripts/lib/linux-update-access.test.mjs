import assert from 'node:assert/strict';
import { chmod, link, lstat, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkUpdateAccess } from './linux-update-access.mjs';

test('the service must be able to traverse and update its own history without repairing existing entries',
  { skip: !process.getuid?.(), timeout: 10000 }, async t => {
    const state = await realpath(await mkdtemp(join(tmpdir(), 'archive-')));
    t.after(() => rm(state, { recursive: true, force: true }));
    const uid = process.getuid();
    const root = join(state, 'controller-updates');
    const packages = join(root, 'packages');
    const directory = join(root, 'operations');
    const marker = join(directory, 'record');
    await mkdir(root, { mode: 0o700 });
    await mkdir(packages, { mode: 0o700 });
    for (const file of ['installation-id', 'owner-public-key.spki', 'controller-updates/status.json', 'controller-updates/current.json'])
      await writeFile(join(state, file), 'fixture', { mode: 0o600 });
    await assert.rejects(checkUpdateAccess(state, uid + 1, true), /Unsafe service directory/);
    await assert.rejects(lstat(directory), { code: 'ENOENT' });
    await symlink(packages, directory);
    await assert.rejects(checkUpdateAccess(state, uid, false), /Unsafe service directory/);
    await rm(directory);
    await checkUpdateAccess(state, uid, true);
    assert.equal((await lstat(directory)).mode & 0o777, 0o700);
    await writeFile(marker, 'sealed', { mode: 0o400 });
    await checkUpdateAccess(state, uid, false, marker);
    for (const path of [packages, directory, root]) {
      await chmod(path, 0o500);
      await assert.rejects(checkUpdateAccess(state, uid, false, marker), /Unsafe service directory/);
      assert.equal((await lstat(path)).mode & 0o777, 0o500);
      await chmod(path, 0o700);
    }
    await chmod(marker, 0o200);
    await assert.rejects(checkUpdateAccess(state, uid, false, marker), /Unsafe isolation marker/);
    await chmod(marker, 0o400);
    await link(marker, join(directory, 'alias'));
    await assert.rejects(checkUpdateAccess(state, uid, false, marker), /Unsafe isolation marker/);
  });
