// Process-level drill with a disposable offline installation and no notification reader.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checks } from './lib/owner-release.mjs';

const cli = fileURLToPath(new URL('./owner-release.mjs', import.meta.url));

test('owner survives executor death, lost configuration, uncertain writes and lost final report', { timeout: 18000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'owner-drill-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = name => join(root, name);
  const plan = { risk: 'launcher', releaseId: 'drill', targetCommit: 'a'.repeat(40),
    hosts: [1, 2].map(i => ({ host: String(i).repeat(64), installation: String(i + 2).repeat(64),
      baselineCommit: 'b'.repeat(40), generation: i })) };
  writeFileSync(path('plan'), JSON.stringify(plan));
  writeFileSync(path('driver'), `#!${process.execPath}
const fs = require('node:fs');
const request = JSON.parse(fs.readFileSync(0));
const evidence = Object.fromEntries(${JSON.stringify(checks)}[request.stage].map(k => [k, 'd'.repeat(64)]));
let failureReason = null;
if (request.stage === 'maintain') {
  fs.appendFileSync('writes', request.operationId + '\\n');
  if (!fs.existsSync('restored')) {
    fs.unlinkSync('management');
    fs.writeFileSync('interrupted', '');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
    process.exit(1);
  }
}
if (request.stage === 'recover') {
  if (!fs.existsSync('owner')) failureReason = 'owner-denied';
  else {
    fs.writeFileSync('management', '');
    fs.writeFileSync('restored', '');
  }
} else if (!fs.existsSync('management')) failureReason = 'management-lost';
console.log(JSON.stringify({ ...request, evidence, failureReason, outcome: 'applied' }));
`, { mode: 0o700 });
  function run(command, expected = 0, discard = false) {
    const result = spawnSync(process.execPath, [cli, command, root, ...(command === 'init' ? [path('plan')] : [])],
      { timeout: 3000, encoding: 'utf8', stdio: ['ignore', discard ? 'ignore' : 'pipe', 'pipe'] });
    assert.equal(result.status, expected, result.stderr);
    if (!discard) return JSON.parse(result.stdout);
  }
  run('init');
  assert.equal(run('resume', 1).touched, 0);
  writeFileSync(path('management'), '');
  const executor = spawn(process.execPath, [cli, 'resume', root], { timeout: 4000, stdio: 'ignore' });
  const closed = once(executor, 'close');
  for (let i = 0; i < 200 && !existsSync(path('interrupted')); i++) await delay(10);
  assert.ok(executor.kill('SIGKILL'));
  await closed;
  const interrupted = run('status');
  assert.equal(interrupted.status, 'running');
  assert.equal(interrupted.uncertain, 'drill.0.maintain.1');
  assert.equal(run('stop').status, 'stopped');
  assert.equal(run('resume', 1).touched, 1);
  assert.equal(run('recover', 1).history.at(-1).failureReason, 'owner-denied');
  writeFileSync(path('owner'), '');
  assert.equal(run('recover').status, 'stopped');
  assert.equal(run('resume').status, 'paused');
  run('resume', 0, true);
  const final = run('status');
  assert.equal(final.status, 'complete');
  const last = String(final.history.length - 1);
  const replay = spawnSync(process.execPath, [cli, 'events', root, last], { timeout: 3000, encoding: 'utf8' });
  assert.deepEqual(JSON.parse(replay.stdout).event, final.history.at(-1));
  assert.equal(final.history.filter(e => e.command === 'recover').length, 2);
  assert.equal(readFileSync(path('writes'), 'utf8'), 'drill.0.maintain.1\ndrill.1.maintain.2\n');
});
