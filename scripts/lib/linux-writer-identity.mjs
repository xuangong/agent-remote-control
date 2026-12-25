// A cold boot does not reserve process numbers. Only tasks of this independent
// supervisor can be positively identified here. Never exempt a live process group.
import { readFileSync, readlinkSync, statfsSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { checkServiceUid } from './linux-writer-fence.mjs';

const bootId = () => readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
// Initial Linux namespace inodes on the supported host. A different layout is ineligible.
const host = { pid: 'pid:[4026531836]', user: 'user:[4026531837]', mnt: 'mnt:[4026531841]' };
const validId = id => Number.isSafeInteger(id) && id > 1 && id <= 2147483647;

function requireIdentity(condition) {
  if (!condition) throw Error('Unverified Linux writer identity');
}

function namespace(path) {
  for (const [name, expected] of Object.entries(host))
    requireIdentity(readlinkSync(path + '/ns/' + name) === expected);
}

function checkHost() {
  requireIdentity(process.platform === 'linux' && process.getuid() === 0 && statfsSync('/proc').type === 0x9fa0);
  namespace('/proc/1');
  namespace('/proc/self');
}

// Field 2 (comm) may include spaces and closing parentheses. The fields after
// the final parenthesis start at state (3), with pgrp at 5 and starttime at 22.
function task(path, pid, leader, uid) {
  const stat = readFileSync(path + '/stat', 'utf8');
  const fields = stat.slice(stat.lastIndexOf(') ') + 2).split(' ');
  const status = readFileSync(path + '/status', 'utf8');
  requireIdentity(stat.startsWith(pid + ' (') && !['X', 'Z'].includes(fields[0]) &&
    Number(/^Tgid:\s+(\d+)$/m.exec(status)?.[1]) === leader && Number(/^Pid:\s+(\d+)$/m.exec(status)?.[1]) === pid);
  if (uid === 0) requireIdentity(/^Uid:[ \t]+0[ \t]+0[ \t]+0[ \t]+0$/m.test(status));
  else checkServiceUid(status, uid);
  namespace(path);
  const start = Number(fields[19]);
  requireIdentity(Number.isSafeInteger(start) && start > 0);
  return { pid, group: Number(fields[2]), start };
}

// Validate the old, independently witnessed inventory before considering any reuse.
function checkCapture(writers, uid, previousBoot) {
  const { linux, groups } = writers;
  const ids = [writers.launcher, writers.controller, ...writers.children];
  requireIdentity(Number.isSafeInteger(uid) && uid > 0 && linux?.uid === uid &&
    typeof previousBoot === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(previousBoot) &&
    linux.boot === previousBoot && isDeepStrictEqual(linux.namespaces, host) &&
    ids.every(validId) && new Set(ids).size === ids.length && groups.length && groups.every(validId) &&
    Array.isArray(linux.tasks) && linux.tasks.length === ids.length &&
    ids.every((id, i) => {
      const row = linux.tasks[i];
      return row?.pid === id && groups.includes(row.group) && Number.isSafeInteger(row.start) && row.start > 0;
    }) && groups.every(group => linux.tasks.some(row => row.group === group)));
}

// Capture while the old processes still exist. The independent witnesses must
// retain and sign the result in request.writers.linux across both stages.
export function measureLinuxWriters(writers, uid) {
  checkHost();
  const ids = [writers.launcher, writers.controller, ...writers.children];
  requireIdentity(ids.every(validId));
  const sample = () => ids.map(pid => task('/proc/' + pid, pid, pid, uid));
  const linux = { boot: bootId(), uid, namespaces: { ...host }, tasks: sample() };
  checkCapture({ ...writers, linux }, uid, linux.boot);
  requireIdentity(isDeepStrictEqual(linux.tasks, sample()));
  return linux;
}

export function checkWriterInventory(writers, uid, previousBoot, currentBoot) {
  checkCapture(writers, uid, previousBoot);
  requireIdentity(typeof currentBoot === 'string' && currentBoot.length === 36 && previousBoot !== currentBoot);
}

export function supervisorTasks(writers, uid, context, occupied) {
  checkHost();
  checkWriterInventory(writers, uid, context.previousBoot, context.currentBoot);
  requireIdentity(context.currentBoot === bootId());
  const sample = () => occupied.map(pid => {
    requireIdentity(writers.linux.tasks.some(row => row.pid === pid));
    // This kernel path cannot resolve a task belonging to any other process.
    try { return task('/proc/self/task/' + pid, pid, process.pid, 0); }
    catch (cause) { throw Error('Old writer number is not a verified supervisor task', { cause }); }
  });
  const tasks = sample();
  requireIdentity(isDeepStrictEqual(tasks, sample()));
  return tasks;
}
