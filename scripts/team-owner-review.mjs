// Compare owner-supplied snapshots without launching a CLI, acquiring privileges or changing a hold.
import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { localObservation, inventoryObservation, stableScope, affectedMembers } from './team-owner-observation.mjs';
const id = s => typeof s === 'string' && /^[A-Za-z0-9_-]{8,128}$/.test(s);
const digest = s => createHash('sha256').update(JSON.stringify([s])).digest('hex');
function requireCheck(ok, reason) {
  if (!ok) throw new Error(reason);
}

// Only a summary leaves the owner terminal. It has no authority outside a live owner handoff.
export function summarize(local, host, challenge, now) {
  requireCheck(id(host) && host === local?.hostId && id(challenge), 'identity');
  requireCheck(!('error' in local) && !('signature' in local) && !('nonce' in local), 'unexpected-input');
  const inventory = localObservation(local);
  requireCheck(local.creating === 0 && local.claiming === 0 && local.work?.running === 0 &&
    Number.isSafeInteger(local.work.restartReports) && local.work.restartReports >= 0 && local.work.interruptedReplies === 0, 'local-work');
  return { host, challenge, observedAt: now, observation: 'local-inventory', ...inventory };
}

export function review({ plan: p, before, after, local }, now) {
  const { host, operation, challenge, source, target, writer, previous, stage } = p;
  requireCheck(id(host) && id(operation) && id(challenge) && (stage === 'initial-complete' ? previous === undefined : id(previous)) &&
    new Set([operation, challenge, previous]).size === 3 && writer.host === digest(host) &&
    typeof writer.installation === 'string' && /^[a-f0-9]{64}$/.test(writer.installation), 'plan');
  const revisions = new Map([
    ['0.3.56', '7d0a3c733f08094592fc5029f175b7175beb906b'],
    ['0.3.63', 'b0bc2199f1121a13c5a011a2248b1f150b3c6b01'],
    ['0.3.64', '3856d5e7342eb9a96cd527b6d67c86ee7d0859bc'],
  ]);
  requireCheck(revisions.has(source.version) && source.revision === revisions.get(source.version) &&
    target.version === '0.3.65' && target.revision === '689462ec348e21d6ef9925c806af48ff4fc9a465', 'release');
  const { maintenance: m, registration: h, status: s, release } = after;
  const { observedAt: start, ...first } = before;
  const { observedAt: end, ...last } = after;
  requireCheck(Number.isSafeInteger(start) && Number.isSafeInteger(end) &&
    now - start <= 120000 && start < end && end <= now, 'expired');
  requireCheck(isDeepStrictEqual(stableScope(first), stableScope(last)), 'changed');
  requireCheck(h.id === host && h.access === 'owner' && h.online === true &&
    after.installation === writer.installation && h.controller.remoteUpdate === true && m.hostId === host &&
    release.version === target.version && release.revision === target.revision, 'registration');
  requireCheck(!('error' in m) && !('error' in s) && !('error' in h) && !('error' in release), 'unexpected-input');
  requireCheck(!('pendingUpdate' in m) && !('approval' in m), 'manual-review');
  const updated = ['installed', 'released', 'initial-complete'].includes(stage);
  const expected = updated ? target : source;
  requireCheck(h.controller.version === expected.version && h.controller.revision === expected.revision &&
    s.version === expected.version && s.operationId === (updated ? operation : previous) &&
    s.phase === 'succeeded' && Number.isSafeInteger(s.updatedAt) && s.updatedAt > 0 && s.updatedAt <= start, 'operation');
  const checkHold = (generation, phase, revision) => requireCheck(m.generation === generation &&
    m.phase === phase && m.revision === revision && m.fenced === (phase === 'fenced'), 'maintenance');
  if (stage === 'initial-complete') {
    requireCheck(source.version === '0.3.56' || source.version === '0.3.63', 'initial-source');
    checkHold(4, 'open', target.revision);
    const c = m.completedUpdate;
    requireCheck(c?.installation === writer.installation && c.version === target.version &&
      c.revision === target.revision && c.operation?.id === operation &&
      Number.isSafeInteger(c.operation.requestedAt) && c.operation.requestedAt > 0 &&
      c.operation.requestedAt < s.updatedAt, 'initial-receipt');
    return affectedMembers(before.maintenance, m).length ? 'isolate-unknown-effects' : 'compare-initial-receipt-with-owner';
  }
  requireCheck(source.version === '0.3.64' && !('completedUpdate' in m), 'prior-hold');
  requireCheck(local?.host === host && local.challenge === challenge &&
    local.observation === 'local-inventory' && Number.isSafeInteger(local.observedAt) &&
    start <= local.observedAt && local.observedAt <= end, 'owner-observation');
  const states = new Map([
    ['open', [2, 'open', source.revision, 'review-drain']],
    ['drained', [3, 'drain', source.revision, 'review-fence']],
    ['fenced', [4, 'fenced', source.revision, 'check-update-journal']],
    ['installed', [4, 'fenced', source.revision, 'review-release']],
    ['released', [5, 'open', target.revision, 'compare-final-inventory']],
  ]);
  requireCheck(states.has(stage), 'stage');
  const [generation, phase, revision, next] = states.get(stage);
  checkHold(generation, phase, revision);
  if (updated) requireCheck(Number.isSafeInteger(p.requestedAt) && p.requestedAt > 0 &&
    p.requestedAt < s.updatedAt, 'old-receipt');
  return affectedMembers(before.maintenance, m, local).length ? 'isolate-unknown-effects' : next;
}

// Only the independent owner driver can issue a stage receipt. This is a supporting observation.
export function journalObservation(input, now) {
  const { request: r, plan, before, after } = input;
  const advisory = review(input, now);
  const { version, releaseId, targetCommit, baselineCommit, host, installation, generation, stage, operationId, attemptId } = r;
  requireCheck(version === 1 && typeof releaseId === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(releaseId) &&
    releaseId === plan.releaseId && targetCommit === plan.target.revision && baselineCommit === plan.source.revision &&
    host === plan.writer.host && installation === plan.writer.installation && generation === plan.generation &&
    Number.isSafeInteger(generation) && generation > 0 && attemptId === plan.attemptId && id(attemptId) &&
    stage === plan.driverStage && ['preflight','recover','reconcile','compatible','maintain'].includes(stage) &&
    typeof operationId === 'string' && operationId === plan.driverOperation &&
    operationId.split('.').length === 4 && /^(0|[1-9]\d*)$/.test(operationId.split('.')[1]) &&
    operationId === [releaseId, operationId.split('.')[1], stage, generation].join('.'), 'driver-binding');
  const scope = { version, releaseId, targetCommit, baselineCommit, host, installation, generation, stage, operationId, attemptId };
  if (stage === 'reconcile') {
    const pending = r.pendingOperationId;
    requireCheck(pending === plan.pendingOperationId && ['maintain', 'rollback'].some(previous =>
      pending === [releaseId, operationId.split('.')[1], previous, generation].join('.')), 'driver-binding');
    scope.pendingOperationId = pending;
  }
  requireCheck(isDeepStrictEqual(scope, r), 'driver-binding');
  const local = plan.stage === 'initial-complete' ? undefined : input.local;
  const isolated = affectedMembers(before.maintenance, after.maintenance, local);
  const progress = [before, after].map(row => inventoryObservation(row.maintenance).progress);
  const evidence = { ownerObservation: digest([scope, advisory, plan.stage, plan.operation, plan.challenge,
    before.observedAt, after.observedAt, after.maintenance.generation, progress, local?.progress, isolated]) };
  return { ...scope, evidence, advisory, isolated, authorized: false, failureReason: isolated.length ? 'unknown-effects' : null };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode, ...args] = process.argv.slice(2);
  try {
    const input = JSON.parse(readFileSync(0, 'utf8'));
    requireCheck((mode === 'local' && args.length === 2) || (['review', 'journal'].includes(mode) && !args.length), 'usage');
    console.log(JSON.stringify(mode === 'local' ? summarize(input, ...args, Date.now()) :
      mode === 'journal' ? journalObservation(input, Date.now()) : { advisory: review(input, Date.now()), authorized: false }));
  } catch (error) {
    const reason = error?.constructor === Error && /^[a-z-]+$/.test(error.message) ? error.message : 'invalid-input';
    console.error(JSON.stringify({ stop: reason }));
    process.exitCode = 1;
  }
}
