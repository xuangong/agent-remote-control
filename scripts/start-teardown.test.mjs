import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startProcess, waitFor } from './lib/dsh-debug-runtime.mjs';

const stackTest = fileURLToPath(new URL('./fixtures/start-stack-run.mjs', import.meta.url));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };
const listening = (port) => fetch(`http://127.0.0.1:${port}`, { signal: AbortSignal.timeout(1000) }).then(() => true, () => false);

/** What is left of a stack: its processes that still run and its ports that still answer. */
async function survivors(stack) {
  const processes = [{ pid: stack.launcher, mode: 'launcher' }, ...stack.fixtures].filter(({ pid }) => alive(pid));
  const ports = [];
  for (const port of stack.ports) if (await listening(port)) ports.push(port);
  return { processes, ports };
}

// How a launcher test ends: it fails, the runner stops it (another lane failed), or the outer deadline kills its whole group.
const outcomes = [
  { name: 'fails', outcome: 'fail' },
  { name: 'is stopped with SIGTERM midway', outcome: 'wait', signal: 'SIGTERM' },
  { name: 'is killed with SIGKILL midway', outcome: 'wait', signal: 'SIGKILL' },
];
for (const { name, outcome, signal } of outcomes) {
  test(`a launcher test that ${name} leaves none of its processes or ports behind`, { skip: process.platform === 'win32', timeout: 50000 }, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'controller-start-teardown-'));
    const record = join(directory, 'stack.json');
    let stack;
    t.after(async () => {
      // Whatever this test concludes, it ends what it started itself, by PID.
      for (const { pid } of stack ? [{ pid: stack.launcher }, ...stack.fixtures] : []) { try { process.kill(pid, 'SIGKILL'); } catch {} }
      await rm(directory, { recursive: true, force: true });
    });
    // The runner is a managed process too, so it cannot outlive this test either, however this test ends.
    const lines = [];
    const runner = startProcess(process.execPath, ['--test', stackTest], {
      env: { ...process.env, NODE_TEST_CONTEXT: undefined, START_STACK_RECORD: record, START_STACK_OUTCOME: outcome }, output: (line) => lines.push(line),
    });
    t.after(() => runner.stop());
    const output = () => lines.join('\n');
    stack = await waitFor(async () => {
      try { return JSON.parse(await readFile(record, 'utf8')); }
      catch { assert.equal(runner.running, true, output()); return false; }
    }, { timeoutMs: 30000, intervalMs: 50 });
    assert.ok(stack.fixtures.some(({ mode }) => mode === 'pnpm'), 'the stack runs its Broker and Web fixtures');
    assert.ok(stack.fixtures.some(({ mode }) => mode === 'native'), 'the stack runs a Host-owned native process');
    if (signal) process.kill(-runner.pid, signal);
    const exit = await runner.finished;
    if (outcome === 'fail') assert.equal(exit.code, 1, output());
    else assert.ok(exit.code !== 0 || exit.signal, output());
    let left;
    try {
      await waitFor(async () => { left = await survivors(stack); return !left.processes.length && !left.ports.length; }, { timeoutMs: 25000, intervalMs: 100 });
    } catch { assert.fail(`Left behind: ${JSON.stringify(left)}\n${output()}`); }
  });
}
