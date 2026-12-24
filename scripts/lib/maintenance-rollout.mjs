// The owner driver supplies authenticated, isolated ports. Never issue a delivery or retry an uncertain update.
import { createHash } from 'node:crypto';

const digest = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
class MaintenanceError extends Error {}
const requireThat = (ok, reason) => { if (!ok) throw new MaintenanceError(reason); };
const sha = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const commit = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const version = value => typeof value === 'string' && /^\d+\.\d+\.\d+$/.test(value);
const same = (expected, actual) => Object.keys(expected).every(key => expected[key] === actual?.[key]);

// Include archived receipts in the observation. A missing row cannot stand in for a successful delivery.
function progress(rows) {
  const byId = new Map();
  requireThat(Array.isArray(rows), 'missing-progress');
  for (const row of rows) {
    requireThat(sha(row.id) && !byId.has(row.id) && Number.isSafeInteger(row.sequence) && row.sequence >= 0
      && Number.isSafeInteger(row.dispatches) && row.dispatches >= 0 && typeof row.uncertain === 'boolean'
      && (!row.uncertain || row.isolated === true), 'invalid-progress');
    byId.set(row.id, row);
  }
  return byId;
}

export function preserved(before, after) {
  const current = progress(after);
  for (const [id, prior] of progress(before)) {
    const now = current.get(id);
    requireThat(now && now.sequence >= prior.sequence && now.dispatches >= prior.dispatches
      && now.dispatches <= prior.dispatches + (prior.dispatches === 0 && !prior.uncertain ? 1 : 0),
    'lost-or-repeated-progress');
  }
  return digest([before, after]);
}

function binding(plan, row) {
  const { host, installation, generation, baselineCommit, baselineVersion } = row;
  const { releaseId, targetCommit, targetVersion } = plan;
  requireThat(sha(host) && sha(installation) && commit(baselineCommit) && commit(targetCommit)
    && baselineCommit !== targetCommit && version(targetVersion) && version(baselineVersion)
    && Number.isSafeInteger(generation) && generation > 0 && Number.isSafeInteger(generation + 3), 'bad-plan');
  const target = { installation, revision: targetCommit, version: targetVersion };
  const operationId = digest([releaseId, host, generation, baselineCommit, baselineVersion, target]);
  return { target, operationId, finalGeneration: generation + (generation === 1 ? 3 : 2) };
}

// An isolated replacement enters the same generation and receipt checks as an ordinary plan.
export function recoveryOperation(plan, row) {
  requireThat(typeof plan.releaseId === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(plan.releaseId)
    && plan.hosts.length === 1 && plan.hosts[0] === row && row.acceptInterruption === true, 'bad-recovery-plan');
  progress(row.progress);
  return binding(plan, row).operationId;
}

function checkIdentity(row, view) {
  requireThat(same({ host: row.host, installation: row.installation }, view), 'registration-changed');
  requireThat(view.online === true, 'offline');
  requireThat(Array.isArray(view.seats), 'missing-seats');
  preserved(row.progress, view.progress);
}

function checkOpen(plan, row, view) {
  checkIdentity(row, view);
  const { target, operationId, finalGeneration } = binding(plan, row);
  requireThat(view.generation === finalGeneration && view.phase === 'open' && view.fenced === false
    && !view.pendingUpdate && !view.approval && view.seats.every(seat => seat.held === false), 'residual-hold');
  requireThat(same(target, view.completedUpdate) && view.completedUpdate.operation?.id === operationId
    && view.revision === target.revision && same({ revision: target.revision, version: target.version }, view.live),
  'wrong-binding');
}

function pending(plan, row, view) {
  const { target, operationId } = binding(plan, row);
  const first = row.generation === 1;
  const intent = first ? view.approval : view.pendingUpdate;
  requireThat(same(target, intent) && intent.operation?.id === operationId
    && view.generation === row.generation + (first ? 2 : 1)
    && view.phase === (first ? 'drain' : 'open') && (first ? !view.revision : view.revision === row.baselineCommit),
  'foreign-operation');
  return intent;
}

function source(row, view) {
  requireThat(view.fenced === false && same({ revision: row.baselineCommit, version: row.baselineVersion }, view.live),
    'baseline-drift');
  if (row.generation === 1) {
    requireThat(view.phase === 'drain' && !view.revision && !view.pendingUpdate
      && view.seats.every(seat => seat.held === true), 'unexpected-drain');
  } else {
    requireThat(view.phase === 'open' && view.revision === row.baselineCommit && !view.pendingUpdate && !view.approval
      && view.seats.every(seat => seat.held === false), 'unexpected-pin');
  }
}

async function maintain(plan, row, request, ports) {
  const { target, operationId, finalGeneration } = binding(plan, row);
  const first = row.generation === 1;
  const read = async () => {
    const view = await ports.read(row.host);
    checkIdentity(row, view);
    return view;
  };
  let view = await read();
  if (view.generation === finalGeneration) {
    requireThat(view.completedUpdate?.operation?.id === operationId, "authorization-changed");
    return view;
  }
  if (view.pendingUpdate || view.approval?.operation) {
    pending(plan, row, view);
    throw new MaintenanceError('awaiting-receipt');
  }
  source(row, view);
  if (first && view.generation === 1 && !view.approval) {
    requireThat(row.acceptInterruption === true, 'interruption-not-approved');
    await ports.once(request, view, { action: 'authorize_update', generation: 1, installation: row.installation,
      version: target.version, targetRevision: target.revision, acceptInterruption: true });
    view = await read();
    source(row, view);
  }
  requireThat(first ? row.acceptInterruption === true && view.generation === 2 && same(target, view.approval)
    && !view.approval.operation : view.generation === row.generation, 'authorization-changed');
  await ports.once(request, view, { version: target.version, operationId });
  return read();
}

function scope(plan, request) {
  requireThat(request.version === 1 && typeof request.attemptId === 'string' && request.attemptId.length > 0
    && typeof plan.releaseId === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(plan.releaseId)
    && same({ releaseId: plan.releaseId, targetCommit: plan.targetCommit }, request), 'wrong-release');
  const hosts = plan.hosts;
  requireThat(Array.isArray(hosts) && hosts.length && ['host', 'installation'].every(key =>
    new Set(hosts.map(row => row[key])).size === hosts.length), 'bad-inventory');
  for (const row of hosts) {
    binding(plan, row);
    progress(row.progress);
  }
  const index = hosts.findIndex(row => row.host === request.host);
  const row = hosts[index];
  requireThat(row && same({ generation: row.generation, installation: row.installation,
    baselineCommit: row.baselineCommit }, request), 'wrong-host');
  const operation = stage => [plan.releaseId, index, stage, row.generation].join('.');
  requireThat(request.operationId === operation(request.stage) &&
    (request.stage !== 'reconcile' || request.pendingOperationId === operation('maintain')), 'wrong-operation');
  return { row, index };
}

// Invoked separately from automatic recovery. Withdrawal never claims an in-flight installation was stopped.
export async function withdraw(plan, request, ports) {
  const { row } = scope(plan, request);
  requireThat(request.stage === 'recover', 'owner-recovery-required');
  const view = await ports.read(row.host);
  requireThat(same({ host: row.host, installation: row.installation }, view), 'registration-changed');
  const first = row.generation === 1;
  const { target, operationId } = binding(plan, row);
  if (first && view.generation === 2) {
    requireThat(view.phase === 'drain' && same(target, view.approval) && !view.approval.operation, 'foreign-operation');
  } else {
    pending(plan, row, view);
    if (!first) {
      checkIdentity(row, view);
      source(row, { ...view, pendingUpdate: undefined });
    }
  }
  await ports.once(request, view, { action: 'revoke_update', generation: view.generation, ...(!first && { operationId }) });
  const result = await ports.read(row.host);
  requireThat(result.generation === view.generation + 1 && !result.approval && !result.pendingUpdate
    && result.host === row.host && result.installation === row.installation, 'withdrawal-unconfirmed');
  if (first) requireThat(result.phase === 'drain' && !result.revision, 'withdrawal-unconfirmed');
  else source(row, result);
  return digest(result);
}

async function fleet(plan, ports) {
  const rows = await ports.inventory();
  requireThat(rows.length === plan.hosts.length, 'fleet-changed');
  for (const row of plan.hosts) checkOpen(plan, row, rows.find(view => view.host === row.host));
  return digest(rows);
}

// Dispatch only the forward maintenance and business stages. The owner cursor handles stop, recovery and rollback.
export async function maintenanceStage(plan, request, ports) {
  const evidence = {};
  try {
    const { row, index } = scope(plan, request);
    const { stage } = request;
    requireThat(['maintain', 'verify', 'final'].includes(stage), 'unsupported-stage');
    requireThat(stage !== 'final' || index === plan.hosts.length - 1, 'premature-final');
    requireThat(!request.independent || !plan.risk, 'guarded-release');
    if (!request.independent || stage === 'final') {
      for (const previous of plan.hosts.slice(0, index)) {
        checkOpen(plan, previous, await ports.read(previous.host));
      }
    }
    const view = stage === 'maintain' ? await maintain(plan, row, request, ports) : await ports.read(row.host);
    checkOpen(plan, row, view);
    evidence.binding = digest([request, view.live, view.completedUpdate]);
    evidence.open = digest([request, view.generation, view.phase, view.fenced, view.seats]);
    if (stage === 'maintain') evidence.updated = digest(view.completedUpdate);
    else {
      const result = await ports.probe(request);
      if (request.independent) {
        requireThat(same(request, result), 'unbound-probe');
        // An unreachable observer cannot confirm a failed business check.
        requireThat(result.failureReason === null || /^failed-(codex-resume|permissions|messages|team-task|history|queue-preserved)$/.test(result.failureReason),
          'business-unconfirmed');
      }
      requireThat(same(request, result) && result.failureReason === null, 'business-failed');
      for (const key of ['accounting', 'codexResume', 'permissions', 'messages', 'teamTask', 'history']) {
        requireThat(sha(result.evidence?.[key]), 'missing-business-evidence');
        evidence[key] = result.evidence[key];
      }
      const observed = await ports.read(row.host);
      checkOpen(plan, row, observed);
      evidence.queuePreserved = preserved(view.progress, observed.progress);
      if (stage === 'final') evidence.fleet = await fleet(plan, ports);
    }
    return { ...request, evidence, failureReason: null };
  } catch (error) {
    return { ...request, evidence, failureReason: error instanceof MaintenanceError ? error.message : 'observation-failed' };
  }
}

// A reconnect can prove success. Absence requires independent investigation outside this read-only path.
export async function reconcileApplied(plan, request, ports) {
  const { row } = scope(plan, request);
  requireThat(request.stage === 'reconcile', 'wrong-stage');
  const proof = await ports.reconciliation(request);
  requireThat(same(request, proof) && proof.failureReason === null
    && sha(proof.evidence?.ownerAuthorized) && sha(proof.evidence.quiescent), 'uncertain-operation');
  const view = await ports.read(row.host);
  checkOpen(plan, row, view);
  return { ...request, outcome: 'applied', failureReason: null, evidence: {
    ownerAuthorized: proof.evidence.ownerAuthorized, quiescent: proof.evidence.quiescent,
    observedState: digest([request, view]),
  } };
}
