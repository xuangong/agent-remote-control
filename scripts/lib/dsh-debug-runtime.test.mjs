import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startProcess } from './dsh-debug-runtime.mjs';

const unix = process.platform !== 'win32';
const failure = (code) => Object.assign(new Error(`kill ${code}`), { code });

/** A group view that answers EPERM (a member exited, not yet reaped) for the first `unreaped` probes, then ESRCH. */
function unreapedGroup(unreaped) {
  const sent = [];
  let probes = 0;
  const signalGroup = (group, signal) => {
    sent.push(signal);
    if (signal === 0) { probes += 1; throw failure(probes <= unreaped ? 'EPERM' : 'ESRCH'); }
    throw failure(probes < unreaped ? 'EPERM' : 'ESRCH');
  };
  return { sent, signalGroup };
}

test('a group that answers EPERM after its leader closed is still there, and the stop waits for ESRCH', { skip: !unix }, async () => {
  const group = unreapedGroup(3);
  const child = startProcess(process.execPath, ['-e', ''], { output: () => {}, stopTimeoutMs: 2000, signalGroup: group.signalGroup });
  const result = await child.finished;
  assert.equal(result.code, 0);
  await child.stop();
  assert.ok(group.sent.includes('SIGTERM'), 'the stop signals the group that still has a member');
  assert.ok(group.sent.filter((signal) => signal === 0).length > 3, 'probes until the group answers ESRCH');
  assert.ok(!group.sent.includes('SIGKILL'), 'a group gone within the grace is not killed');
});

test('a group that keeps answering EPERM ends the stop at its bound with a SIGKILL that does not throw', { skip: !unix }, async () => {
  const group = unreapedGroup(Infinity);
  const child = startProcess(process.execPath, ['-e', ''], { output: () => {}, stopTimeoutMs: 100, signalGroup: group.signalGroup });
  await child.finished;
  const started = Date.now();
  await child.stop();
  assert.ok(Date.now() - started < 900, 'the wait is bounded by stopTimeoutMs');
  assert.ok(group.sent.includes('SIGKILL'));
});

test('a signal error other than ESRCH or EPERM still fails the stop', { skip: !unix }, async () => {
  const signalGroup = (group, signal) => { throw failure(signal === 0 ? 'EPERM' : 'EINVAL'); };
  const child = startProcess(process.execPath, ['-e', ''], { output: () => {}, stopTimeoutMs: 100, signalGroup });
  await child.finished;
  await assert.rejects(child.stop(), { code: 'EINVAL' });
});
