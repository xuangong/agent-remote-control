/** Owner-controlled admission of Team work. Only the owner can attest to local drain. */
import { createHash } from 'node:crypto';
import { compareControllerVersions, MISSING_MAIN_REPORT, routineRunChain } from '@orchardworks/agent-remote-protocol';
import { goalChainId } from './chains.js';
import type { BrokerState } from './broker-state.js';
import { BrokerError } from './broker-types.js';
import { installationMatches, selected, validApproval, type UpdateApproval } from './team-update.js';
import { unresolvedTeamDelivery } from './team-delivery.js';

export interface TeamHold {
  hostId: string;
  generation: number;
  phase: 'open' | 'drain' | 'fenced';
  seats?: string[];
  revision?: string;
  source?: string;
  approval?: UpdateApproval;
  refusedUpdate?: Required<UpdateApproval> & { code: 'owner_key_required' };
  isolatedUpdate?: {
    outcome: 'unknown'; generation: number; source: Required<UpdateApproval>; original: Required<UpdateApproval>;
    replacement: Required<UpdateApproval>; sha256: string; evidence: string;
  };
  pendingUpdate?: Required<UpdateApproval>;
  completedUpdate?: Required<UpdateApproval>;
}
const hash = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const revision = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
function validIsolation(hold: TeamHold) {
  const record = hold.isolatedUpdate;
  if (record === undefined) return true;
  if (!record || record.outcome !== 'unknown' || !Number.isSafeInteger(record.generation)
    || record.generation < 5 || record.generation >= hold.generation
    || !hash(record.evidence) || !hash(record.sha256)) return false;
  const { source, original, replacement } = record;
  if (!validApproval(source) || !source.operation || source.version !== '0.3.66'
    || !validApproval(original) || !original.operation || original.version !== '0.3.67'
    || !validApproval(replacement) || !replacement.operation || original.installation !== replacement.installation
    || source.installation !== original.installation || source.operation.requestedAt >= original.operation.requestedAt
    || compareControllerVersions(replacement.version, '0.3.69') < 0 || replacement.operation.requestedAt <= original.operation.requestedAt
    || new Set([source.revision, original.revision, replacement.revision]).size !== 3
    || new Set([source.operation.id, original.operation.id, replacement.operation.id]).size !== 3
    || [hold.pendingUpdate, hold.completedUpdate].some(row => row?.operation?.id === original.operation.id)) return false;
  const same = (row: TeamHold['pendingUpdate'], expected: Required<UpdateApproval>) =>
    row?.installation === expected.installation && row.version === expected.version && row.revision === expected.revision
    && row.operation?.id === expected.operation.id && row.operation.requestedAt === expected.operation.requestedAt;
  if (hold.generation === record.generation + 1)
    return hold.revision === source.revision && same(hold.completedUpdate, source) && same(hold.pendingUpdate, replacement);
  if (hold.generation === record.generation + 2) return hold.phase === 'open' && !hold.pendingUpdate && same(hold.completedUpdate, replacement);
  return hold.pendingUpdate?.operation?.id !== replacement.operation.id;
}
export function validTeamHolds(value: unknown): value is TeamHold[] {
  return Array.isArray(value) && value.length <= 128 && value.every(item => item && typeof item.hostId === 'string'
    && /^[a-zA-Z0-9_-]{1,128}$/.test(item.hostId) && Number.isSafeInteger(item.generation) && item.generation > 0
    && ['open', 'drain', 'fenced'].includes(item.phase) && (item.revision === undefined || revision(item.revision))
    && (item.source === undefined || item.phase === 'fenced' && revision(item.source))
    && (item.approval === undefined || (validApproval(item.approval) && item.phase === 'drain' && !item.seats && !item.revision
      && item.generation === (item.approval.operation ? 3 : 2)))
    && (item.refusedUpdate === undefined || (validApproval(item.refusedUpdate) && item.refusedUpdate.operation
      && item.refusedUpdate.code === 'owner_key_required' && !item.approval && item.generation >= 4
      && (item.phase === 'open' && item.revision && item.revision !== item.refusedUpdate.revision
        || item.phase === 'drain' && !item.revision && !item.seats && item.generation === 4)))
    && validIsolation(item)
    && (item.pendingUpdate === undefined || (validApproval(item.pendingUpdate) && item.pendingUpdate.operation
      && item.phase === 'open' && item.generation >= 3 && item.revision && item.revision !== item.pendingUpdate.revision))
    && (item.completedUpdate === undefined || (validApproval(item.completedUpdate) && item.completedUpdate.operation
      && item.generation >= 4 && (item.generation > 4 || item.phase === 'open') && item.revision === item.completedUpdate.revision))
    && (item.seats === undefined || item.phase === 'drain' && Array.isArray(item.seats) && item.seats.length > 0 && item.seats.length <= 128 && item.seats.every(hash)))
    && new Set(value.map(item => item.hostId)).size === value.length;
}
type Seat = { hostId: string; providerId: string; nativeSessionId?: string };
export const seatKey = (seat: Seat) => createHash('sha256').update(JSON.stringify([seat.hostId, seat.providerId, seat.nativeSessionId])).digest('hex');
type Registry = Pick<BrokerState, 'teamHolds' | 'teams' | 'teamRegistration'> & {
  hosts: ReadonlyMap<string, { installationId?: string; controller?: { revision?: string; version?: string } }>;
};
export function fenced(state: Registry, hostId: string): boolean {
  const hold = state.teamHolds.find(item => item.hostId === hostId);
  const host = state.hosts.get(hostId);
  const match = host?.installationId && state.teamRegistration?.(hostId, host.installationId);
  // A changed or returning registration must not inherit an unrelated release.
  if (hold?.completedUpdate && (!installationMatches(host?.installationId, hold.completedUpdate)
    || host?.controller?.version !== hold.completedUpdate.version)) return true;
  if (match === 'conflict' || match === 'selected' && (!hold || hold.seats || hold.phase === 'open' && !hold.revision)) return true;
  return hold?.phase === 'fenced' || !!hold?.revision && hold.revision !== host?.controller?.revision;
}
export function held(state: Registry, seat: Seat): boolean {
  const hold = state.teamHolds.find(item => item.hostId === seat.hostId);
  return fenced(state, seat.hostId) || hold?.phase === 'drain' && (!hold.seats || hold.seats.includes(seatKey(seat)));
}
export function teamInputHeld(state: Registry, seat: Seat): boolean {
  return held(state, seat) && state.teams.some(team => team.members.some(member => member.hostId === seat.hostId
    && member.providerId === seat.providerId && member.nativeSessionId === seat.nativeSessionId));
}
export function blocksInput(state: Registry, seat: Seat, frame: string): boolean {
  if ((!state.teamHolds.length && !state.teamRegistration) || !teamInputHeld(state, seat)) return false;
  try { return ['send_message', 'steer', 'execute_command'].includes(JSON.parse(frame).type); }
  catch { return false; }
}

export function inventory(state: BrokerState, hostId: string) {
  const hold = state.teamHolds.find(item => item.hostId === hostId);
  const bindings = state.teams.flatMap(team => (team.routineInputs ?? []).map(binding => ({ team, binding })));
  const seats = state.teams.flatMap(team => team.members.filter(member => member.hostId === hostId).map(member => {
    const key = seatKey(member);
    const deliveries = [...team.messages, ...team.deliveryReceipts ?? []].filter(message => message.to === member.id);
    const task = member.role === 'leader' ? team.task : undefined;
    const receipt = state.chainReceipts?.[key];
    return { key, teamId: team.id, memberId: member.id, role: member.role, creation: member.creation, activity: member.activity,
      held: held(state, member), chain: routineRunChain(team) ?? (task?.goal ? goalChainId(team.id, task.goal.startedAt) : member.chain?.id), waiting: !!(task?.waiting || team.inbox?.waiting),
      background: task?.background?.tasks ?? 0, runningRoutines: team.inbox?.routines?.flatMap(routine =>
        routine.runs.filter(run => run.state === 'running').map(run => run.chain)) ?? [],
      routineReceipts: team.routineInputs?.map(({ chain, messageId, started, settledTurn }) => ({
        chain, messageId, stage: settledTurn ? 'cleanup' : started ? 'terminal' : 'start',
      })) ?? [],
      routineReviews: team.inbox?.routines?.flatMap(routine => routine.runs.flatMap(run => {
        if (run.state !== 'running' || run.reason !== MISSING_MAIN_REPORT || !run.chain) return [];
        const matches = bindings.filter(row => row.team.inbox?.botId === team.inbox?.botId && row.binding.chain === run.chain);
        const source = matches.length === 1 ? matches[0] : undefined;
        return [{ routineId: routine.id, run: run.n, dueAt: run.dueAt, startedAt: run.startedAt, chain: run.chain,
          sourceTeamId: source?.team.id, sourceMemberId: source?.team.members[0]?.id, messageId: source?.binding.messageId,
          missing: !matches.length ? 'binding' : !source || source.binding.settledTurn ? 'conflicting evidence' :
            source.binding.started ? 'terminal' : 'start' }];
      })) ?? [],
      queued: deliveries.filter(item => item.status === 'queued').map(item => item.id),
      unresolved: deliveries.filter(unresolvedTeamDelivery).map(item => item.id),
      ...(task ? { task: task.state, goal: task.goal?.status, reports: team.turnReports ?? [] } : {}),
      ...(receipt ? { receipt } : {}) };
  }));
  const ids = new Set(seats.flatMap(seat => [seat.chain, seat.receipt?.chain, ...seat.runningRoutines]));
  const chains = state.chains?.filter(chain => ids.has(chain.id)).map(({ id, bot, turns, usage }) => ({ id, bot, turns, usage }));
  const bots = new Set(chains?.map(chain => chain.bot));
  for (const team of state.teams) if (team.inbox && team.members.some(member => member.hostId === hostId) &&
      (team.routineInputs?.length || team.inbox.routines?.some(routine => routine.runs.some(run => run.reason === MISSING_MAIN_REPORT)))) bots.add(team.inbox.botId);
  const ledger = Object.entries(state.unattended?.ledger ?? {}).flatMap(([day, rows]) =>
    Object.entries(rows).filter(([bot]) => bots.has(bot)).map(([bot, usage]) => ({ day, bot, usage })));
  return { hostId, chains, ledger, generation: hold?.generation ?? 0, phase: hold?.phase ?? 'open', revision: hold?.revision,
    ...(hold?.approval ? { approval: hold.approval } : {}),
    ...(hold?.refusedUpdate ? { refusedUpdate: hold.refusedUpdate } : {}),
    ...(hold?.isolatedUpdate ? { isolatedUpdate: hold.isolatedUpdate } : {}),
    ...(hold?.pendingUpdate ? { pendingUpdate: hold.pendingUpdate } : {}),
    ...(hold?.completedUpdate ? { completedUpdate: hold.completedUpdate } : {}),
    fenced: fenced(state, hostId), seats };
}

/** The durable generation prevents a delayed release from undoing a subsequent hold. */
export async function changeHold(state: BrokerState, hostId: string, input: unknown) {
  if (!input || typeof input !== 'object') throw new BrokerError(400, 'invalid_request', 'Supply a maintenance action.');
  const { action, generation, seats, localDrainConfirmed, targetRevision, acceptInterruption } = input as Record<string, unknown>;
  await state.commit(draft => {
    const host = state.hosts.get(hostId), current = inventory(state, hostId);
    const conflict = () => new BrokerError(409, 'maintenance_conflict', 'Refresh the writer inventory and verify its drain and revision.');
    if (!host || generation !== current.generation) throw conflict();
    if (current.approval && action !== 'revoke_update' && action !== 'fence') throw conflict();
    const next: TeamHold = { hostId, generation: current.generation + 1, phase: 'drain', revision: current.revision };
    if (current.isolatedUpdate) {
      if (current.generation === current.isolatedUpdate.generation + 1) throw conflict();
      next.isolatedUpdate = current.isolatedUpdate;
    }
    if (current.pendingUpdate?.version === '0.3.67' && current.completedUpdate?.version === '0.3.66') throw conflict();
    if (action === 'revoke_update' && current.pendingUpdate) {
      const { operationId } = input as Record<string, unknown>;
      if (current.fenced || !host.ready || operationId !== current.pendingUpdate.operation.id
        || !selected(state, host, current.pendingUpdate)) throw conflict();
      next.phase = 'open';
    } else if (action === 'authorize_update') {
      const { installation, version } = input as Record<string, unknown>;
      const approval = { installation, version, revision: targetRevision };
      if (generation !== 1 || current.phase !== 'drain' || current.fenced || current.revision || acceptInterruption !== true
        || state.teamHolds.find(item => item.hostId === hostId)?.seats || !validApproval(approval)
        || !selected(state, host, approval)) throw conflict();
      next.approval = approval;
    } else if (action === 'revoke_update' && current.approval) {
      // Keep the whole Host drained. A late receipt cannot reopen a subsequent maintenance window.
    } else if (action === 'drain' && current.phase === 'open' && !current.fenced) {
      if (seats !== undefined) {
        if (!Array.isArray(seats) || !seats.length || seats.length > 128 || !seats.every(key => hash(key) && current.seats.some(seat => seat.key === key))) throw conflict();
        next.seats = [...seats];
      }
    } else if (action === 'fence' && current.phase === 'drain' && localDrainConfirmed === true) {
      if (state.teamHolds.find(item => item.hostId === hostId)?.seats || current.seats.some(seat =>
        seat.unresolved.length || seat.routineReceipts.length || seat.waiting || seat.background || seat.runningRoutines.length || seat.activity !== 'idle' || ['reserved', 'unknown'].includes(seat.creation) || seat.goal === 'active' || seat.task === 'working')) throw conflict();
      next.phase = 'fenced';
      if (revision(host.controller?.revision)) next.source = host.controller.revision;
    } else if (action === 'release' && current.phase === 'fenced' && host.ready && revision(targetRevision)
        && state.teamHolds.find(item => item.hostId === hostId)?.source !== targetRevision
        && host.controller?.revision === targetRevision && localDrainConfirmed === true) {
      next.phase = 'open';
      next.revision = targetRevision;
    } else if (action === 'resume_updated' && current.phase === 'drain' && !current.fenced && !current.revision
        && !state.teamHolds.find(item => item.hostId === hostId)?.seats && host.ready && acceptInterruption === true
        && revision(targetRevision) && host.controller?.revision === targetRevision) {
      // A forced first upgrade registers under drain. Pin the admitted build without certifying local settlement.
      next.phase = 'open';
      next.revision = targetRevision;
    } else if (action === 'cancel' && current.phase === 'drain') next.phase = 'open';
    else throw conflict();
    // Withdrawing later maintenance must not weaken a completed admission. A fenced release installs its own pin.
    if (current.completedUpdate && action !== 'release') next.completedUpdate = current.completedUpdate;
    const holds = [...state.teamHolds.filter(item => item.hostId !== hostId), next];
    if (!validTeamHolds(holds)) throw conflict();
    draft.teamHolds = holds;
    return { value: undefined, publish() { state.teamHolds = holds; } };
  });
  return inventory(state, hostId);
}
