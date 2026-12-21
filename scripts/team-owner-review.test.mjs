import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { review, summarize } from './team-owner-review.mjs';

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
    assert.throws(() => summarize({ ...status, ...patch }, host, challenge, 1000), /^Error: (identity|manual-seat-review|local-work)$/);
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
    s => s.maintenance.ledger.push({}), s => s.maintenance.seats.push({}), s => s.maintenance.fenced = true,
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
