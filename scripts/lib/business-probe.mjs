// Owner driver port. Only authenticated, freshly collected observations belong here.
// The owner supplies binding, open, accounting and fleet separately.
import { createHash } from 'node:crypto';

const exact = (a, b) => Array.isArray(a) && a.length === b.length && a.every((v, i) => v === b[i]);
const unique = values => Array.isArray(values) && values.every(v => typeof v === 'string' && v.length) && new Set(values).size === values.length;
const digest = value => createHash('sha256').update(value).digest('hex');

function preserved(before, after) {
  if (!Array.isArray(before) || !Array.isArray(after) || !unique(before.map(m => m.id)) || !unique(after.map(m => m.id))) return false;
  const rows = new Map(after.map(m => [m.id, m]));
  return before.every(old => {
    const row = rows.get(old.id);
    return row && old.operationId && row.operationId === old.operationId && Number.isSafeInteger(old.progress)
      && Number.isSafeInteger(row.progress) && row.progress >= old.progress
      && [0, 1].includes(old.effects) && [0, 1].includes(row.effects) && row.effects >= old.effects
      && (!old.unknown || row.effects === old.effects) && (!(old.unknown || row.unknown) || row.quarantined === true);
  });
}

/** Return the business portion of a v1 receipt. retain must durably store the exact bytes by digest. */
export async function businessProbe(request, observe, retain) {
  const evidence = {};
  const refuse = failureReason => ({ ...request, evidence, failureReason });
  if (request.version !== 1 || !['verify', 'final', 'restored'].includes(request.stage)) return refuse('invalid-stage');
  try {
    const data = await observe(request);
    if (data.mode !== 'live') return refuse('simulation-forbidden');
    const revision = request.stage === 'restored' ? request.baselineCommit : request.targetCommit;
    if (data.revision !== revision || Object.keys(request).some(key => data.binding?.[key] !== request[key])) return refuse('wrong-target');
    const { session, permissions, messages, teamTask, history, queue } = data;
    const checks = [
      ['codexResume', session, () => session.provider === 'codex' && session.previous && session.previous === session.current && session.resumed === true],
      ['permissions', permissions, () => permissions.sandbox === 'readOnly' && permissions.mutable === false
        && permissions.approval === 'never' && permissions.networkBlocked === true && unique(permissions.allowedSockets)
        && unique(permissions.sockets) && permissions.sockets.every(path => permissions.allowedSockets.includes(path))],
      ['messages', messages, () => messages.session === session.current && messages.challenge === request.attemptId
        && messages.sent === 1 && messages.reply === request.attemptId && messages.received === 1],
      ['teamTask', teamTask, () => teamTask.operationId === request.operationId && teamTask.attemptId === request.attemptId
        && teamTask.id && teamTask.id === teamTask.resultId && teamTask.outcome === 'finished' && teamTask.results === 1
        && teamTask.reply === request.attemptId],
      ['history', history, () => history.before.length > 0 && unique(history.before) && unique(history.after)
        && unique(history.added) && history.added.length >= 2 && exact(history.after, [...history.before, ...history.added])],
      ['queuePreserved', queue, () => preserved(queue.before, queue.after)],
    ];
    for (const [name, facts, ok] of checks) {
      if (!facts || !ok()) return refuse('failed-' + name.replace(/[A-Z]/g, c => '-' + c.toLowerCase()));
      const bytes = JSON.stringify({ request, revision, observation: data.observation, name, facts });
      const hash = digest(bytes);
      await retain(hash, bytes);
      evidence[name] = hash;
    }
    return { ...request, evidence, failureReason: null };
  } catch { return refuse('business-evidence-unavailable'); }
}
