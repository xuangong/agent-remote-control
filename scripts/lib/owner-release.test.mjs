import assert from 'node:assert/strict';
import test from 'node:test';
import { begin, checks, createRelease, finish } from './owner-release.mjs';

const host = n => ({ host: String(n).repeat(64), installation: String(n + 2).repeat(64),
  baselineCommit: 'b'.repeat(40), generation: n });
const release = (hosts = [host(1), host(2)]) =>
  createRelease({ releaseId: 'r1', targetCommit: 'a'.repeat(40), hosts }, 'd'.repeat(64));
const receipt = request => ({ ...request, failureReason: null,
  evidence: Object.fromEntries(checks[request.stage].map(key => [key, 'e'.repeat(64)])) });
const pass = (state, request) => finish(state, request, receipt(request));

test('reject ambiguous installation identity', () => {
  assert.throws(() => release([host(1), { ...host(2), installation: host(1).installation }]));
});

test('a restart needs both management and recovery evidence bound to the current attempt', () => {
  for (const key of ['managementAfterRestart', 'recoveryAfterRestart', 'attemptId', 'generation', 'installation']) {
    const state = release();
    const request = begin(state, 'resume');
    const result = receipt(request);
    delete result.evidence[key];
    delete result[key];
    assert.equal(finish(state, request, result), undefined);
    assert.equal(state.status, 'failed');
    assert.equal(state.touched, 0);
  }
});

test('one host per command, failed business probes stop progression, final fleet proof required', () => {
  const state = release();
  const verify = pass(state, pass(state, begin(state, 'resume')));
  assert.equal(verify.stage, 'verify');
  const result = receipt(verify);
  delete result.evidence.codexResume;
  finish(state, verify, result);
  assert.equal(state.status, 'failed');
  assert.equal(state.cursor, 0);
  pass(state, begin(state, 'resume'));
  assert.equal(state.status, 'paused');
  assert.equal(state.touched, 1);
  const final = pass(state, pass(state, pass(state, begin(state, 'resume'))));
  assert.equal(final.stage, 'final');
  const partial = receipt(final);
  delete partial.evidence.fleet;
  finish(state, final, partial);
  assert.equal(state.status, 'failed');
  pass(state, begin(state, 'resume'));
  assert.equal(state.status, 'complete');
  assert.throws(() => begin(state, 'resume'));
});

test('stop fences late receipts and unknown effects remain isolated until reconciled', () => {
  const state = release();
  const update = pass(state, begin(state, 'resume'));
  assert.throws(() => begin(state, 'resume'));
  begin(state, 'stop');
  assert.throws(() => pass(state, update));
  const check = begin(state, 'resume');
  assert.equal(check.pendingOperationId, update.operationId);
  pass(state, check);
  assert.equal(state.status, 'failed');
  const retry = begin(state, 'resume');
  const probe = finish(state, retry, { ...receipt(retry), outcome: 'applied' });
  assert.equal(probe.stage, 'verify');
  assert.equal(state.history.filter(event => event.request?.stage === 'maintain').length, 1);
});

test('absent effects retry with fresh admission and the same operation ID', () => {
  const state = release();
  const update = pass(state, begin(state, 'resume'));
  finish(state, update);
  const check = begin(state, 'resume');
  const admission = finish(state, check, { ...receipt(check), outcome: 'absent' });
  assert.equal(admission.stage, 'preflight');
  const retry = pass(state, admission);
  assert.equal(retry.operationId, update.operationId);
  assert.notEqual(retry.attemptId, update.attemptId);
});

test('rollback refuses incompatible baselines and verifies restored behavior in reverse order', () => {
  const state = release();
  pass(state, pass(state, pass(state, begin(state, 'resume'))));
  finish(state, pass(state, pass(state, begin(state, 'resume'))));
  const guard = begin(state, 'rollback');
  const result = receipt(guard);
  delete result.evidence.baselineCompatible;
  finish(state, guard, result);
  assert.equal(state.status, 'failed');
  for (const n of [2, 1]) {
    const undo = pass(state, begin(state, 'resume'));
    assert.equal(undo.host, host(n).host);
    assert.equal(undo.stage, 'rollback');
    pass(state, pass(state, undo));
  }
  assert.equal(state.status, 'rolledBack');
});
