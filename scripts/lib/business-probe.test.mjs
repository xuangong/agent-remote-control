import assert from 'node:assert/strict';
import { test } from 'node:test';
import { businessProbe } from './business-probe.mjs';

const request = { version: 1, releaseId: 'r', host: 'a'.repeat(64), installation: 'b'.repeat(64), generation: 1,
  baselineCommit: '1'.repeat(40), targetCommit: '2'.repeat(40), operationId: 'r.0.verify.1', attemptId: 'attempt', stage: 'verify' };
function sample() {
  const waiting = { id: 'q', operationId: 'q1', progress: 3, effects: 0 };
  const unknown = { id: 'u', operationId: 'u1', progress: 4, effects: 1, unknown: true };
  return {
    mode: 'live', binding: { ...request }, revision: request.targetCommit, health: 200, notification: 'failed', publisherReport: 'lost',
    session: { provider: 'codex', previous: 'old', current: 'old', resumed: true },
    permissions: { sandbox: 'readOnly', mutable: false, approval: 'never', networkBlocked: true, allowedSockets: ['local'], sockets: ['local'] },
    messages: { session: 'old', challenge: 'attempt', sent: 1, reply: 'attempt', received: 1 },
    teamTask: { operationId: request.operationId, attemptId: 'attempt', id: 't', resultId: 't', outcome: 'finished', results: 1, reply: 'attempt' },
    history: { before: ['a'], after: ['a', 'b', 'c'], added: ['b', 'c'] },
    queue: { before: [waiting, unknown], after: [{ ...waiting }, { ...unknown, quarantined: true }] },
  };
}

test('lost publication report and pending work permit fresh business checks with retained evidence', async () => {
  const retained = new Map();
  const receipt = await businessProbe(request, sample, (id, bytes) => retained.set(id, bytes));
  assert.equal(receipt.failureReason, null);
  assert.equal(retained.size, 6);
  for (const [name, hash] of Object.entries(receipt.evidence)) {
    const report = JSON.parse(retained.get(hash));
    assert.deepEqual(report.request, request);
    assert.equal(report.name, name);
  }
});
for (const [reason, change] of [
  ['simulation-forbidden', data => data.mode = 'simulation'],
  ['wrong-target', data => data.binding.attemptId = 'stale'],
  ['failed-codex-resume', data => data.session.resumed = false],
  ['failed-permissions', data => data.permissions.sockets.push('unapproved')],
  ['failed-messages', data => data.messages.received = 0],
  ['failed-team-task', data => data.teamTask.resultId = 'unrelated'],
  ['failed-history', data => data.history.after.push('a')],
  ['failed-queue-preserved', data => data.queue.after.pop()],
  ['failed-queue-preserved', data => data.queue.after[1].quarantined = false],
  ['failed-queue-preserved', data => data.queue.after[0].progress--],
]) test('health 200 cannot override ' + reason, async () => {
  const data = sample();
  change(data);
  assert.equal((await businessProbe(request, () => data, () => {})).failureReason, reason);
});
