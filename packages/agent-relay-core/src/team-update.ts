/** Bind a first-drain authorization to one owner update. Registration and heartbeat only read its receipt. */
import { createHash } from 'node:crypto';
import { compareControllerVersions, isControllerVersion, type ControllerRelease } from '@orchardworks/agent-remote-protocol';
import type { BrokerState } from './broker-state.js';
import { BrokerError, type Host } from './broker-types.js';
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
  if (!current?.approval) return;
  const generation = host.generation;
  await state.commit(draft => {
    const approval = current.approval!;
    if (!state.teamHolds.includes(current) || !selected(state, host, approval) || !host.ready || generation !== host.generation
      || !host.controller || target.version !== approval.version || target.revision !== approval.revision
      || compareControllerVersions(host.controller.version, target.version) >= 0 || approval.operation) {
      throw new BrokerError(409, 'maintenance_conflict', 'Review the pending Team update before another operation.');
    }
    return save(state, draft, { ...current, generation: current.generation + 1, approval: { ...approval, operation: { id, requestedAt: now() } } });
  });
}

export function createUpdateObserver(state: BrokerState, status: (host: Host) => Promise<{ status: number; body: string }>) {
  const checking = new WeakMap<Host, number>();
  return async (host: Host) => {
    const generation = host.generation;
    const hold = state.teamHolds.find(item => item.hostId === host.id);
    const approval = hold?.approval, operation = approval?.operation;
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
          revision: approval.revision, completedUpdate: { ...approval, operation } });
      });
    } finally {
      if (checking.get(host) === generation) checking.delete(host);
    }
  };
}
