import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { review, summarize, journalObservation } from './team-owner-review.mjs';

const host = 'fixture-host', challenge = 'fresh-nonce', operation = 'next-operation', previous = 'last-operation';
const writer = { host: createHash('sha256').update(JSON.stringify([host])).digest('hex'), installation: 'b'.repeat(64) };
const source = { version: '0.3.64', revision: '3856d5e7342eb9a96cd527b6d67c86ee7d0859bc' };
const target = { version: '0.3.65', revision: '689462ec348e21d6ef9925c806af48ff4fc9a465' };
const status = { hostId: host, seats: [], chains: [], creating: 0, claiming: 0,
  work: { running: 0, restartReports: 0, interruptedReplies: 0 } };

function fixture(stage = 'open', generation = 2, phase = 'open') {
  const initial = stage === 'initial-complete';
  const current = initial || stage === 'installed' || stage === 'released' ? target : source;
  const plan = { stage, host, challenge, operation, previous: initial ? undefined : previous,
    source, target, writer, requestedAt: 400 };
  const before = { observedAt: 1000, installation: writer.installation, release: target,
    registration: { id: host, access: 'owner', online: true, controller: { ...current, remoteUpdate: true } },
    status: { phase: 'succeeded', version: current.version, updatedAt: 500, operationId: current === target ? operation : previous },
    maintenance: { hostId: host, generation, phase, revision: phase === 'open' ? current.revision : source.revision,
      fenced: phase === 'fenced', seats: [], ledger: [], chains: [] } };
  if (initial) {
    plan.source = { version: '0.3.63', revision: 'b0bc2199f1121a13c5a011a2248b1f150b3c6b01' };
    before.maintenance.completedUpdate = { ...target, installation: writer.installation, operation: { id: operation, requestedAt: 400 } };
  }
  return structuredClone({ plan, before, after: { ...structuredClone(before), observedAt: 1200 },
    local: initial ? undefined : summarize(status, host, challenge, 1100) });
}

for (const [stage, generation, phase, advice] of [
  ['open', 2, 'open', 'review-drain'], ['drained', 3, 'drain', 'review-fence'],
  ['fenced', 4, 'fenced', 'check-update-journal'], ['installed', 4, 'fenced', 'review-release'],
  ['released', 5, 'open', 'compare-final-inventory'], ['initial-complete', 4, 'open', 'compare-initial-receipt-with-owner'],
]) test(stage, () => assert.equal(review(fixture(stage, generation, phase), 1300), advice));

test('no identifiers or report content in errors', () => {
  for (const patch of [{ hostId: 'different' }, { seats: [{ secret: 'private' }] }, { chains: [{}] },
    { work: null }, { creating: 1 }, { claiming: 1 }, { work: { ...status.work, interruptedReplies: 1 } }]) {
    assert.throws(() => summarize({ ...status, ...patch }, host, challenge, 1000), /^Error: (identity|invalid-inventory|local-work)$/);
  }
});

test('reject stale, future, mixed and replayed evidence', () => {
  for (const now of [1199, 121001]) assert.throws(() => review(fixture(), now), /expired/);
  for (const mutate of [f => f.local.challenge = operation, f => f.local.observedAt = 999,
    f => f.after.maintenance.generation++, f => f.plan.writer.host = 'c'.repeat(64),
    f => f.plan.operation = previous, f => f.plan.target.revision = source.revision]) {
    const f = fixture();
    mutate(f);
    assert.throws(() => review(f, 1300));
  }
});

test('stable conflicts still stop', () => {
  for (const mutate of [s => s.registration.online = false, s => s.registration.controller.revision = target.revision,
    s => s.installation = 'a'.repeat(64), s => s.release.version = '0.3.66', s => s.status.phase = 'failed',
    s => s.maintenance.pendingUpdate = {}, s => s.maintenance.seats.push({}), s => s.maintenance.fenced = true,
    s => s.maintenance.approval = {}, s => s.maintenance.generation += 2, s => s.status.operationId = operation]) {
    const f = fixture();
    [f.before, f.after].forEach(mutate);
    assert.throws(() => review(f, 1300));
  }
});
test('receipt must postdate operation and match the first installation', () => {
  const f = fixture('installed', 4, 'fenced');
  f.plan.requestedAt = 500;
  assert.throws(() => review(f, 1300), /old-receipt/);
  const g = fixture('initial-complete', 4, 'open');
  for (const row of [g.before, g.after]) row.maintenance.completedUpdate.installation = 'c'.repeat(64);
  assert.throws(() => review(g, 1300), /initial-receipt/);
});

test('refuse mixed command errors and a pinned source on the first-load path', () => {
  assert.throws(() => summarize({ ...status, error: {} }, host, challenge, 1000), /unexpected-input/);
  const f = fixture('initial-complete', 4, 'open');
  f.plan.source = source;
  assert.throws(() => review(f, 1300), /initial-source/);
});

function queuedFixture() {
  const f = fixture();
  const seat = { teamId: 'private-team', memberId: 'private-member' };
  const live = { active: false, pending: 0, background: 0, children: 0 };
  f.local = summarize({ ...status, work: { ...status.work, restartReports: 1 },
    chains: [{ key: 'original-chain', pending: 1, sending: true }],
    seats: [{ ...seat, live, unsettled: false, reports: 1, heldReports: 1, sending: true,
      pendingIds: ['private-report'], unsaved: false }] }, host, challenge, 1100);
  for (const row of [f.before, f.after]) {
    row.maintenance.seats.push({ ...seat, activity: 'idle', background: 0, queued: ['private-id'],
      unresolved: [], reports: [{ id: 'private-report', notification: 'failed' }] });
    row.maintenance.ledger.push({ day: 'synthetic-day' });
  }
  f.request = { version: 1, releaseId: 'fixture', host: writer.host, installation: writer.installation,
    generation: 2, stage: 'preflight', operationId: 'fixture.0.preflight.2', attemptId: 'fixture-attempt',
    targetCommit: target.revision, baselineCommit: source.revision };
  Object.assign(f.plan, { releaseId: 'fixture', generation: 2, driverStage: 'preflight',
    driverOperation: f.request.operationId, attemptId: f.request.attemptId });
  return f;
}

test('queued, pending receipts and failed notifications retain progress without blocking', () => {
  const f = queuedFixture();
  f.after.maintenance.seats[0].queued.push('new-id');
  const original = structuredClone(f);
  const result = journalObservation(f, 1300);
  assert.equal(result.advisory, 'review-drain');
  assert.equal(result.failureReason, null);
  assert.deepEqual(Object.keys(result.evidence), ['ownerObservation']);
  assert.equal(result.authorized, false);
  assert.doesNotMatch(JSON.stringify(result), /private-|original-chain|synthetic-day/);
  assert.deepEqual(f, original);
  f.after.maintenance.seats[0].queued.push('another-id');
  assert.notDeepEqual(journalObservation(f, 1300).evidence, result.evidence);
});

test('unknown dispatch on either read or local observation stays isolated, never replayed', () => {
  for (const mutate of [
    f => f.before.maintenance.seats[0].unresolved.push('unknown-id'),
    f => f.after.maintenance.seats[0].activity = 'busy',
    f => f.local.isolated = [...f.local.members],
  ]) {
    const f = queuedFixture();
    mutate(f);
    const result = journalObservation(f, 1300);
    assert.deepEqual(result.isolated, f.local.members);
    assert.equal(result.failureReason, 'unknown-effects');
    assert.equal(result.advisory, 'isolate-unknown-effects');
  }
});

test('external requests cannot reuse evidence from another release, attempt or installation', () => {
  for (const key of Object.keys(queuedFixture().request)) {
    const f = queuedFixture();
    f.request[key] = 'changed';
    assert.throws(() => journalObservation(f, 1300), /driver-binding/);
  }
  const f = queuedFixture();
  f.after.maintenance.seats[0].memberId = 'changed';
  assert.throws(() => journalObservation(f, 1300), /changed/);
});

test('reconciliation preserves the outstanding operation without deciding its outcome', () => {
  const f = queuedFixture();
  f.request.stage = f.plan.driverStage = 'reconcile';
  f.request.operationId = f.plan.driverOperation = 'fixture.0.reconcile.2';
  f.request.pendingOperationId = f.plan.pendingOperationId = 'fixture.0.maintain.2';
  const observation = journalObservation(f, 1300);
  assert.equal(observation.pendingOperationId, f.request.pendingOperationId);
  assert.equal(observation.outcome, undefined);
  f.request.pendingOperationId = 'fixture.0.rollback.2';
  assert.throws(() => journalObservation(f, 1300), /driver-binding/);
});
