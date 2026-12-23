// One journal transaction per transition. Each installation keeps its own attempt and uncertain operation.
import { begin, createRelease, finish } from './owner-release.mjs';

export function createJournal(plan, driverDigest) {
  const state = createRelease(plan, driverDigest);
  if (plan.risk !== undefined) {
    if (!['launcher', 'irreversible-migration', 'insufficient-recovery'].includes(plan.risk)) throw Error('invalid risk');
    return { ...state, risk: plan.risk };
  }
  const { version, releaseId, targetCommit, hosts, history } = state;
  const installations = hosts.map((_, cursor) => ({ cursor, touched: 0, stage: 'preflight', status: 'paused' }));
  return { version, releaseId, targetCommit, hosts, driverDigest, history, installations, status: 'paused' };
}

function transition(state, row, action) {
  // Preserve the original inventory index in every operation ID, including rollback.
  const { version, releaseId, targetCommit, hosts } = state;
  const cursor = { ...row, version, releaseId, targetCommit, hosts, history: [], independent: true };
  const next = action(cursor);
  for (const event of cursor.history) state.history.push({ ...event, cursor: row.cursor });
  for (const key of ['version', 'releaseId', 'targetCommit', 'hosts', 'history', 'independent']) delete cursor[key];
  if (next) cursor.activeOperation = next.operationId;
  else delete cursor.activeOperation;
  state.installations[row.cursor] = cursor;
  return next;
}

function summarize(state) {
  const rows = state.installations;
  state.status = rows.some(row => row.status === 'running') ? 'running'
    : rows.some(row => row.status === 'offline') ? 'waiting'
    : rows.some(row => ['failed', 'rolledBack'].includes(row.status)) ? 'failed'
    : rows.at(-1).status === 'complete' ? 'complete' : 'paused';
}

export function startJournal(state, command, index) {
  if (!state.installations) {
    if (index !== undefined) throw Error('guarded commands use the current cursor');
    return [begin(state, command)].filter(Boolean);
  }
  if (state.status === 'complete') throw Error('closed release');
  const rows = state.installations;
  if (command === 'stop') {
    if (index !== undefined) throw Error('stop covers the entire release');
    for (const row of rows) {
      if (['running', 'offline'].includes(row.status)) transition(state, row, cursor => begin(cursor, 'stop'));
    }
    state.status = 'stopped';
    return [];
  }
  if (index === undefined && command !== 'resume') throw Error('specify one installation index');
  if (index !== undefined && (!Number.isSafeInteger(index) || !rows[index])) throw Error('invalid installation index');
  const selected = index === undefined ? rows.filter(row => ['paused', 'stopped'].includes(row.status)) : [rows[index]];
  if (!selected.length) throw Error('no pending installations');
  const requests = selected.map(row => {
    if (['running', 'offline', 'complete', 'rolledBack'].includes(row.status)
        || (row.status === 'verified' && command !== 'rollback')) throw Error('installation unavailable');
    if (rows.at(-1).stage === 'final' && row !== rows.at(-1)) throw Error('fleet check pending');
    return transition(state, row, cursor => begin(cursor, command));
  });
  summarize(state);
  return requests;
}

export function finishJournal(state, request, receipt) {
  if (!state.installations) return finish(state, request, receipt);
  const rows = state.installations;
  const index = rows.findIndex(row => row.attemptId === request.attemptId);
  if (index < 0 || rows[index].activeOperation !== request.operationId) throw Error('attempt stopped');
  let next = transition(state, rows[index], cursor => finish(cursor, request, receipt));
  const failure = state.history.at(-1).failureReason;
  if (request.stage === 'preflight' && failure === 'offline') {
    rows[index].status = 'offline';
    rows[index].waitingFor = request.attemptId;
  }
  if (request.stage === 'verify' && failure === 'business-failed') {
    // Only a bound, explicit negative observation enters the signed reversal gate.
    next = transition(state, rows[index], cursor => begin(cursor, 'rollback'));
  }
  if (rows.every(row => row.status === 'verified')) {
    const last = rows.at(-1);
    last.stage = 'final';
    next = transition(state, last, cursor => begin(cursor, 'resume'));
  }
  summarize(state);
  return next;
}

export function retryOffline(state, attemptId) {
  const row = state.installations.find(item => item.status === 'offline' && item.waitingFor === attemptId);
  if (!row) return;
  delete row.waitingFor;
  row.status = 'paused';
  return startJournal(state, 'resume', row.cursor)[0];
}
