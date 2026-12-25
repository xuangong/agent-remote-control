// Root's access checks cannot establish that the old launcher can use the archive.
// Probe with no supplementary groups, service environment or inherited working directory.
import { execFile } from 'node:child_process';
import { lstat, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const probe = `
  const fs = require('node:fs');
  const [id, create, directory, directories, files] = process.argv.slice(1);
  const uid = Number(id);
  if (process.getuid() === 0) {
    process.setgroups([]);
    process.setgid(65534);
    process.setuid(uid);
  }
  if (process.getuid() !== uid || process.geteuid() !== uid) throw Error('Wrong service identity');
  for (const path of JSON.parse(directories)) fs.accessSync(path, fs.constants.R_OK | fs.constants.W_OK | fs.constants.X_OK);
  for (const file of JSON.parse(files)) fs.accessSync(file, fs.constants.R_OK);
  if (create === 'yes') fs.mkdirSync(directory, { mode: 0o700 });
  fs.accessSync(directory, fs.constants.R_OK | fs.constants.W_OK | fs.constants.X_OK);
`;

export async function checkUpdateAccess(stateDir, uid, create, marker) {
  if (!Number.isSafeInteger(uid) || uid <= 0 || uid >= 0xffffffff) throw Error('Invalid service UID');
  const root = join(stateDir, 'controller-updates');
  const directory = join(root, 'operations');
  async function writable(path) {
    const info = await lstat(path);
    if (!info.isDirectory() || info.uid !== uid || await realpath(path) !== path ||
        (info.mode & 0o722) !== 0o700) throw Error('Unsafe service directory');
  }
  const paths = [stateDir, root, join(root, 'packages')];
  for (const path of paths) await writable(path);
  if (!create) await writable(directory);
  const files = [join(root, 'status.json'), join(root, 'current.json'), join(stateDir, 'installation-id'),
    join(stateDir, 'owner-public-key.spki')];
  if (marker) {
    const info = await lstat(marker);
    if (!info.isFile() || info.uid !== uid || info.nlink !== 1 || (info.mode & 0o477) !== 0o400)
      throw Error('Unsafe isolation marker');
    files.push(marker);
  }
  await promisify(execFile)(process.execPath, ['-e', probe, String(uid), create ? 'yes' : 'no',
    directory, JSON.stringify(paths), JSON.stringify(files)],
    { cwd: '/', env: {}, timeout: 3000 });
  if (create) await writable(directory);
}
