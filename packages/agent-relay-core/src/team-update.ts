/** Bind a reviewed installation to one owner update. Registration and heartbeat only read its receipt. */
import { createHash } from 'node:crypto';
import { isControllerUpdateRefusal, compareControllerVersions, isControllerVersion, type ControllerRelease } from '@orchardworks/agent-remote-protocol';
import type { BrokerState } from './broker-state.js';
import { BrokerError, type Host, type RpcResponse } from './broker-types.js';
import type { TeamHold } from './team-maintenance.js';

export interface UpdateApproval {
  installation: string;
  version: string;
  revision: string;
  operation?: { id: string; requestedAt: number };
}
export function validApproval(value: unknown): value is UpdateApproval {
  if (!value || typeof value !== 'object') return false;
  const { installation, version, revision, operation } = value as UpdateApproval;
  return typeof installation === 'string' && /^[a-f0-9]{64}$/.test(installation)
    && isControllerVersion(version) && typeof revision === 'string' && /^[a-f0-9]{40}$/.test(revision)
    && (operation === undefined || (!!operation && typeof operation.id === 'string' && /^[A-Za-z0-9_-]{8,128}$/.test(operation.id)
      && Number.isSafeInteger(operation.requestedAt) && operation.requestedAt > 0));
}

export function installationMatches(installationId: string | undefined, approval: UpdateApproval) {
  return !!installationId && createHash('sha256').update(JSON.stringify([installationId])).digest('hex') === approval.installation;
}

export function selected(state: BrokerState, host: Host, approval: UpdateApproval) {
  return !!host.installationId && state.hosts.get(host.id) === host
    && state.teamRegistration?.(host.id, host.installationId) === 'selected'
    && installationMatches(host.installationId, approval);
}

function save(state: BrokerState, draft: ReturnType<BrokerState['snapshot']>, next: TeamHold) {
  const holds = state.teamHolds.map(item => item.hostId === next.hostId ? next : item);
  draft.teamHolds = holds;
  return { value: undefined, publish() { state.teamHolds = holds; } };
}

/** Record before dispatch, including when the Controller restarts before the POST reply arrives. */
export async function bindUpdate(state: BrokerState, host: Host, target: ControllerRelease, id: string, now: () => number) {
  const current = state.teamHolds.find(item => item.hostId === host.id);
  const pinned = current?.phase === 'open' && !!current.revision;
  if (current?.isolatedUpdate && [current.isolatedUpdate.original.operation.id, current.isolatedUpdate.replacement.operation.id].includes(id))
    throw new BrokerError(409, 'maintenance_conflict', 'Recovery operations cannot be reused.');
  if (!current?.approval && !pinned) return current;
  const generation = host.generation;
  return state.commit<TeamHold>(draft => {
    const approval = current.approval ?? {
      installation: createHash('sha256').update(JSON.stringify([host.installationId])).digest('hex'),
      version: target.version, revision: target.revision,
    };
    const source = current.completedUpdate;
    const wrongSource = pinned && (current.revision !== host.controller?.revision || current.revision === target.revision
      || current.generation < 2 || (source && (source.installation !== approval.installation || host.controller?.version !== source.version)));
    if (!validApproval(approval) || !state.teamHolds.includes(current) || wrongSource
      || !selected(state, host, approval) || !host.ready || generation !== host.generation
      || !host.controller || target.version !== approval.version || target.revision !== approval.revision
      || compareControllerVersions(host.controller.version, target.version) >= 0 || approval.operation) {
      throw new BrokerError(409, 'maintenance_conflict', 'Review the pending Team update before another operation.');
    }
    const bound = { ...approval, operation: { id, requestedAt: now() } };
    if (!validApproval(bound)) throw new BrokerError(409, 'maintenance_conflict', 'Invalid update operation.');
    if (current.pendingUpdate?.operation.id === id) {
      if (current.pendingUpdate.revision !== target.revision || current.pendingUpdate.version !== target.version
        || current.pendingUpdate.installation !== approval.installation) throw new BrokerError(409, 'maintenance_conflict', 'Update target changed.');
      return { value: current, unchanged: true, publish() {} };
    }
    if (current.pendingUpdate) throw new BrokerError(409, 'maintenance_conflict', 'Review the pending Team update first.');
    const next = { ...current, generation: current.generation + 1,
      ...(pinned ? { pendingUpdate: bound } : { approval: bound }) };
    return { ...save(state, draft, next), value: next };
  });
}

// Only the direct response to a fresh binding can settle a refusal. In particular,
// a second POST for an unresolved ID cannot prove what the first attempt did.
export async function dispatchUpdate(state: BrokerState, host: Host, target: ControllerRelease, id: string,
  now: () => number, send: () => Promise<RpcResponse>) {
  const prior = state.teamHolds.find(item => item.hostId === host.id);
  if (prior?.pendingUpdate || prior?.refusedUpdate?.operation.id === id) {
    throw new BrokerError(409, 'maintenance_conflict', 'Review the previous Team update before another operation.');
  }
  const generation = host.generation, source = host.controller;
  const hold = await bindUpdate(state, host, target, id, now);
  const bound = hold?.pendingUpdate ?? hold?.approval;
  const current = () => host.ready && state.hosts.get(host.id) === host && host.generation === generation
    && state.teamHolds.find(item => item.hostId === host.id) === hold
    && host.controller === source && (!bound || selected(state, host, bound));
  if (!current()) throw new BrokerError(409, 'maintenance_conflict', 'Host changed before update.');
  const result = await send();
  if (!hold || !bound?.operation || bound.operation.id !== id || result.status !== 409) return result;
  let receipt: unknown;
  try { receipt = JSON.parse(result.body); } catch { return result; }
  if (!isControllerUpdateRefusal(receipt) || receipt.operationId !== id || receipt.version !== bound.version) return result;
  const refusedUpdate = { ...bound, operation: bound.operation, code: receipt.code };
  await state.commit(draft => {
    if (!current()) return { value: undefined, unchanged: true, publish() {} };
    const { approval, pendingUpdate, ...rest } = hold;
    return save(state, draft, { ...rest, generation: hold.generation + 1, refusedUpdate });
  });
  return result;
}

export function createUpdateObserver(state: BrokerState, status: (host: Host) => Promise<{ status: number; body: string }>) {
  const checking = new WeakMap<Host, number>();
  return async (host: Host) => {
    const generation = host.generation;
    const hold = state.teamHolds.find(item => item.hostId === host.id);
    const approval = hold?.pendingUpdate ?? hold?.approval, operation = approval?.operation;
    if (!hold || !approval || !operation || checking.get(host) === generation) return;
    const current = () => state.teamHolds.includes(hold) && host.ready && host.generation === generation
      && selected(state, host, approval) && host.controller?.remoteUpdate
      && host.controller.version === approval.version && host.controller.revision === approval.revision;
    if (!current()) return;
    checking.set(host, generation);
    try {
      const result = await status(host);
      if (result.status !== 200) return;
      const receipt = JSON.parse(result.body);
      if (receipt?.phase !== 'succeeded' || receipt.version !== approval.version || receipt.operationId !== operation.id
        || !Number.isSafeInteger(receipt.updatedAt) || receipt.updatedAt <= operation.requestedAt) return;
      await state.commit(draft => {
        if (!current()) return { value: undefined, unchanged: true, publish() {} };
        return save(state, draft, { hostId: host.id, generation: hold.generation + 1, phase: 'open',
          ...(hold.isolatedUpdate ? { isolatedUpdate: hold.isolatedUpdate } : {}),
          revision: approval.revision, completedUpdate: { ...approval, operation } });
      });
    } finally {
      if (checking.get(host) === generation) checking.delete(host);
    }
  };
}

/** Recover only a first open pin produced before ordinary upgrades recorded the owner's operation. */
export async function reconcileTeamUpdate(state: BrokerState, host: Host, input: Record<string, unknown>,
  latest: () => Promise<ControllerRelease | undefined | null>, status: () => Promise<{ status: number; body: string }>,
  checkOwner: () => void) {
  const hold = state.teamHolds.find(item => item.hostId === host.id);
  const generation = host.generation;
  const target = { installation: input.installation, version: input.version, revision: input.targetRevision };
  const conflict = () => new BrokerError(409, 'maintenance_conflict', 'Verify the installation, release and successful update receipt.');
  if (!hold || hold.phase !== 'open' || hold.generation !== 2 || hold.generation !== input.generation
    || !hold.revision || hold.revision !== input.sourceRevision || hold.revision === target.revision
    || input.acceptInterruption !== true || !validApproval(target) || typeof input.operationId !== 'string'
    || !/^[A-Za-z0-9_-]{8,128}$/.test(input.operationId) || typeof input.updatedAt !== 'number'
    || !Number.isSafeInteger(input.updatedAt) || input.updatedAt <= 0) throw conflict();
  const current = () => state.teamHolds.includes(hold) && host.generation === generation && host.ready
    && selected(state, host, target) && host.controller?.remoteUpdate
    && host.controller.version === target.version && host.controller.revision === target.revision;
  if (!current()) throw conflict();
  const release = await latest();
  if (!current() || release?.version !== target.version || release.revision !== target.revision) throw conflict();
  const result = await status();
  const receipt = result.status === 200 && JSON.parse(result.body);
  if (receipt?.phase !== 'succeeded' || receipt.version !== target.version
    || receipt.operationId !== input.operationId || receipt.updatedAt !== input.updatedAt) throw conflict();
  const next = { ...hold, generation: hold.generation + 1, revision: target.revision };
  await state.commit(draft => {
    checkOwner();
    if (!current()) throw conflict();
    return save(state, draft, next);
  });
  return { generation: next.generation, revision: next.revision };
}
