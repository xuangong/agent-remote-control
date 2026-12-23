// One durable cursor per release. A retry keeps the operation ID and changes the attempt.
import { randomUUID } from 'node:crypto';

const valid = (ok, reason = 'invalid plan') => { if (!ok) throw Error(reason); };
const matches = (value, pattern) => typeof value === 'string' && pattern.test(value);
const digest = value => matches(value, /^[a-f0-9]{64}$/);
const commit = value => matches(value, /^[a-f0-9]{40}$/);

export function createRelease({ releaseId, targetCommit, hosts }, driverDigest) {
  valid(matches(releaseId, /^[a-zA-Z0-9_-]{1,80}$/) && commit(targetCommit) && digest(driverDigest));
  valid(Array.isArray(hosts) && hosts.length > 0);
  for (const key of ['host', 'installation']) valid(new Set(hosts.map(row => row[key])).size === hosts.length);
  const targets = hosts.map(({ host, installation, generation, baselineCommit }) => {
    valid(digest(host) && digest(installation) && Number.isSafeInteger(generation) && generation > 0);
    valid(commit(baselineCommit) && baselineCommit !== targetCommit);
    return { host, installation, generation, baselineCommit };
  });
  return { version: 1, releaseId, targetCommit, driverDigest, hosts: targets, cursor: 0,
    touched: 0, stage: 'preflight', status: 'paused', history: [] };
}

const business = ['binding', 'open', 'queuePreserved', 'accounting', 'codexResume', 'permissions', 'messages', 'teamTask', 'history'];
export const checks = {
  reconcile: ['ownerAuthorized', 'quiescent', 'observedState'],
  preflight: ['baselineCompatible', 'managementAfterRestart', 'recoveryAfterRestart'],
  maintain: ['updated', 'binding', 'open'],
  verify: business,
  final: [...business, 'fleet'],
  recover: ['ownerAuthorized', 'managementAfterRestart', 'recoveryAfterRestart', 'reconciled'],
  compatible: ['ownerAuthorized', 'baselineCompatible', 'quiescent'],
  rollback: ['baselineRestored', 'binding', 'open'],
  restored: business,
};

export function begin(state, command) {
  valid(state.version === 1 && !['complete', 'rolledBack'].includes(state.status), 'closed release');
  const commandId = randomUUID();
  state.history.push({ at: Date.now(), command, commandId, cursor: state.cursor });
  if (command === 'stop') {
    state.history.push({ at: Date.now(), stage: state.stage, attemptId: state.attemptId, failureReason: 'owner-stop' });
    state.status = 'stopped';
    delete state.attemptId;
    return;
  }
  valid(state.status !== 'running', 'stop the previous attempt first');
  if (command === 'rollback' && state.recovering) throw Error('finish recovery first');
  if (command === 'rollback' && !state.reversing) {
    valid(state.touched > 0, 'no maintenance attempted');
    state.reversing = true;
    state.cursor = state.touched - 1;
    state.stage = 'compatible';
  }
  valid(['resume', 'rollback', 'recover'].includes(command), 'unknown command');
  state.status = 'running';
  state.attemptId = commandId;
  if (command === 'recover') state.recovering = true;
  // Refresh admission evidence after interruption, including an uncertain dispatch.
  if (state.stage === 'maintain') state.stage = 'preflight';
  if (state.stage === 'rollback') state.stage = 'compatible';
  return dispatch(state);
}

function dispatch(state) {
  const { version, releaseId, targetCommit, cursor, attemptId } = state;
  const stage = state.recovering ? 'recover' : state.uncertain ? 'reconcile' : state.stage;
  if (stage === 'maintain') state.touched = cursor + 1;
  const operationId = [releaseId, cursor, stage, state.hosts[cursor].generation].join('.');
  const request = { version, releaseId, targetCommit, ...state.hosts[cursor], stage, operationId, attemptId };
  if (state.independent) request.independent = true;
  if (stage === 'reconcile') request.pendingOperationId = state.uncertain;
  if (stage === 'maintain' || stage === 'rollback') state.uncertain = operationId;
  state.history.push({ at: Date.now(), request });
  return request;
}

export function finish(state, request, receipt) {
  valid(state.status === 'running' && request.attemptId === state.attemptId, 'attempt stopped');
  const stage = request.stage;
  const bound = Object.keys(request).every(key => receipt?.[key] === request[key]);
  const evidence = {};
  let failureReason = bound ? null : 'missing-or-unbound-receipt';
  if (bound) {
    for (const key of checks[stage]) {
      if (digest(receipt.evidence?.[key])) evidence[key] = receipt.evidence[key];
      else failureReason ??= 'missing-' + key;
    }
    if (receipt.failureReason !== null) failureReason = matches(receipt.failureReason, /^[a-z][a-z0-9-]{0,63}$/)
      ? receipt.failureReason : 'invalid-result';
  }
  const outcome = stage === 'reconcile' && ['applied', 'absent'].includes(receipt?.outcome) ? receipt.outcome : undefined;
  if (stage === 'reconcile' && !outcome) failureReason ??= 'unknown-effect';
  state.history.push({ at: Date.now(), stage, attemptId: request.attemptId, evidence, failureReason, outcome });
  if (failureReason) state.status = 'failed';
  else if (stage === 'reconcile') {
    if (outcome === 'applied') {
      if (state.uncertain.includes('.rollback.')) state.stage = 'restored';
      else if (!state.reversing) state.stage = 'verify';
    }
    delete state.uncertain;
  } else if (stage === 'recover') {
    delete state.recovering;
    state.status = 'stopped';
  } else if (stage === 'verify') {
    if (state.independent) state.status = 'verified';
    else if (state.cursor + 1 === state.hosts.length) state.stage = 'final';
    else {
      state.cursor++;
      state.stage = 'preflight';
      state.status = 'paused';
    }
  } else if (stage === 'restored') {
    if (state.independent || state.cursor === 0) state.status = 'rolledBack';
    else {
      state.cursor--;
      state.stage = 'compatible';
      state.status = 'paused';
    }
  } else if (stage === 'final') state.status = 'complete';
  else state.stage = { preflight: 'maintain', maintain: 'verify', compatible: 'rollback', rollback: 'restored' }[stage];
  if (!failureReason && ['maintain', 'rollback'].includes(stage)) delete state.uncertain;
  if (state.status === 'running') return dispatch(state);
  delete state.attemptId;
}
