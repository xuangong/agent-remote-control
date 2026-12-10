// Real processes: two stubs that ignore the polite signal are one program (they share an executable name no other process has), a third with another name is a bystander. Ending the program
// asks, waits out the grace, then stops both by force; the bystander is never signalled. Every signal goes through a guard that refuses any pid this test did not start.
import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { randomBytes } from 'node:crypto';
import { afterEach, expect, it } from 'vitest';
import { createEndProgram } from './maintenance/end-program.js';
import { programKey } from './maintenance/program-groups.js';
import { readProcessTable } from './maintenance/process-table.js';
import { createProcessSignaler } from './maintenance/signal-process.js';

const run = promisify(execFile);
const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step(); });
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (done: () => boolean, ms = 5000) => { for (const end = Date.now() + ms; !done() && Date.now() < end;) await new Promise(resolve => setTimeout(resolve, 50)); };

/** Starts `count` copies of node under `name` that ignore SIGTERM, from a shell that exits, so they are nobody's children (as other programs of a machine are not the Controller's). */
async function startOrphans(directory: string, name: string, count: number, ignoreTerm: boolean): Promise<number[]> {
  const executable = join(directory, name);
  await symlink(process.execPath, executable);
  // Each stub marks itself ready only after its handler is in place, so no signal can reach a stub that has not started its script yet.
  const ready = `require('fs').writeFileSync('${directory}/ready-'+process.pid,'')`;
  const script = `${ignoreTerm ? "process.on('SIGTERM',()=>{});" : ''}${ready};setInterval(()=>{},1000)`;
  const starts = Array.from({ length: count }, () => `"${executable}" -e "${script}" </dev/null >/dev/null 2>&1 & echo $!`).join('; ');
  const shell = spawn('/bin/sh', ['-c', starts], { stdio: ['ignore', 'pipe', 'ignore'] });
  let output = '';
  shell.stdout.on('data', chunk => { output += chunk; });
  await new Promise(resolve => shell.once('close', resolve));
  const pids = output.split('\n').filter(Boolean).map(Number);
  cleanup.push(() => { for (const pid of pids) try { process.kill(pid, 'SIGKILL'); } catch { /* Already gone. */ } });
  await until(() => pids.every(pid => existsSync(join(directory, `ready-${pid}`))));
  return pids;
}

it.skipIf(process.platform === 'win32')('ends two processes that ignore SIGTERM as one program by force, and leaves a bystander running', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'arc-end-program-'));
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  const program = `arc-stub-${randomBytes(3).toString('hex')}`;
  const [first, second] = await startOrphans(directory, program, 2, true) as [number, number];
  const [bystander] = await startOrphans(directory, `arc-bystander-${randomBytes(3).toString('hex')}`, 1, false) as [number];
  await until(() => alive(first) && alive(second) && alive(bystander));
  const own = new Set([first, second]);

  const runCommand = async (command: string, args: readonly string[]) => (await run(command, [...args], { timeout: 10_000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C' } })).stdout;
  const table = () => readProcessTable({ platform: process.platform, run: runCommand, readFile: async () => { throw new Error('unused'); } });
  const sampled = await table();
  expect(sampled.filter(row => own.has(row.pid)).map(row => row.started !== undefined && row.owner !== undefined)).toEqual([true, true]);
  const kill = createProcessSignaler({ platform: process.platform, run: async () => 0, kill: (pid, signal) => {
    // The test signals only what it started: anything else is a bug here, never a kill.
    if (!own.has(pid)) throw new Error(`The test refused to signal pid ${pid}, which it did not start.`);
    process.kill(pid, signal);
  } });
  const signals: Array<[number, boolean]> = [];
  const ending = createEndProgram({
    platform: process.platform, controllerPid: process.pid, sample: () => sampled, trackedPids: async () => [], table,
    signal: async (pid, force) => { signals.push([pid, force]); return kill(pid, force); },
    sleep: ms => new Promise(resolve => setTimeout(resolve, ms)), record: async () => undefined, graceMs: 600, pollMs: 100, forceWaitMs: 3000,
  });

  const answer = await ending.request({ group: programKey(program, 'other') });
  expect(answer).toMatchObject({ status: 200, body: { name: program, processes: 2, stopped: 0, forced: 2, gone: 0, refused: 0, survived: 0 } });
  await until(() => !alive(first) && !alive(second));
  expect(alive(first)).toBe(false);
  expect(alive(second)).toBe(false);
  expect(alive(bystander)).toBe(true);
  // The polite signal first, to both, then the forced one, to both.
  expect(signals.map(([, force]) => force)).toEqual([false, false, true, true]);
  expect(signals.every(([pid]) => own.has(pid))).toBe(true);
});
