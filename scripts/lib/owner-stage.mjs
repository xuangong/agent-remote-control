// The independent executor supplies trusted management, enrollment, rollback and observer ports.
import { isDeepStrictEqual } from 'node:util';
import { maintenanceStage, reconcileApplied } from './maintenance-rollout.mjs';
import { ownerEvidence, repairApproval } from './owner-restart-evidence.mjs';
import { authenticatedBusinessProbe } from './business-observer.mjs';

export async function ownerStage(plan, request, ports) {
  const refused = failureReason => ({ ...request, evidence: {}, failureReason });
  async function active() {
    const current = await ports.active();
    if (!isDeepStrictEqual(current.request, request)) throw Error('inactive');
    return current;
  }
  const { stage, host } = request;
  const index = plan.hosts.findIndex(row => row.host === host);
  const row = plan.hosts[index];
  if (!row || request.version !== 1 || request.releaseId !== plan.releaseId || request.targetCommit !== plan.targetCommit
    || request.operationId !== [plan.releaseId, index, stage, row.generation].join('.')
    || ['baselineCommit', 'generation', 'installation'].some(key => row[key] !== request[key])) return refused('wrong-target');
  const probe = async binding => {
    const before = await ports.read(host);
    const options = await ports.observer(binding);
    await active();
    const receipt = await authenticatedBusinessProbe(binding, options);
    if (receipt.failureReason) return receipt;
    const after = await ports.read(host);
    const accounting = await ports.accounting(binding, before, after);
    await active();
    return { ...receipt, evidence: { ...receipt.evidence, accounting } };
  };
  try {
    await active();
    if (request.independent && plan.risk) return refused('guarded-release');
    if (['maintain', 'verify', 'final'].includes(stage)) {
      return await maintenanceStage(plan, request, { ...ports, probe });
    }
    if (stage === 'restored') {
      const receipt = await probe(request);
      if (receipt.failureReason) return receipt;
      const { binding, open } = await ports.restored(request);
      return { ...receipt, evidence: { ...receipt.evidence, binding, open } };
    }
    if (stage === 'rollback') {
      await ports.rollback(request);
      const { binding, open, baselineRestored } = await ports.restored(request);
      return { ...request, evidence: { binding, open, baselineRestored }, failureReason: null };
    }
    if (stage === 'preflight' && request.independent) {
      const view = await ports.read(host);
      if (view.host !== host || view.installation !== row.installation) return refused('registration-changed');
      if (view.online === false) return refused('offline');
      if (view.online !== true) return refused('unknown-availability');
    }
    const reports = {};
    if (stage !== 'preflight') reports.ownerAuthorized = await ports.approval(request);
    if (stage === 'recover') {
      const approved = await repairApproval(request, reports.ownerAuthorized, ports);
      if (approved.failureReason) return refused(approved.failureReason);
      await active();
      await ports.repair(request);
    }
    if (stage === 'preflight' || stage === 'recover') {
      const { managementAfterRestart, recoveryAfterRestart } = await ports.restartReports(request);
      Object.assign(reports, { managementAfterRestart, recoveryAfterRestart });
    }
    const owner = await ownerEvidence(request, reports, ports);
    if (owner.failureReason) return refused(owner.failureReason);
    const evidence = { ...owner.evidence };
    if (stage === 'recover') evidence.reconciled = await ports.reconciled(request);
    if (stage === 'compatible' || stage === 'preflight') evidence.baselineCompatible = await ports.compatible(request);
    if (stage === 'compatible' || stage === 'reconcile') evidence.quiescent = await ports.quiescent(request);
    await active();
    if (stage === 'reconcile') {
      const reconciliation = () => ({ ...request, evidence, failureReason: null });
      return await reconcileApplied(plan, request, { ...ports, reconciliation });
    }
    if (!Object.values(evidence).every(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)))
      return refused('incomplete-evidence');
    return { ...request, evidence, failureReason: null };
  } catch (error) { ports.diagnostic?.(error); return refused('owner-stage-failed'); }
}
