import assert from 'node:assert/strict';
import test from 'node:test';
import { createJournal, finishJournal, retryOffline, startJournal } from './owner-fleet.mjs';
import { ownerStage } from './owner-stage.mjs';
import { checks } from './owner-release.mjs';

const hosts = [1, 2].map(i => ({ host: String(i).repeat(64), installation: String(i + 2).repeat(64),
  generation: 2, baselineCommit: 'b'.repeat(40) }));
const plan = { releaseId: 'routine', targetCommit: 'a'.repeat(40), hosts };
const journal = risk => createJournal({ ...plan, risk }, 'd'.repeat(64));
const pass = (state, request, extra) => finishJournal(state, request, { ...request, failureReason: null,
  evidence: Object.fromEntries(checks[request.stage].map(key => [key, 'e'.repeat(64)])), ...extra });

test('only offline preflight can wake automatically and registration changes fail closed', async () => {
  const state = journal();
  const [first, second] = startJournal(state, 'resume');
  const observe = row => ownerStage(plan, first, { active: () => ({ request: first }), read: () => ({ ...row, online: false }) });
  assert.equal((await observe(hosts[1])).failureReason, 'registration-changed');
  finishJournal(state, first, await observe(hosts[0]));
  pass(state, pass(state, pass(state, second)));
  assert.equal(state.status, 'waiting');
  const recovered = retryOffline(state, first.attemptId);
  assert.equal(recovered.stage, 'preflight');
  assert.notEqual(recovered.attemptId, first.attemptId);
  assert.equal(retryOffline(state, first.attemptId), undefined);
  const final = pass(state, pass(state, pass(state, recovered)));
  assert.equal(final.stage, 'final');
  assert.equal(final.host, second.host);
  pass(state, final);
  assert.equal(state.status, 'complete');
  assert.throws(() => startJournal(state, 'resume'));
});

test('a failed business check reverses only that installation with owner approval and restoration checks', () => {
  const state = journal();
  const [first, second] = startJournal(state, 'resume');
  const guard = pass(state, pass(state, pass(state, first)), { failureReason: 'business-failed' });
  assert.equal(guard.stage, 'compatible');
  pass(state, pass(state, pass(state, second)));
  pass(state, guard, { evidence: {} });
  assert.equal(state.status, 'failed');
  assert.throws(() => startJournal(state, 'rollback'));
  const undo = pass(state, startJournal(state, 'resume', 0)[0]);
  assert.equal(undo.stage, 'rollback');
  assert.equal(undo.host, first.host);
  pass(state, pass(state, undo));
  assert.deepEqual(state.installations.map(row => row.status), ['rolledBack', 'verified']);
  assert.equal(state.status, 'failed');
});

test('stop fences waiting and active installations, lost writes only reconcile', () => {
  const state = journal();
  const [first, second] = startJournal(state, 'resume');
  pass(state, first, { failureReason: 'offline' });
  const update = pass(state, second);
  startJournal(state, 'stop');
  assert.throws(() => pass(state, update));
  assert.equal(retryOffline(state, first.attemptId), undefined);
  const [check] = startJournal(state, 'resume', 1);
  assert.equal(check.pendingOperationId, update.operationId);
  pass(state, check);
  assert.equal(startJournal(state, 'resume', 1)[0].stage, 'reconcile');
  assert.equal(state.history.filter(event => event.request?.stage === 'maintain').length, 1);
});

test('risk review keeps guarded admission and rejects unknown classifications', () => {
  for (const risk of ['launcher', 'irreversible-migration', 'insufficient-recovery']) {
    const state = journal(risk);
    const requests = startJournal(state, 'resume');
    assert.equal(requests.length, 1);
    pass(state, pass(state, pass(state, requests[0])));
    assert.equal(state.status, 'paused');
    assert.equal(state.touched, 1);
  }
  assert.throws(() => journal('unknown'));
});
