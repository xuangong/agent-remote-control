// The independent supervisor controls the dedicated service subtree and its restart policy.
// Measure kernel state again at every offline lease check, including immediately before publication.
import { readFile, readdir, realpath, statfs, lstat } from 'node:fs/promises';
import { join } from 'node:path';

export function checkFenceEvents(events) {
  const rows = events.trim().split('\n');
  for (const name of ['populated', 'frozen']) {
    const values = rows.filter(row => row.startsWith(name + ' '));
    if (values.length !== 1 || values[0] !== name + (name === 'frozen' ? ' 1' : ' 0'))
      throw Error('Service subtree is not empty and frozen');
  }
}

function processUids(status) {
  const match = /^Uid:\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)$/m.exec(status);
  if (!match) throw Error('Missing process identity');
  return match.slice(1).map(Number);
}

export function checkServiceUid(status, uid) {
  if (!uid || !processUids(status).every(value => value === uid)) throw Error('Unexpected service UID');
}

export function checkWriterUid(status, uid) {
  if (processUids(status).includes(uid)) throw Error('Unexcluded service account');
}

export async function linuxWriterFence(group, uid, stateDir) {
  if (process.platform !== 'linux' || typeof group !== 'string' ||
      !/^([a-zA-Z0-9_@.-]+\/)*[a-zA-Z0-9_@.-]+\.slice$/.test(group) ||
      group.split('/').some(part => ['.', '..'].includes(part))) throw Error('Missing Linux service slice');
  const path = join('/sys/fs/cgroup', group, 'cgroup.events');
  if (await realpath(path) !== path || (await statfs(path)).type !== 0x63677270)
    throw Error('Missing unified cgroup hierarchy');
  const state = await lstat(stateDir);
  if (process.getuid() !== 0 || !Number.isSafeInteger(uid) || uid <= 0 || state.uid !== uid ||
      !state.isDirectory() || await realpath(stateDir) !== stateDir || (await statfs('/proc')).type !== 0x9fa0)
    throw Error('Missing protected process inventory');
  checkFenceEvents(await readFile(path, 'utf8'));
  for (const pid of await readdir('/proc')) {
    if (!/^\d+$/.test(pid)) continue;
    try { checkWriterUid(await readFile('/proc/' + pid + '/status', 'utf8'), uid); }
    catch (error) { if (error.code !== 'ENOENT' && error.code !== 'ESRCH') throw error; }
  }
  checkFenceEvents(await readFile(path, 'utf8'));
}
