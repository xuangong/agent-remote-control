// Driver-side verification of individual observations. Only the independent driver can complete a stage.
import { createHash, verify } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

const roles = {
  preflight: ['managementAfterRestart', 'recoveryAfterRestart'],
  recover: ['ownerAuthorized', 'managementAfterRestart', 'recoveryAfterRestart'],
  reconcile: ['ownerAuthorized'],
  compatible: ['ownerAuthorized'],
};
const results = {
  managementAfterRestart: 'protected-management-confirmed',
  recoveryAfterRestart: 'independent-repair-confirmed',
  ownerAuthorized: 'owner-approved-attempt',
};
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const validId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{8,128}$/.test(value);

// Each signed report covers the complete v1 request, including attemptId and any pendingOperationId.
// Keys, active attempt, measured boot pair and storage come from the independent operator.
export function ownerEvidence(request, reports, ports) {
  return verifyReports(request, reports, ports, false);
}

// Validate independent authority before repair. This never substitutes for the two post-restart reports.
export function repairApproval(request, report, ports) {
  return verifyReports(request, { ownerAuthorized: report }, ports, true);
}

async function verifyReports(request, reports, { active, publicKeys, retain, now }, approvalOnly) {
  const failure = failureReason => ({ evidence: {}, failureReason });
  try {
    request = structuredClone(request);
    const stage = request.stage;
    if (request.version !== 1 || !Object.hasOwn(roles, stage)) return failure('unsupported-owner-stage');
    if (approvalOnly && stage !== 'recover') return failure('unsupported-owner-stage');
    const required = approvalOnly ? ['ownerAuthorized'] : roles[stage];
    const context = structuredClone(await active());
    if (!isDeepStrictEqual(context.request, request) || !validId(request.attemptId)) return failure('inactive-attempt');
    const { previousBoot, currentBoot, startedAt } = context;
    if (!Number.isSafeInteger(startedAt) || startedAt <= 0 || (required.includes('managementAfterRestart') &&
        (!validId(previousBoot) || !validId(currentBoot) || previousBoot === currentBoot))) return failure('missing-boot-pair');
    const evidence = {}, keys = new Set(), pending = [];
    const fresh = (at, time) => Number.isSafeInteger(at) && at >= startedAt && at <= time && time - at < 120000;
    for (const role of required) {
      const key = publicKeys[role], report = reports[role];
      if (key?.type !== 'public' || key.asymmetricKeyType !== 'ed25519') return failure('missing-owner-anchor');
      const fingerprint = sha(key.export({ type: 'spki', format: 'der' }));
      if (keys.has(fingerprint)) return failure('shared-owner-anchor');
      keys.add(fingerprint);
      if (!report || !fresh(report.at, now())) return failure('missing-or-expired-report');
      const expected = { domain: 'arc-release-owner-v1', request, role,
        ...(role === 'ownerAuthorized' ? {} : { previousBoot, currentBoot }),
        at: report.at, result: results[role] };
      if (!isDeepStrictEqual(report.body, expected)) return failure('owner-report-mismatch');
      const bytes = Buffer.from(JSON.stringify(report.body));
      if (!verify(null, bytes, key, report.signature)) return failure('invalid-owner-report');
      evidence[role] = sha(bytes);
      pending.push({ digest: evidence[role], bytes, at: report.at });
    }
    for (const { digest, bytes } of pending) {
      if (sha(await retain(digest, bytes)) !== digest) return failure('owner-storage-mismatch');
    }
    if (!isDeepStrictEqual(await active(), context) || !pending.every(row => fresh(row.at, now())))
      return failure('stale-owner-attempt');
    return { evidence, failureReason: null };
  } catch {
    return failure('owner-evidence-unavailable');
  }
}
