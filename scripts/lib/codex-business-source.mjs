// Transform only an approved probe session's raw observations. Keep text, socket paths and native identifiers off the wire.
import { createHash } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const id = value => {
  if (typeof value !== 'string' || !value.length) throw Error('missing-identity');
  return digest([value]);
};

function entries(rows) {
  if (!Array.isArray(rows) || new Set(rows.map(row => id(row.id))).size !== rows.length) throw Error('duplicate-history');
  return rows.map(row => digest([row.id, row.turnId, row.role, row.text]));
}

function queue(rows) {
  return rows.map(row => ({ id: id(row.id), operationId: id(row.operationId), progress: row.progress,
    effects: row.effects, unknown: row.unknown === true, quarantined: row.quarantined === true }));
}

/**
 * The observer's provisioned ports address one dedicated read-only session and a separate probe queue.
 * Each read returns complete chronological rows. send and dispatch must use their supplied idempotency keys.
 */
export function codexBusinessSource({ sessionId, historyPrefix, allowedSockets, ports }) {
  const session = id(sessionId);
  const allowed = allowedSockets.map(id);
  return async (request, signal, plan) => {
    if (plan.session !== session || !Array.isArray(historyPrefix) || !historyPrefix.length) throw Error('unapproved-session');
    const before = entries(await ports.history(signal));
    if (!same(before.slice(0, historyPrefix.length), historyPrefix)) throw Error('missing-history');
    const pending = queue(await ports.queue(signal));
    const runtime = await ports.resume(signal);
    if (runtime.mode !== 'live') return { mode: 'simulation' };
    const permissions = { sandbox: runtime.sandbox, mutable: runtime.mutable, networkBlocked: runtime.networkBlocked,
      approval: runtime.approval, sockets: runtime.sockets.map(id), allowedSockets: allowed };
    if (runtime.revision !== (request.stage === 'restored' ? request.baselineCommit : request.targetCommit)
      || runtime.provider !== 'codex' || id(runtime.sessionId) !== session || runtime.resumed !== true
      || runtime.sandbox !== 'readOnly' || runtime.mutable !== false || runtime.networkBlocked !== true
      || runtime.approval !== 'never' || permissions.sockets.some(socket => !allowed.includes(socket))) throw Error('unsafe-resume');
    signal.throwIfAborted();
    const token = request.attemptId;
    await ports.send({ operationId: request.operationId, challenge: token }, signal);
    const rows = await ports.history(signal);
    const after = entries(rows), added = rows.slice(before.length);
    if (!same(before, after.slice(0, before.length)) || added.length !== 2 || added[0].role !== 'user'
      || added[1].role !== 'assistant' || !added[0].turnId || added[0].turnId !== added[1].turnId
      || added.some(row => row.text !== token)) throw Error('failed-messages');
    signal.throwIfAborted();
    const task = await ports.dispatch({ operationId: request.operationId, challenge: token }, signal);
    const matches = (await ports.tasks(signal)).filter(row => row.operationId === request.operationId);
    if (matches.length !== 1 || id(matches[0].source.nativeSessionId) !== session || matches[0].source.providerId !== 'codex'
      || id(matches[0].source.hostId) !== request.host || matches[0].task.result.text !== token) throw Error('failed-team-task');
    const result = matches[0];
    return { mode: 'live', binding: request, revision: runtime.revision,
      session: { provider: runtime.provider, previous: session, current: id(runtime.sessionId), resumed: runtime.resumed },
      permissions, messages: { session, challenge: token, sent: 1, reply: token, received: 1 },
      teamTask: { operationId: result.operationId, attemptId: token, id: id(task.id), resultId: id(result.id),
        outcome: result.task.result.outcome, results: matches.length, reply: token },
      history: { before, after, added: after.slice(before.length) }, queue: { before: pending, after: queue(await ports.queue(signal)) } };
  };
}
