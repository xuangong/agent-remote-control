// Compare owner-supplied snapshots without launching a CLI, acquiring privileges or changing a hold.
import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const empty = a => Array.isArray(a) && !a.length;
const id = s => typeof s === 'string' && /^[A-Za-z0-9_-]{8,128}$/.test(s);
const digest = s => createHash('sha256').update(JSON.stringify([s])).digest('hex');
function requireCheck(ok, reason) {
  if (!ok) throw new Error(reason);
}

// Only a summary leaves the owner terminal. It has no authority outside a live owner handoff.
export function summarize(local, host, challenge, now) {
  requireCheck(id(host) && host === local?.hostId && id(challenge), 'identity');
  requireCheck(!('error' in local) && !('signature' in local) && !('nonce' in local), 'unexpected-input');
  requireCheck(empty(local.seats) && empty(local.chains), 'manual-seat-review');
  requireCheck(local.creating === 0 && local.claiming === 0 && local.work?.running === 0 &&
    local.work.restartReports === 0 && local.work.interruptedReplies === 0, 'local-work');
  return { host, challenge, observedAt: now, observation: 'empty-local-inventory' };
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
  requireCheck(isDeepStrictEqual(first, last), 'changed');
  requireCheck(h.id === host && h.access === 'owner' && h.online === true &&
    after.installation === writer.installation && h.controller.remoteUpdate === true && m.hostId === host &&
    release.version === target.version && release.revision === target.revision, 'registration');
  requireCheck(!('error' in m) && !('error' in s) && !('error' in h) && !('error' in release), 'unexpected-input');
  requireCheck(empty(m.seats) && empty(m.ledger) && empty(m.chains) && !('approval' in m), 'manual-review');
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
    return 'compare-initial-receipt-with-owner';
  }
  requireCheck(source.version === '0.3.64' && !('completedUpdate' in m), 'prior-hold');
  requireCheck(local?.host === host && local.challenge === challenge &&
    local.observation === 'empty-local-inventory' && Number.isSafeInteger(local.observedAt) &&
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
  return next;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode, ...args] = process.argv.slice(2);
  try {
    const input = JSON.parse(readFileSync(0, 'utf8'));
    requireCheck((mode === 'local' && args.length === 2) || (mode === 'review' && !args.length), 'usage');
    console.log(JSON.stringify(mode === 'local' ? summarize(input, ...args, Date.now()) :
      { advisory: review(input, Date.now()), authorized: false }));
  } catch (error) {
    const reason = error?.constructor === Error && /^[a-z-]+$/.test(error.message) ? error.message : 'invalid-input';
    console.error(JSON.stringify({ stop: reason }));
    process.exitCode = 1;
  }
}
