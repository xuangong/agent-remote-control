import { ChainReports } from './chain-reports.js';
import { advances, fields, recoverUsage, reportIdentity, validCounter } from './turn-counters.js';
import type { AgentTurnCounter, AgentSession } from '@orchardworks/agent-provider-sdk';
import type { NativeTurn } from './session-core/chain-turns.js';
import { createHash, randomUUID } from 'node:crypto';
import { access, mkdir, readFile, open, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { AgentOperationRejectedError, bindAgentSessionTools, type AgentGoalRequest, type AgentInputAcceptance, type AgentSessionGoal, type AgentSessionExtensions, type AgentSessionTool, type AgentSessionToolNamespace } from '@orchardworks/agent-provider-sdk';
import type { TurnReport } from './session-core/chain-turns.js';
import type { SessionExecutionRouting } from './session-succession-service.js';
import type { RoleSuccessionDecision, SessionRole } from './session-role-succession.js';
import type { SessionCreation } from './role-session-creation.js';
import { TASK_WORKER_NAMESPACE, subSessionInstructions } from './sub-session-roles.js';
import { ReviewReader } from './review-reading.js';
import { botInstructions, executionInstructions } from './bot-instructions.js';
import { collectPatch, prepareWorktree, removeWorktree, repositoryRoot, worktreePath } from './worktrees.js';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { RESTORE_DELIVERY_HOLD, readTeamPollDelta, nativeNoticeKey, runningNativeChildren, COMMUNICATION_REPORT, isNativeSessionRef, joinTaskInputs, nativeSessionRefKey, parseTaskInputs, TASK_SUMMARY_LIMIT, TASK_TOLD_LIMIT, type AgentSnapshotPayload, type NativeSessionRef, type TaskGoal, isTeamSeat, isTeamHostCall, readTeam, sessionOperationAvailability, type Team, type TeamHostCall, type TeamMember, type TeamMessage, type TeamSeat } from '@orchardworks/agent-remote-protocol';
import { READ_HELP, READ_PAGE_LIMIT, READ_PROPERTIES, ReadCursors, readCursorKey, readQuery, readSession, type FetchReadPage } from './session-reading.js';
import { OperationCacheError, TeamRequestRefused, type AgentManagerEvent, type RemoteHostSessionLease, type SessionWireOperationExecutor } from '@orchardworks/agent-session-runtime';

/** The attachment must stay the same while the provider checks for work beyond the visible turn. */
export async function routineSessionIdle(ref: NativeSessionRef, attached: () => {
  agent: { snapshot(): { payload: AgentSnapshotPayload } }; session?: AgentSession;
} | undefined): Promise<boolean | undefined> {
  const held = attached(), session = held?.session;
  if (!held) return undefined;
  if (!session?.nativeEvidence) return false;
  const info = await session.runtimeInfo();
  if (info.providerId !== ref.providerId || info.sessionId !== ref.nativeSessionId || info.status !== 'idle') return false;
  const ready = await session.nativeEvidence.inspectReadiness();
  const current = attached(), state = held.agent.snapshot().payload;
  return current?.agent === held.agent && current.session === session && state.status === 'idle' &&
    state.activeTurn === null && !state.pendingInteractions.length && ready.idle && ready.activeChildren === 0 &&
    ready.pendingInteractions === 0 && ready.pendingInputs === 0;
}

export interface TeamRuntimeAccess {
  turnCounters?(provider: string, session: string, endingAt?: string): Promise<AgentTurnCounter[] | undefined>;
  /** Every bot's tools, bound to the session that calls them: what a temporary bot (a task's worker) uses to report and message. */
  providerInstructions?(): string;
  botTools?(actual: () => NativeSessionRef | undefined, kind?: 'sub' | 'routine'): AgentSessionToolNamespace;
  controllerId: string;
  /** Role routing: a seat follows every committed succession of its session, including one to another provider. */
  sessionRouting: SessionExecutionRouting;
  /** The Relay routes Team recipients across a generic succession of their session. */
  genericSuccession?(): boolean;
  /** The Relay sends this Controller bots: tasks, inboxes, links and rooms. */
  tasks?(): boolean;
  /** The Relay answers this connection's Team polls with what changed since the last one (`teamDeltas`). */
  teamDeltas?(): boolean;
  /** The provider takes tool namespaces, whose tools the Host governs and the CLI runs without asking. */
  toolNamespaces?(providerId: string): boolean;
  /** Providers that run Team tools and enforce read-only sessions natively. */
  readOnlyProviders?(): string[];
  available(): boolean;
  supportedProviders(): string[];
  create(provider: string, creation: SessionCreation, extensions: AgentSessionExtensions): Promise<string>;
  acquire(provider: string, sessionId: string): Promise<RemoteHostSessionLease>;
  /** A turn the person started outside Team delivery, observable without waking the session. */
  liveSnapshot?(provider: string, sessionId: string): AgentSnapshotPayload | undefined;
  /** Read the attached session only. Missing native state never establishes idleness. */
  routineIdle?(ref: NativeSessionRef): Promise<boolean | undefined>;
  /** Whether this Host holds the session's runtime open now; a session it does not hold runs no turn here. */
  resident?(provider: string, sessionId: string, agent?: RemoteHostSessionLease['agent']): boolean;
  /** The session's working directory as its provider recorded it, read without opening its runtime; undefined when the provider keeps none. */
  workspace?(provider: string, sessionId: string): Promise<string | undefined>;
  /** Ends the session's runtime now, whoever holds it; its history stays readable. For a seat that is never used again. */
  releaseNow?(provider: string, sessionId: string): Promise<void>;
  execute: SessionWireOperationExecutor;
}
type RoutineEnd = Omit<Extract<TeamHostCall, { action: 'routine_turn' }>, 'idle'>;
type SubTurn = Extract<TeamHostCall, { action: 'sub_turn_end' }>;
interface LocalSeat { seat: TeamSeat; creation: 'dispatching' | 'ready' | 'unknown';
  /** When this Host created the seat's session; a one-shot run is stopped `ONE_SHOT_DEADLINE_MS` after it. */
  createdAt?: number;
  /** The one-shot run passed its deadline and was stopped. */
  overran?: true;
  /** A worktree bot's own worktree, removed once its creation failed or its task ended. */
  worktree?: { root: string; path: string; removed?: true };
  /** The last stop the person asked of this seat's session that its turn was stopped for (bots design 7). */
  interrupted?: number;
  /** The last stop of everything (coordination gaps design 1) this Host carried out for the seat's session, by its `at`. */
  stoppedAll?: number;
  /** What the CLI's own goal was last made to be (the Relay's revision of the ask and what it said), so each change is applied once. */
  goalApplied?: { revision: number; objective?: string; tokenBudget?: number; want?: 'active' | 'paused' };
  /** FIFO of results awaiting Relay acknowledgement, stored with the seat before sending. */
  reports?: SubTurn[];
  /** A fresh worker starts from zero. Older seats must prove a baseline before another budget decision. */
  usageSession?: string;
  heldReports?: SubTurn[];
  /** Result delivered separately. Its charge needs independent proof even after a late native event. */
  pendingUsageId?: string;
  /** Native identities survive acknowledgement. The session counter advances with the durable queue, never on a retry. */
  reportedTurns?: string[];
  counter?: { session: string; tokens: number; parts: NonNullable<NativeTurn['cumulative']>['parts'] };
  /**
   * Messages whose claim was sent but whose receipt was never made: the claim's answer was lost (a timeout, a dropped uplink, a restart).
   * Nothing was sent to the session for them, since a receipt is made durable before the one native call, so the claim is sent again.
   */
  claims?: Record<string, number>;
  receipts: Record<string, { routine?: { inputId: string; chain: string; terminal?: RoutineEnd; native?: NativeTurn; idleTurn?: string; acknowledged?: true }; text: string; status: 'dispatching' | 'accepted' | 'rejected' | 'unknown'; error?: string; acceptance?: AgentInputAcceptance['disposition']; resolvedTarget?: NativeSessionRef }> }
/** A goal the Relay keeps as the session's own goal: where it stands, with no action the person could take on it. */
const loopGoalOf = (goal: TaskGoal): AgentSessionGoal => ({ objective: goal.objective, status: goal.status, iterations: goal.iterations, tokensUsed: goal.tokensUsed,
  ...(goal.tokenBudget !== undefined ? { tokenBudget: goal.tokenBudget } : {}), ...(goal.lastReason ? { lastReason: goal.lastReason } : {}), startedAt: goal.startedAt, updatedAt: goal.updatedAt });
/** Where a bot's session runs. */
function locationInstructions(seat: TeamSeat): string {
  return `You are on Host ${seat.member.hostId}${seat.member.cwd ? `, working in ${seat.member.cwd}` : ''}.`;
}
/** A seat of a bot: a task's worker or owner, a link, a room, an inbox or an answer session. An ordinary Team's seat is none of these. */
const bound = (seat: TeamSeat) => !!(seat.task || seat.link || seat.room || seat.inbox || seat.ask || seat.member.role === 'requester');
/** One message to deliver, with the seat it reaches and its Team. */
interface Delivery { record: LocalSeat; team: Team; message: TeamMessage }
/**
 * The order in which a session reads what waits on it (coordination gaps design 4): what the person wrote or needs first; then what the rest is read
 * with (its standing instructions and their updates, the work log of its answer sessions), so it stays one frame ahead; then urgent messages; then task
 * updates (sub-session results); then normal messages, rooms and the rest of other assistants' messages. Within a rank, oldest first.
 */
export const inputRank = (message: Pick<TeamMessage, 'text' | 'priority'>) => /^\[Sub-session \S+ · needs the person · /.test(message.text) || message.text.startsWith('[The person wrote to ') ? 0
  : message.text.startsWith('[Your standing instructions') || message.text.startsWith('[Work log since your last turn') ? 1
  : message.priority === 'urgent' ? 2 : message.text.startsWith('[Message from ') || message.text.startsWith('[Room ') ? 4 : 3;
const byRank = (a: TeamMessage, b: TeamMessage) => inputRank(a) - inputRank(b) || a.createdAt - b.createdAt;
/** A task Team missing from the poll this long was removed by the Relay. */
const TASK_MISSING_FORGET_MS = 10 * 60_000;
/**
 * How long a one-shot run may take before it is stopped and its runtime ended: a work triage reads a board and calls one tool, a self-review reads one
 * conversation. Either ends its runtime as soon as its task ends, so this bounds only a run whose turn never ends.
 */
export const ONE_SHOT_DEADLINE_MS = { triage: 5 * 60_000, review: 30 * 60_000 } as const;
const errorText = (error: unknown) => (error instanceof Error ? error.message : 'Team operation failed.').slice(0, 2048);
function operationId(value: string) {
  const hex = createHash('sha256').update(value).digest('hex'); return `${hex.slice(0,8)}-${hex.slice(8,12)}-8${hex.slice(13,16)}-a${hex.slice(17,20)}-${hex.slice(20,32)}`;
}
/** A pending native interaction in a session, in a few words, or undefined. */
function pendingInteraction(state: AgentSnapshotPayload): string | undefined {
  const request = state.pendingInteractions[0] as { summary?: string; title?: string; message?: string; detail?: { command?: string; filePath?: string } } | undefined;
  if (!request) return undefined;
  const what = request.detail?.command ?? request.detail?.filePath;
  const words = [request.summary || request.title || request.message || 'It waits for the person to answer a request.', what].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  return words.length > TASK_TOLD_LIMIT ? `${words.slice(0, TASK_TOLD_LIMIT - 1)}…` : words;
}
function nativeActivity(state: AgentSnapshotPayload | undefined, deliveries: readonly TeamMessage[]) {
  if (!state || (state.runtimeInfo.connection && state.runtimeInfo.connection.state !== 'connected')) return {};
  const nativeRuns = runningNativeChildren(state.runtimeInfo.childSessions).flatMap(child => {
    const run = child.activeRun;
    if (!run || !Number.isFinite(Date.parse(run.startedAt))) return [];
    const key = createHash('sha256').update(JSON.stringify([child.nativeSessionId, run.id])).digest('hex').slice(0, 32);
    return [{ key, elapsedMs: Math.min(7 * 24 * 60 * 60_000, Math.max(0, Date.now() - Date.parse(run.startedAt))) }];
  }).slice(0, 50);
  return nativeRuns.length || deliveries.some(item => nativeNoticeKey(item.text)) ? { nativeRuns } : {};
}

function occupancyNotice({ record, message }: Delivery): boolean {
  return !!record.seat.inbox && message.steer === true && message.from === message.to &&
    parseTaskInputs(message.text)?.every(input => input.kind === 'busy') === true;
}

function idle(lease: RemoteHostSessionLease): boolean {
  const state = lease.agent.snapshot().payload;
  return state.status === 'idle' && state.activeTurn === null && !state.pendingInteractions.length && sessionOperationAvailability(state, 'send_message').allowed;
}
/** How long the session's running turn has run, by its runtime's own start of the turn; undefined when no turn runs. */
function turnLength(state: AgentSnapshotPayload): number | undefined {
  const started = Date.parse(state.activeTurn?.startedAt ?? '');
  return Number.isFinite(started) ? Math.min(Math.max(0, Date.now() - started), 7 * 24 * 60 * 60_000) : undefined;
}
export type TeamDelivery = 'immediate' | 'next_turn';
function deliveryAllowed(lease: RemoteHostSessionLease, delivery: TeamDelivery): boolean {
  const state = lease.agent.snapshot().payload;
  const readyIdle = state.status === 'idle' && state.activeTurn === null && !state.pendingInteractions.length;
  const active = state.activeTurn !== null && (state.status === 'running' || state.status === 'waiting');
  if (!readyIdle && !active) return false;
  if (!sessionOperationAvailability(state, delivery === 'next_turn' ? 'queue_message' : 'send_message').allowed) return false;
  return delivery === 'next_turn' || readyIdle || sessionOperationAvailability(state, 'steer').allowed;
}
/**
 * steer: input may join a running turn. Input of tasks, inboxes, links and rooms does only when the Relay marks it steer; the rest waits for the session's next turn.
 * queue: input may wait in the CLI's own next-turn queue. A task's input never does: that queue is ordered with the person's
 * queued messages and the Host cannot withdraw from it, so task input waits here until the session is idle.
 */
export function availableDelivery(lease: RemoteHostSessionLease, steer = true, queue = true): TeamDelivery | undefined {
  if (deliveryAllowed(lease, 'immediate') && (steer || lease.agent.snapshot().payload.activeTurn === null)) return 'immediate';
  if (queue && deliveryAllowed(lease, 'next_turn')) return 'next_turn';
}

/** Local native bindings and delivery evidence outlive browser and transport connections. */
export class TeamRuntime implements SessionRole {
  readonly ready: Promise<void>;
  private records: LocalSeat[] = [];
  private persistence: Promise<unknown> = Promise.resolve();
  private creations = new Map<string, Promise<TeamMember>>();
  private leases = new Map<string, { target: NativeSessionRef; lease: RemoteHostSessionLease; unsubscribe?: () => void; stepAt?: number }>();
  private ticking = false;
  /** A tick was asked for while one ran: another runs right after it, so what it was asked for is not left to the next poll. */
  private tickAgain = false;
  private closed = false;
  /** Recipients with a claim request in flight, before its receipt is durable. */
  private readonly claiming = new Map<string, number>();
  /** When each task Team was first missing from the poll. */
  private readonly missingTasks = new Map<string, number>();
  /** Counts seat bindings, so a group restored while its archive was being confirmed keeps its new seats. */
  private bindings = 0;
  private readonly boundAt = new Map<string, number>();
  /** When this Controller run started: what an earlier run ran ended by then. */
  private readonly startedAt = Date.now();
  /** The sub-sessions an earlier run of this Controller kept, which the Relay has not yet been told this run runs nothing of (sub-session results R8). */
  private readonly unconfirmed = new Set<string>();
  readonly chainReports: ChainReports;
  private readonly timer: ReturnType<typeof setInterval>;
  /** Where each sub-session stopped reading the conversation it was started from. */
  private readonly readCursors = new ReadCursors();
  constructor(private readonly directory: string, private readonly access: TeamRuntimeAccess, private readonly request: (call: TeamHostCall) => Promise<unknown>, tickMs = 3000) {
    this.chainReports = new ChainReports(directory, request, access.turnCounters);
    this.ready = this.restore();
    void this.ready.catch(() => undefined);
    this.timer = setInterval(() => { void this.tick().catch(() => {}); }, tickMs); this.timer.unref?.();
  }
  private async restore() {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    await this.chainReports.restore();
    try { this.records = JSON.parse(await readFile(join(this.directory, 'seats.json'), 'utf8')); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    // Seats of Call For Support groups, which bots replaced (bots design 9): forgotten, with the worktrees they left.
    const legacy = Array.isArray(this.records) ? this.records.filter(record => record?.seat && Object.hasOwn(record.seat, 'callForSupport')) : [];
    if (legacy.length) {
      this.records = this.records.filter(record => !legacy.includes(record));
      for (const record of legacy) if (record.worktree && !record.worktree.removed) await removeWorktree(record.worktree.root, record.worktree.path).catch(() => undefined);
      await this.save();
    }
    // Seats of ordinary Teams, which bots replaced (bots design 9): forgotten with the worktrees they left. Seats of tasks, links, rooms and inboxes stay.
    const ordinary = Array.isArray(this.records) ? this.records.filter(record => record?.seat && !bound(record.seat)) : [];
    if (ordinary.length) {
      this.records = this.records.filter(record => !ordinary.includes(record));
      for (const record of ordinary) if (record.worktree && !record.worktree.removed) await removeWorktree(record.worktree.root, record.worktree.path).catch(() => undefined);
      await this.save();
    }
    if (!Array.isArray(this.records) || this.records.length > 384 || this.records.some(record => !record || !isTeamSeat(record.seat) || record.creation === 'ready' && !record.seat.member.nativeSessionId || !record.receipts || typeof record.receipts !== 'object' || Array.isArray(record.receipts) || Object.values(record.receipts).some(receipt => !receipt || typeof receipt.text !== 'string' || !['dispatching','accepted','rejected','unknown'].includes(receipt.status) || receipt.acceptance !== undefined && !['started','queued','handled'].includes(receipt.acceptance) || receipt.resolvedTarget !== undefined && (!isNativeSessionRef(receipt.resolvedTarget) || receipt.resolvedTarget.controllerId !== this.access.controllerId)) || !['dispatching','ready','unknown'].includes(record.creation))) throw new Error('Invalid saved Team bindings.');
    for (const record of this.records) {
      if (record.pendingUsageId !== undefined && (typeof record.pendingUsageId !== 'string' || !/^[a-f0-9]{64}$/.test(record.pendingUsageId))) this.invalidUsage.add(record);
      if (record.reportedTurns !== undefined && (!Array.isArray(record.reportedTurns) || record.reportedTurns.some(id => typeof id !== 'string' || !id || id.length > 256))) throw new Error('Invalid saved native turn ids.');
      if (record.counter && (typeof record.counter.session !== 'string' || !Number.isSafeInteger(record.counter.tokens) || !record.counter.parts || Object.values(record.counter.parts).some(value => !Number.isSafeInteger(value)))) this.invalidUsage.add(record);
      if (record.heldReports !== undefined && (!Array.isArray(record.heldReports) || record.heldReports.some(report =>
        !isTeamHostCall(report) || report.action !== 'sub_turn_end' || !report.reportId || report.teamId !== record.seat.teamId ||
        report.memberId !== record.seat.member.id))) throw new Error('Invalid held sub-session report.');
      for (const [id, receipt] of Object.entries(record.receipts)) {
        const binding = receipt.routine, end = binding?.terminal;
        if (binding && (binding.idleTurn !== undefined && (!end || binding.idleTurn !== end.turnId) || binding.acknowledged !== undefined && binding.acknowledged !== true || !record.seat.inbox || !receipt.resolvedTarget || typeof binding.inputId !== 'string' || !binding.inputId ||
            !/^c_[0-9a-f]{16}$/.test(binding.chain) || end && (!isTeamHostCall({ ...end, idle: true }) || end.action !== 'routine_turn' ||
            end.messageId !== id || end.inputId !== binding.inputId || end.chain !== binding.chain || end.teamId !== record.seat.teamId ||
            end.memberId !== record.seat.member.id || nativeSessionRefKey(end.target) !== nativeSessionRefKey(receipt.resolvedTarget)))) throw new Error('Invalid saved routine report.');
      }
      if (record.reports !== undefined && (!Array.isArray(record.reports) || record.reports.some(report =>
        !isTeamHostCall(report) || report.action !== 'sub_turn_end' || !report.reportId || report.teamId !== record.seat.teamId ||
        report.memberId !== record.seat.member.id))) throw new Error('Invalid saved sub-session report.');
      // Claims whose answers were lost are claimed again; a malformed list is dropped, and those deliveries read unknown as before.
      if (record.claims !== undefined && (!record.claims || typeof record.claims !== 'object' || Array.isArray(record.claims) || Object.values(record.claims).some(at => typeof at !== 'number'))) delete record.claims;
      if (record.creation === 'dispatching') record.creation = 'unknown';
      for (const receipt of Object.values(record.receipts)) if (receipt.status === 'dispatching') { receipt.status = 'unknown'; receipt.error = 'Controller restarted after dispatch began. Inspect the session before resolving.'; }
      if (record.creation === 'ready' && record.seat.task && record.seat.member.role === 'leader') this.unconfirmed.add(`${record.seat.teamId}:${record.seat.member.id}`);
    }
  }
  private async save(usageOnly = false) {
    const json = JSON.stringify(this.records);
    const previous = this.persistence;
    const pending = previous.then(async () => {
      const temp = join(this.directory, `${randomUUID()}.tmp`), file = await open(temp, 'wx', 0o600);
      try { await file.writeFile(json); await file.sync(); } finally { await file.close(); }
      await rename(temp, join(this.directory, 'seats.json'));
    });
    this.persistence = usageOnly ? pending.catch(() => previous) : pending;
    // Usage-only failures fence the affected seat. Other failed writes still close the runtime to effects.
    await pending;
  }
  private readonly reporting = new Map<LocalSeat, Promise<void>>();
  /** Capture before any network effect. A later person turn can change the seat's chain while the report waits. */
  reportRoutine(ref: NativeSessionRef, turn: TurnReport): boolean {
    const end = turn.routineEnd;
    if (!end) return false;
    for (const record of this.records) for (const [messageId, receipt] of Object.entries(record.receipts)) {
      const binding = receipt.routine;
      if (!binding || binding.inputId !== end.inputId || !receipt.resolvedTarget || nativeSessionRefKey(ref) !== nativeSessionRefKey(receipt.resolvedTarget)) continue;
      if (binding.terminal || binding.acknowledged) return true;
      const terminal: RoutineEnd = { action: 'routine_turn', teamId: record.seat.teamId, memberId: record.seat.member.id,
        messageId, target: receipt.resolvedTarget, chain: binding.chain, ...end, outcome: turn.outcome ?? 'finished', tokens: turn.tokens,
        ...(turn.usage ? { usage: turn.usage } : {}), ...(turn.costUsd !== undefined ? { costUsd: turn.costUsd } : {}) };
      if (isTeamHostCall({ ...terminal, idle: true })) {
        binding.terminal = terminal;
        if (turn.native?.cumulative) binding.native = turn.native;
        void this.save().catch(() => undefined);
      }
      return true;
    }
    return false;
  }
  /** Preserve the original attachment's observation before succession releases it, even if counters are not ready. */
  async observeRoutineIdle(ref: NativeSessionRef) {
    if (!this.access.routineIdle || ref.controllerId !== this.access.controllerId) return;
    const pending = this.records.flatMap(record => Object.values(record.receipts).flatMap(receipt => {
      const binding = receipt.routine, end = binding?.terminal;
      return binding && end && !binding.idleTurn && nativeSessionRefKey(end.target) === nativeSessionRefKey(ref) ? [{ binding, end }] : [];
    }));
    if (!pending.length || !await this.access.routineIdle(ref).catch(() => false)) return;
    for (const { binding, end } of pending) if (binding.terminal === end) binding.idleTurn = end.turnId;
    await this.save();
  }
  private async flushRoutineReports(record: LocalSeat) {
    for (const receipt of Object.values(record.receipts)) {
      const binding = receipt.routine, end = binding?.terminal;
      if (!binding || !end || receipt.status !== 'accepted' || receipt.acceptance !== 'started') continue;
      await this.persistence;
      if (!binding.acknowledged) {
        if (binding.native) {
          if (!binding.native.cumulative || binding.native.id !== end.turnId || binding.native.session !== end.target.nativeSessionId) continue;
          const report = { ...end, idle: true as const };
          // Missing counters on one old delivery must not prevent another turn from reporting.
          try { await this.chainReports.prepare(report, binding.native); } catch { continue; }
          end.tokens = report.tokens;
          end.usage = report.usage;
          delete binding.native;
          await this.save();
        }
        // A receipt observes the original session even after succession. Never send input or inspect its successor here.
        if (end.target.controllerId !== this.access.controllerId || !this.access.routineIdle) continue;
        const idle = await this.access.routineIdle(end.target).catch(() => false);
        // Only an absent attachment may rely on the exact observation saved before a lost reply or a handoff.
        if (idle === false || idle === undefined && binding.idleTurn !== end.turnId) continue;
        if (idle && !binding.idleTurn) {
          binding.idleTurn = end.turnId;
          await this.save();
        }
        const result = await this.request({ ...end, idle: true });
        if (result !== 'settled' && result !== 'duplicate') continue;
        binding.acknowledged = true;
        await this.save();
      }
      // A lost acknowledgement of this cleanup can only repeat cleanup, never resend the terminal report.
      const { teamId, memberId, messageId, target, chain, inputId, turnId } = end;
      const cleared = await this.request({ action: 'routine_ack', teamId, memberId, messageId, target, chain, inputId, turnId });
      if (cleared === 'cleared') { delete binding.terminal; delete binding.idleTurn; await this.save(); }
    }
  }
  private readonly invalidUsage = new Set<LocalSeat>();
  private readonly checking = new Set<LocalSeat>();
  private readonly retryAt = new Map<LocalSeat, number>();
  private readonly warned = new Set<LocalSeat>();
  private readonly unsaved = new Map<LocalSeat, Promise<void>>();
  private needsUsage(r: LocalSeat): boolean {
    const { member, task } = r.seat;
    return this.invalidUsage.has(r) || !!task && member.role === 'leader' && member.providerId === 'codex' &&
      (!!r.pendingUsageId || !!r.heldReports?.length || !member.nativeSessionId || (r.counter?.session ?? r.usageSession) !== member.nativeSessionId ||
        !!r.counter && !validCounter(r.counter));
  }
  /** Only this seat waits on a failed counter write. Its reports cannot escape until the entire FIFO is durable. */
  private async saveUsage(record: LocalSeat) {
    const write = this.save(true);
    this.unsaved.set(record, write);
    await write;
    if (this.unsaved.get(record) === write) this.unsaved.delete(record);
  }
  private checkUsage(record: LocalSeat) {
    if (this.checking.has(record) || this.checking.size >= 2 || (this.retryAt.get(record) ?? 0) > Date.now()) return;
    this.checking.add(record);
    void this.restoreUsage(record).catch(() => false).then(ok => {
      if (this.closed) return;
      if (ok) {
        this.retryAt.delete(record);
        if (this.warned.delete(record)) console.info('Worker usage verified. Queued work can resume.', record.seat.teamId);
        return;
      }
      this.retryAt.set(record, Date.now() + 30_000);
      if (this.warned.has(record)) return;
      this.warned.add(record);
      const m = record.seat.member;
      const currentStep = 'Worker paused for usage verification. Check native counters and usage-reconciliation.json. Retrying automatically.';
      console.warn(currentStep, record.seat.teamId, m.id);
      if (record.pendingUsageId) return; // The result already records the unresolved charge.
      void this.request({ action: 'sub_update', owner: { providerId: m.providerId, nativeSessionId: m.nativeSessionId! },
        currentStep, notice: 'blocked' }).catch(() => undefined);
    }).finally(() => this.checking.delete(record));
  }
  private async restoreUsage(record: LocalSeat): Promise<boolean> {
    const m = record.seat.member, session = m.nativeSessionId!;
    if (this.invalidUsage.has(record)) return false;
    if (this.unsaved.has(record)) await this.saveUsage(record);
    if (!this.needsUsage(record)) return true;
    const live = this.access.liveSnapshot?.(m.providerId, session);
    if (live?.activeTurn || live?.pendingInteractions.length) return false;
    const target = this.access.sessionRouting.resolve(this.anchor(record.seat)).target;
    if (nativeSessionRefKey(target) !== nativeSessionRefKey(this.anchor(record.seat))) return false;
    if (record.reports?.length || record.counter && record.counter.session !== session ||
      Object.values(record.receipts).some(r => r.status === 'dispatching' || r.status === 'unknown' ||
        r.status === 'accepted' && !['started', 'handled'].includes(r.acceptance ?? ''))) return false;
    // Avoid starting a history reader for every legacy seat while external receipts are still unavailable.
    if (!record.reportedTurns?.length) await access(join(this.directory, 'usage-reconciliation.json'));
    const pending = [...record.heldReports ?? []];
    const history = await this.access.turnCounters?.(m.providerId, session);
    if (!history || this.closed) return false;
    const recovered = await recoverUsage(this.directory, this.access.controllerId, record.seat, history, record.reportedTurns ?? [],
      pending.map(r => r.reportId!), record.counter);
    if (!recovered || this.closed || (record.heldReports?.length ?? 0) !== pending.length || !this.records.includes(record)) return false;
    if (record.pendingUsageId && !recovered.accepted.includes(record.pendingUsageId)) return false;
    this.access.sessionRouting.assertCurrent(this.anchor(record.seat), target);
    const draft = { ...record, counter: recovered.counter, reportedTurns: recovered.accepted, reports: [] as SubTurn[] };
    for (const report of pending) {
      if (draft.reportedTurns.includes(report.reportId!)) continue;
      const terminal = recovered.tail.shift()!;
      this.stageReport(draft, report, { session, tokens: terminal.tokens, parts: terminal.parts });
    }
    record.counter = draft.counter;
    record.reportedTurns = draft.reportedTurns;
    if (draft.reports.length) record.reports = draft.reports;
    delete record.heldReports; delete record.pendingUsageId;
    await this.saveUsage(record);
    return true;
  }
  private readonly inspected = new WeakSet<LocalSeat>();
  private readonly inspecting = new Set<LocalSeat>();
  /** A slow native history read holds only its seat. Reread the Relay on the next tick before considering a resume. */
  private inspectingCompletion(record: LocalSeat, team: Team, key: string): boolean {
    if (this.inspecting.has(record)) return true;
    if (this.inspected.has(record) || !this.access.turnCounters || record.seat.member.providerId !== 'codex' ||
        team.task?.state !== 'working' || team.task.goal || team.task.background || !Object.keys(record.receipts).length ||
        record.reports?.length || this.unsaved.has(record) || this.checking.has(record)) return false;
    if (this.inspecting.size >= 2) return true;
    this.inspecting.add(record);
    void this.recoverCompletion(record, team).then(recovered => {
      if (recovered) this.unconfirmed.delete(key);
      else this.inspected.add(record);
    }).catch(() => {
      // An acknowledgement can be lost after commit. Only the durable FIFO retries that report.
      if (record.reports?.length) this.inspected.add(record);
    }).finally(() => this.inspecting.delete(record));
    return true;
  }
  /** Recover a missed terminal without opening the thread. Never infer payment from a native completion. */
  private async recoverCompletion(record: LocalSeat, team: Team): Promise<boolean> {
    const item = team.task, m = record.seat.member, session = m.nativeSessionId!;
    if (!item?.lastWork ||
        item.review || item.triage || item.quiet || item.startedBy === 'person' || record.worktree ||
        item.result && item.result.at >= item.lastWork.at || this.invalidUsage.has(record) || this.unsaved.has(record) ||
        record.reports?.length || team.messages.some(message => message.to === m.id && ['queued', 'dispatching', 'unknown'].includes(message.status))) return false;
    const target = this.anchor(record.seat);
    const receipts = Object.entries(record.receipts);
    if (receipts.some(([, r]) => r.status === 'unknown' || r.status === 'dispatching' ||
        r.status === 'accepted' && !['started', 'handled'].includes(r.acceptance ?? ''))) return false;
    const active = () => {
      const state = this.access.liveSnapshot?.(m.providerId, session);
      return state && (state.activeTurn || state.pendingInteractions.length);
    };
    if (active() || nativeSessionRefKey(this.access.sessionRouting.resolve(target).target) !== nativeSessionRefKey(target)) return false;
    const history = await this.access.turnCounters?.('codex', session);
    const last = history?.at(-1), completed = last?.completion;
    if (!history || !last || !completed || !completed.text.trim() || !validCounter(last) || active() || this.closed || !this.records.includes(record) ||
        record.reports?.length || this.unsaved.has(record)) return false;
    const matches = receipts.filter(([, r]) => r.text === completed.input);
    if (matches.length !== 1 || history.some(turn => turn !== last && turn.completion?.input === completed.input)) return false;
    const [messageId, receipt] = matches[0]!;
    if (receipt.status !== 'accepted' || receipt.acceptance !== 'started' || !receipt.resolvedTarget ||
        nativeSessionRefKey(receipt.resolvedTarget) !== nativeSessionRefKey(target)) return false;
    const identity = (turn: AgentTurnCounter) => reportIdentity(team.id, m.id, 'codex', session, turn.id);
    const reportId = identity(last);
    if ((record.pendingUsageId && record.pendingUsageId !== reportId) || record.reportedTurns?.includes(reportId) || record.heldReports?.some(report =>
        report.reportId !== reportId || report.background || report.outcome !== 'finished')) return false;
    this.access.sessionRouting.assertCurrent(target, target);
    const before = history.at(-2), known = record.reportedTurns ?? [];
    const verified = !this.needsUsage(record) && known.length === history.length - 1 &&
      known.every((id, i) => id === identity(history[i]!)) && (before ? record.counter?.session === session &&
        advances(before, record.counter) && advances(record.counter, before) && advances(before, last) :
        !record.counter && record.usageSession === session);
    const call: SubTurn = { action: 'sub_turn_end', teamId: team.id, memberId: m.id, reportId, outcome: 'finished',
      text: completed.text.slice(0, TASK_SUMMARY_LIMIT), cause: { kind: 'framed' },
      recovery: { messageId, target, ...(!verified ? { usagePending: true } : {}) } };
    if (verified) {
      call.tokens = last.tokens;
      call.usage = { ...last.parts, ...(completed.model ? { model: completed.model } : {}) };
      await this.reportTurn(call, { session, id: last.id, cumulative: { tokens: last.tokens, parts: last.parts } });
    } else {
      // Save the fence first. Neither this send nor its retry advances the accounting cursor.
      if (!isTeamHostCall(call)) throw new Error('Invalid recovered sub-session report.');
      record.pendingUsageId = reportId;
      record.reports = [call];
      await this.saveUsage(record);
      await this.flushReports(record);
    }
    return true;
  }
  private stageReport(record: LocalSeat, call: SubTurn, counter?: LocalSeat['counter']) {
    const report = { ...call };
    if (counter && record.counter && record.counter.session === counter.session) {
      const previous = record.counter;
      report.tokens = Math.max(0, counter.tokens - previous.tokens);
      const parts = Object.fromEntries(fields.filter(key => counter.parts[key] !== undefined)
        .map(key => [key, Math.max(0, counter.parts[key]! - (previous.parts[key] ?? 0))]));
      if (Object.keys(parts).length) report.usage = { ...call.usage, ...parts };
    }
    if (!isTeamHostCall(report)) throw new Error('Invalid sub-session report.');
    if (counter) record.counter = counter;
    if (call.reportId) (record.reportedTurns ??= []).push(call.reportId);
    (record.reports ??= []).push(report);
  }
  async reportTurn(call: SubTurn, native?: NativeTurn): Promise<void> {
    const record = this.records.find(item => item.seat.teamId === call.teamId && item.seat.member.id === call.memberId);
    if (!record) return;
    const report = { ...call, reportId: call.reportId ?? randomUUID() };
    if (!isTeamHostCall(report)) throw new Error('Invalid sub-session report.');
    if (record.reportedTurns?.includes(report.reportId) || record.reports?.some(r => r.reportId === report.reportId)) {
      if (this.unsaved.has(record)) await this.saveUsage(record);
      return this.flushReports(record);
    }
    const session = native?.session ?? record.seat.member.nativeSessionId;
    const counter = session && native?.cumulative ? { session, ...native.cumulative } : undefined;
    const ambiguous = counter ? !validCounter(counter) || counter.session !== record.seat.member.nativeSessionId ||
      !!record.counter && !advances(record.counter, counter) : !!native && !!record.counter;
    if (this.needsUsage(record) || record.seat.member.providerId === 'codex' && ambiguous) {
      if (!record.heldReports?.some(r => r.reportId === report.reportId)) (record.heldReports ??= []).push(report);
      await this.saveUsage(record);
      return;
    }
    this.stageReport(record, report, counter);
    await this.saveUsage(record);
    await this.flushReports(record);
  }
  private flushReports(record: LocalSeat): Promise<void> {
    const sending = this.reporting.get(record);
    if (sending) return sending;
    const run = (async () => {
      while (record.reports?.length && !this.closed && this.access.available()) {
        const report = record.reports[0]!;
        await this.persistence;
        if (this.unsaved.has(record)) return;
        await this.request(report);
        record.reports.shift();
        if (!record.reports.length) delete record.reports;
        await this.saveUsage(record);
      }
    })().finally(() => this.reporting.delete(record));
    this.reporting.set(record, run);
    return run;
  }
  private anchor(seat: TeamSeat): NativeSessionRef {
    if (!seat.member.nativeSessionId) throw new Error('Team recipient is not attached.');
    return { controllerId: this.access.controllerId, providerId: seat.member.providerId, nativeSessionId: seat.member.nativeSessionId };
  }
  /** Inspect already resident sessions only. A missing live snapshot is unknown. */
  maintenanceStatus() {
    const seats = this.records.map(record => {
      const { member, teamId } = record.seat;
      const routineReceipts = Object.entries(record.receipts).flatMap(([messageId, receipt]) => {
        const binding = receipt.routine;
        if (!binding || binding.acknowledged && !binding.terminal || receipt.status === 'rejected') return [];
        return [{ chain: binding.chain, messageId, endedAt: binding.terminal?.endedAt,
          stage: binding.acknowledged ? 'cleanup' : receipt.acceptance !== 'started' ? 'start' :
            !binding.terminal ? 'terminal' : binding.native ? 'counter' : 'idle or acknowledgement' }];
      });
      const status = { teamId, memberId: member.id, routineReceipts, creation: record.creation, reports: record.reports?.length ?? 0,
        heldReports: record.heldReports?.length ?? 0, pendingIds: record.reports?.map(item => item.reportId), unsaved: this.unsaved.has(record), sending: this.reporting.has(record),
        usagePending: this.needsUsage(record), goalApplied: record.goalApplied?.want };
      try {
        const target = this.access.sessionRouting.resolve(this.anchor(record.seat)).target;
        const live = this.access.liveSnapshot?.(target.providerId, target.nativeSessionId);
        const key = createHash('sha256').update(JSON.stringify([target.providerId, target.nativeSessionId])).digest('hex');
        return { ...status, key, unsettled: this.unsettledRecipient(target, true), live: live ? {
          active: !!live.activeTurn, pending: live.pendingInteractions.length, goal: live.runtimeInfo.goal?.status,
          background: live.runtimeInfo.backgroundTasks?.filter(task => task.status === 'running').length ?? 0, children: runningNativeChildren(live.runtimeInfo.childSessions).length,
        } : null };
      } catch { return { ...status, unresolved: true }; }
    });
    return { seats, chains: this.chainReports.maintenanceStatus(), creating: this.creations.size, claiming: this.claiming.size };
  }
  // A Relay-canceled historical effect still fences succession. It is not a live dispatch during maintenance.
  private restoredEffects = new WeakSet<LocalSeat['receipts'][string]>();
  hasUnsettledRecipient(target: NativeSessionRef): boolean {
    return this.unsettledRecipient(target, false);
  }
  private unsettledRecipient(target: NativeSessionRef, maintenance: boolean): boolean {
    if (this.claiming.has(nativeSessionRefKey(target))) return true;
    for (const record of this.records) {
      if (!record.claims || !Object.keys(record.claims).length) continue;
      try {
        const recipient = this.access.sessionRouting.resolve(this.anchor(record.seat)).target;
        if (nativeSessionRefKey(recipient) === nativeSessionRefKey(target)) return true;
      } catch { return true; }
    }
    return this.records.some(record => Object.values(record.receipts).some(receipt => {
      if (maintenance && receipt.status === 'unknown' && this.restoredEffects.has(receipt)) return false;
      if (!['dispatching', 'unknown'].includes(receipt.status) && !(receipt.status === 'accepted' && !['started', 'handled'].includes(receipt.acceptance ?? ''))) return false;
      if (receipt.resolvedTarget) return nativeSessionRefKey(receipt.resolvedTarget) === nativeSessionRefKey(target);
      if (target.controllerId !== this.access.controllerId) return false;
      try { return nativeSessionRefKey(this.access.sessionRouting.resolve(this.anchor(record.seat)).target) === nativeSessionRefKey(this.access.sessionRouting.resolve(target).target); }
      catch { return true; }
    }));
  }
  /** Whether this session is a ready answer session of this Host. */
  answering(ref: NativeSessionRef): boolean {
    return this.records.some(record => record.seat.ask && record.creation === 'ready' && record.seat.member.providerId === ref.providerId && record.seat.member.nativeSessionId === ref.nativeSessionId);
  }
  /** The Team and seat of this session if it is a ready sub-session's own session on this Host. */
  workerSeat(ref: NativeSessionRef): { teamId: string; memberId: string } | undefined {
    const record = this.records.find(item => item.seat.task && item.seat.member.role === 'leader' && item.creation === 'ready' && item.seat.member.providerId === ref.providerId && item.seat.member.nativeSessionId === ref.nativeSessionId);
    return record ? { teamId: record.seat.teamId, memberId: record.seat.member.id } : undefined;
  }
  /** The worktree of this session if it is a ready worktree sub-session's own session on this Host and its worktree is still there. */
  ownWorktree(ref: NativeSessionRef): string | undefined {
    const record = this.records.find(item => item.seat.task && item.seat.member.role === 'leader' && item.creation === 'ready' && item.seat.member.providerId === ref.providerId && item.seat.member.nativeSessionId === ref.nativeSessionId);
    return record?.worktree && !record.worktree.removed ? record.worktree.path : undefined;
  }
  /** The sessions this Host runs that a session started (its sub-sessions, routine runs and answer sessions), with where each works. */
  startedBy(source: { providerId: string; nativeSessionId: string }): Array<{ providerId: string; nativeSessionId: string; directories: string[] }> {
    return this.records.filter(item => item.seat.member.role !== 'requester' && item.seat.member.nativeSessionId
      && item.seat.source.providerId === source.providerId && item.seat.source.nativeSessionId === source.nativeSessionId)
      .map(item => ({ providerId: item.seat.member.providerId, nativeSessionId: item.seat.member.nativeSessionId!,
        directories: [item.seat.member.cwd, item.worktree && !item.worktree.removed ? item.worktree.path : undefined].filter((path): path is string => !!path) }));
  }
  async extensions(holder: NativeSessionRef, actual: () => NativeSessionRef | undefined = () => holder): Promise<AgentSessionExtensions | undefined> {
    await this.ready;
    // Before a successor's commit its source holds the seat; afterwards, or on restoration, the successor already does.
    const record = this.seatHeldBy([holder, actual()]);
    return record ? this.tools(record.seat, actual) : undefined;
  }
  async genericSuccession(holder: NativeSessionRef, targetProviderId: string): Promise<RoleSuccessionDecision | undefined> {
    await this.ready;
    const record = this.seatHeldBy([holder]);
    if (!record) return undefined;
    if (this.access.genericSuccession?.() !== true) return { allowed: false, reason: 'Update the Relay to hand off Team members.' };
    if (!this.access.supportedProviders().includes(targetProviderId)) return { allowed: false, reason: 'This provider cannot run Team tools on this Host.' };
    if (record.seat.member.access === 'read_only' && !(this.access.readOnlyProviders?.() ?? []).includes(targetProviderId)) return { allowed: false, reason: 'This provider cannot keep this session read-only.' };
    return { allowed: true };
  }
  private seatHeldBy(recipients: ReadonlyArray<NativeSessionRef | undefined>): LocalSeat | undefined {
    const keys = new Set(recipients.filter((ref): ref is NativeSessionRef => !!ref).map(nativeSessionRefKey));
    const records = this.records.filter(item => {
      // A requester seat is an existing main session, which keeps its own role.
      if (item.creation !== 'ready' || item.seat.member.role === 'requester') return false;
      try { return keys.has(nativeSessionRefKey(this.access.sessionRouting.resolve(this.anchor(item.seat)).target)); } catch { return false; }
    });
    if (records.length > 1) throw new Error('Team recipient has ambiguous role anchors.');
    return records[0];
  }
  create(seat: TeamSeat): Promise<TeamMember> {
    const key = `${seat.teamId}:${seat.member.id}`, pending = this.creations.get(key); if (pending) return pending;
    const run = this.createOnce(seat).finally(() => this.creations.delete(key)); this.creations.set(key, run); return run;
  }
  private async createOnce(seat: TeamSeat): Promise<TeamMember> {
    await this.ready;
    if (isTeamSeat(seat) && !bound(seat)) throw new Error('Teams of a person\'s own making no longer exist; start a bot instead.');
    if (!isTeamSeat(seat) || !this.access.available() || seat.member.role !== 'requester' && !this.access.supportedProviders().includes(seat.member.providerId)) throw new Error('Provider does not support Team tools on this Host.');
    if ((seat.task || seat.link || seat.room || seat.inbox || seat.ask || seat.member.role === 'requester') && this.access.tasks?.() !== true) throw new Error('Update the Relay to use tasks.');
    const existing = this.records.find(item => item.seat.teamId === seat.teamId && item.seat.member.id === seat.member.id);
    if (existing) {
      const previous = existing.seat;
      if (previous.member.providerId !== seat.member.providerId || previous.member.hostId !== seat.member.hostId || previous.member.role !== seat.member.role || JSON.stringify(previous.source) !== JSON.stringify(seat.source)) throw new Error('Team slot identity changed.');
      if (existing.creation !== 'ready') throw new Error('Native creation outcome is unknown. Inspect the Host and abandon this slot before creating another.');
      this.boundAt.set(seat.teamId, ++this.bindings);
      return existing.seat.member;
    }
    if (this.records.length >= 384) throw new Error('Local Team session capacity reached.');
    seat = structuredClone(seat);
    this.boundAt.set(seat.teamId, ++this.bindings);
    // An answer session is read-only where its provider enforces that, and otherwise works as the provider allows.
    if (seat.ask && seat.member.access === 'read_only' && !(this.access.readOnlyProviders?.() ?? []).includes(seat.member.providerId)) delete seat.member.access;
    if (seat.member.role === 'requester') return this.bindWorker(seat);
    // A member created in a folder the Relay chose (a bot on another Host) works there; any other starts where its source works.
    if (seat.member.role === 'leader' && !seat.member.cwd) {
      const source = await this.access.acquire(seat.source.providerId, seat.source.nativeSessionId);
      try { seat.member.cwd = source.agent.snapshot().payload.runtimeInfo.cwd; } finally { source.release(); }
      if (!seat.member.cwd) throw new Error('Source working directory is unavailable.');
    }
    let worktree: LocalSeat['worktree'];
    const workspace = seat.member.workspace;
    if (workspace?.kind === 'worktree') {
      if (!seat.member.cwd) throw new Error('The worktree\'s repository is unknown.');
      const repository = seat.member.cwd;
      try {
        const prepared = await prepareWorktree(repository, seat.teamId, seat.member.id, workspace.commit);
        seat.member.cwd = prepared.cwd; worktree = { root: prepared.root, path: prepared.worktree };
      } catch (error) {
        // Nothing records this member yet, so what its preparation left (a fetched ref, a worktree) is removed now.
        await repositoryRoot(repository).then(root => removeWorktree(root, worktreePath(root, seat.teamId, seat.member.id))).catch(() => undefined);
        throw error;
      }
    }
    const record: LocalSeat = { seat, creation: 'dispatching', createdAt: Date.now(), receipts: Object.create(null), ...(worktree ? { worktree } : {}) };
    this.records.push(record); await this.save();
    try {
      let actual: NativeSessionRef | undefined;
      seat.member.nativeSessionId = await this.access.create(seat.member.providerId, { cwd: seat.member.cwd, model: seat.member.model, reasoningEffort: seat.member.reasoningEffort }, this.tools(seat, () => actual));
      actual = this.anchor(seat);
      if (seat.task && seat.member.role === 'leader') record.usageSession = actual.nativeSessionId;
      record.creation = 'ready'; seat.member.creation = 'ready'; seat.member.activity = 'unknown'; await this.save(); return seat.member;
    } catch (error) {
      record.creation = 'unknown'; seat.member.creation = 'unknown'; await this.save();
      // A seat whose creation outcome is unknown is never created again, so its worktree is removed now.
      await this.removeSeatWorktree(record);
      throw error;
    }
  }
  /** A worktree task's summary with the path of its patch appended; the summary alone when the worktree changed nothing. */
  /** A worktree bot's patch against its commit, saved on this Host, as the line its chief reads; undefined without changes. */
  private async patchLine(seat: TeamSeat): Promise<string | undefined> {
    const record = this.records.find(item => item.seat.teamId === seat.teamId && item.seat.member.id === seat.member.id), workspace = seat.member.workspace;
    if (!record?.worktree || record.worktree.removed || workspace?.kind !== 'worktree') throw new Error('This task\'s worktree is not on this Host.');
    const patch = await collectPatch(record.worktree.path, workspace.commit);
    if (!patch) return undefined;
    const directory = join(this.directory, 'task-patches'), file = join(directory, `${seat.teamId}.patch`);
    await mkdir(directory, { recursive: true }); await writeFile(file, patch);
    return `Patch of the worktree's changes against ${workspace.commit.slice(0, 12)} (apply with git apply): ${file}`;
  }
  /** The models a session's provider offers (its model setting), as a routine's model is chosen from. */
  async sessionModels(ref: { providerId: string; nativeSessionId: string }): Promise<string[] | undefined> {
    const lease = await this.access.acquire(ref.providerId, ref.nativeSessionId);
    try { return lease.agent.snapshot().payload.runtimeInfo.settings?.find(setting => setting.id === 'model' && setting.category === 'model')?.options.map(option => option.value); } finally { lease.release(); }
  }
  /** The patch line of the worktree bot whose session this is; undefined for any other session. */
  async patchFor(ref: NativeSessionRef): Promise<string | undefined> {
    const record = this.records.find(item => item.seat.task && item.seat.member.role === 'leader' && item.seat.member.workspace?.kind === 'worktree'
      && item.seat.member.providerId === ref.providerId && item.seat.member.nativeSessionId === ref.nativeSessionId);
    return record ? this.patchLine(record.seat) : undefined;
  }
  /** Removes a seat's worktree once; a failure is retried on a later tick. */
  private async removeSeatWorktree(record: LocalSeat): Promise<void> {
    if (!record.worktree || record.worktree.removed) return;
    try { await removeWorktree(record.worktree.root, record.worktree.path); record.worktree.removed = true; await this.save(); } catch { /* Retried on the next tick. */ }
  }
  /** A requester seat binds an existing main session, or the session that holds its role now, and reports where it works. */
  private async bindWorker(seat: TeamSeat): Promise<TeamMember> {
    // A link seat is an assistant's main session, which need not be the session that started the link.
    if (!seat.link && !seat.room && !seat.inbox && (seat.member.providerId !== seat.source.providerId || seat.member.nativeSessionId !== seat.source.nativeSessionId)) throw new Error('The worker seat must name the worker session.');
    const current = this.access.sessionRouting.resolve(this.anchor(seat)).target;
    // Binding wakes no runtime: one this Host does not hold (asleep, never opened) is described by its provider's records.
    seat.member.cwd = this.access.liveSnapshot?.(current.providerId, current.nativeSessionId)?.runtimeInfo.cwd
      ?? (this.access.resident?.(current.providerId, current.nativeSessionId) === false ? await this.access.workspace?.(current.providerId, current.nativeSessionId) : undefined);
    // Hosts with live observation can bind an inbox without waking a sleeping runtime. Other seats still need a directory.
    const needsDirectory = !seat.inbox || !this.access.liveSnapshot;
    if (needsDirectory && !seat.member.cwd) {
      const worker = await this.access.acquire(current.providerId, current.nativeSessionId);
      try { seat.member.cwd = worker.agent.snapshot().payload.runtimeInfo.cwd; } finally { worker.release(); }
    }
    if (needsDirectory && !seat.member.cwd) throw new Error('The worker\'s working directory is unavailable.');
    seat.member.creation = 'ready'; seat.member.activity = 'unknown';
    this.records.push({ seat, creation: 'ready', receipts: Object.create(null) }); await this.save();
    return seat.member;
  }
  private tools(seat: TeamSeat, actual: () => NativeSessionRef | undefined = () => this.anchor(seat)): AgentSessionExtensions {
    const { member, teamId } = seat;
    const assertCurrent = () => {
      if (this.closed || !this.access.available()) throw new Error('Team Host is unavailable.');
      const recipient = actual(); if (!recipient) throw new Error('Team recipient is not attached.');
      this.access.sessionRouting.assertCurrent(this.anchor(seat), recipient);
    };
    const request = async (input: TeamHostCall) => { assertCurrent(); const value = await this.request(input); assertCurrent(); return value; };
    const call = (input: Omit<TeamHostCall, 'teamId' | 'memberId'>) => request({ ...input, teamId, memberId: member.id } as TeamHostCall);
    const tool = (name: string, description: string, properties: Record<string, unknown>, required: string[], execute: (args: Record<string, string>) => Promise<unknown>): AgentSessionTool => ({
      name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false }, execute: async args => JSON.stringify(await execute(args as Record<string, string>)),
    });
    // A self-review reads at most a bounded amount of its bot's conversation, and keeps what the person wrote there to check quotes against.
    const reader = seat.task?.review ? new ReviewReader() : undefined;
    const readSource = tool('read_main_session', `Read the source conversation for context. The source agent has no Team tools and receives no automatic Team messages. ${READ_HELP}`, { ...READ_PROPERTIES }, [], async args => {
      assertCurrent();
      const source = await this.access.acquire(seat.source.providerId, seat.source.nativeSessionId);
      try {
        assertCurrent();
        const fetch: FetchReadPage = async request => { const page = (await source.agent.fetchTimeline({ requestId: randomUUID(), agentId: source.agent.agentId, ...request })).payload; assertCurrent(); return page; };
        if (reader) {
          const before = args.before as unknown as { epoch: string; seq: number } | undefined;
          const page = await fetch({ direction: before ? 'before' : 'tail', limit: READ_PAGE_LIMIT, ...(before ? { cursor: before } : {}) });
          const served = reader.serve(page.entries);
          return { ...page, entries: served.entries, truncated: served.capped || served.entries.length !== page.entries.length, ...(served.capped ? { note: 'The review read limit is reached; nothing more is served.' } : {}) };
        }
        return await readSession(fetch, readQuery(args), this.readCursors, readCursorKey({ providerId: member.providerId, nativeSessionId: member.nativeSessionId ?? member.id }, seat.source));
      } finally { source.release(); }
    });
    // A sub-session reads its first work as input and reports at the end of each piece of work (communicate_update); it has no Team inbox.
    // Its tools come as a namespace where the provider takes one, so reporting never waits for the person's approval.
    // A standing bot another bot created: its session starts with its standing instructions and every bot's tools.
    if (seat.inbox) {
      const bots = this.access.botTools?.(actual);
      const instructions = `${botInstructions(seat.inbox.mission)} ${locationInstructions(seat)}\n${executionInstructions}${this.access.providerInstructions?.() ?? ''}`;
      return this.access.toolNamespaces?.(member.providerId) ? { instructions, execution: 'coordinate', ...(bots ? { toolNamespaces: [bots] } : {}) } : { instructions, execution: 'coordinate', ...(bots ? { tools: bots.tools } : {}) };
    }
    // A bot's answer session: its bot's mission and memory, and its tools, which the Relay narrows to reading, the board and the memory.
    if (seat.ask) {
      const bots = this.access.botTools?.(actual);
      const instructions = `${botInstructions(seat.ask.mission, seat.ask.memory, seat.ask, seat.ask.style ? { style: seat.ask.style } : {})}\n\nThis session is an answer session of this bot, not its main session: the person asks you questions from their other conversations, and you answer in your final text. Your main session keeps coordinating. ${locationInstructions(seat)}`;
      const access = member.access ? { access: member.access } : {};
      return this.access.toolNamespaces?.(member.providerId) ? { instructions, ...access, ...(bots ? { toolNamespaces: [bots] } : {}) } : { instructions, ...access, ...(bots ? { tools: bots.tools } : {}) };
    }
    if (seat.task) {
      // A sub-session is no bot: it has its own few tools (report, read its bot's conversation, the board items it owns) and no bot instructions.
      if (seat.task.routine && seat.task.quiet && seat.task.title === COMMUNICATION_REPORT) {
        if (member.providerId !== 'codex' || member.access !== 'read_only') throw new Error('Communication reports need read-only Codex.');
        return { execution: 'report', access: 'read_only', instructions: 'Summarize the supplied counts only. No decisions, actions, tools or recommendations. Return the summary in final text.' };
      }
      const sub = this.access.botTools?.(actual, seat.task.routine ? 'routine' : 'sub');
      const instructions = `${subSessionInstructions(seat)} ${locationInstructions(seat)}${this.access.providerInstructions?.() ?? ''}`;
      const access = member.access ? { access: member.access } : {};
      const own = bindAgentSessionTools([readSource], assertCurrent);
      // A work triage has one tool: wake the bot's main session. It reads nothing else and reports nothing.
      // An event routine's run (coordination gaps design 6) works with the event alone and has the same one tool, with its finding: otherwise nothing reaches the bot.
      if (seat.task.triage || seat.task.quiet) {
        const quiet = !!seat.task.quiet;
        const wake = tool('wake_main', quiet
          ? 'Wake the assistant\'s main session, once, when the event needs it: reason in one short sentence, text your finding (what happened, what you checked, what it should do; at most 1,000 characters). When the event needs nothing, call nothing: your run ends quietly and nothing reaches the assistant.'
          : 'Wake the assistant\'s main session, once, with one short sentence saying why it must look at the signals now. Call nothing when waiting is right.',
          { reason: { type: 'string', minLength: 1, maxLength: 300 }, ...(quiet ? { text: { type: 'string', minLength: 1, maxLength: 1000 } } : {}) }, ['reason'], args => {
            const ref = actual() ?? (() => { throw new Error('The run is not attached yet.'); })();
            return request({ action: 'wake_main', owner: { providerId: ref.providerId, nativeSessionId: ref.nativeSessionId }, reason: String(args.reason).slice(0, 300), ...(quiet && typeof args.text === 'string' && args.text ? { text: args.text.slice(0, 1000) } : {}) });
          });
        const tools = bindAgentSessionTools([wake], assertCurrent);
        const said = quiet ? `${instructions} You are one run of an event routine: you have the event and the routine's prompt, nothing else. Your final text reaches no one; only wake_main does.` : instructions;
        return this.access.toolNamespaces?.(member.providerId)
          ? { instructions: said, ...access, toolNamespaces: [{ name: TASK_WORKER_NAMESPACE, description: quiet ? 'Agent Remote Control: wake the assistant\'s main session when the event needs it.' : 'Agent Remote Control: wake the assistant\'s main session when its board needs it.', tools }] }
          : { instructions: said, ...access, tools };
      }
      // A self-review has exactly these tools: report, read its bot's conversation, read the skills, and record what it learned.
      if (reader) {
        const owner = () => { const ref = actual() ?? (() => { throw new Error('The review is not attached yet.'); })(); return { providerId: ref.providerId, nativeSessionId: ref.nativeSessionId }; };
        const listSkills = tool('list_skills', 'List the account\'s skills (name, description, version), or with name read one in full. query narrows the list.', { name: { type: 'string', minLength: 3, maxLength: 40 }, query: { type: 'string', minLength: 1, maxLength: 120 } }, [],
          args => request({ action: 'list_skills', owner: owner(), ...(args.name ? { name: args.name } : {}), ...(args.query ? { query: args.query } : {}) }));
        const record = tool('record_review', 'Save what is worth keeping, once, at the end of your review: memory (lasting facts and project preferences for this assistant), about (new suggestions for all assistants, shared only after the person approves, each with a verbatim quote of at most 120 characters from what the person wrote in what you read), skill (one reusable method). Nothing else is written; write nothing when nothing qualifies.',
          { memory: { type: 'array', maxItems: 3, items: { type: 'object', properties: { text: { type: 'string', minLength: 1, maxLength: 300 }, replace: { type: 'string', minLength: 1, maxLength: 300 } }, required: ['text'], additionalProperties: false } },
            about: { type: 'array', maxItems: 2, items: { type: 'object', properties: { text: { type: 'string', minLength: 1, maxLength: 300 }, quote: { type: 'string', minLength: 1, maxLength: 120 }, replace: { type: 'string', minLength: 1, maxLength: 300 } }, required: ['text', 'quote'], additionalProperties: false } },
            skill: { type: 'object', properties: { name: { type: 'string', minLength: 3, maxLength: 40 }, description: { type: 'string', minLength: 1, maxLength: 300 }, body: { type: 'string', minLength: 1, maxLength: 32768 },
              files: { type: 'array', maxItems: 8, items: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'], additionalProperties: false } }, base_version: { type: 'integer', minimum: 1 } }, required: ['name', 'description', 'body'], additionalProperties: false } }, [],
          async args => {
            const given = args as unknown as { memory?: unknown[]; about?: Array<{ text: string; quote: string; replace?: string }>; skill?: unknown };
            return request({ action: 'record_review', owner: owner(), ...(given.memory ? { memory: given.memory as never } : {}),
              ...(given.about ? { about: given.about.map(item => ({ ...item, verified: reader.verified(item.quote) })) } : {}), ...(given.skill ? { skill: given.skill as never } : {}) });
          });
        const report = (sub?.tools ?? []).filter(item => item.name === 'communicate_update');
        const tools = [...report, ...own, ...bindAgentSessionTools([listSkills, record], assertCurrent)];
        return this.access.toolNamespaces?.(member.providerId)
          ? { instructions, ...access, toolNamespaces: [{ name: TASK_WORKER_NAMESPACE, description: 'Agent Remote Control: read the conversation you review and record what is worth keeping.', tools }] }
          : { instructions, ...access, tools };
      }
      return this.access.toolNamespaces?.(member.providerId)
        ? { instructions, ...access, toolNamespaces: [{ name: TASK_WORKER_NAMESPACE, description: 'Agent Remote Control: report to your bot, read the conversation you were started from, and keep the items you own on its board.', tools: [...(sub?.tools ?? []), ...own] }] }
        : { instructions, ...access, tools: [...own, ...(sub?.tools ?? [])] };
    }
    throw new Error('Only bots carry Team tools.');
  }
  /** The Teams the Relay last sent in delta polls, by id in its order, and the cursor of that answer; cleared when the Relay answers in full. */
  private listed?: { cursor: string; teams: Map<string, unknown> };
  /**
   * The Relay's Teams with a seat on this Host, as a full poll returns them. A Relay that answers deltas sends what changed since the last
   * answer, which this Host merges into the Teams it holds; a Relay that does not hold the cursor answers in full, and one without deltas
   * is polled in full every time.
   */
  private async poll(): Promise<unknown[]> {
    if (this.access.teamDeltas?.() !== true) {
      this.listed = undefined;
      const answer = await this.request({ action: 'poll' });
      if (!Array.isArray(answer)) throw new Error('Invalid Team catalog.');
      return answer;
    }
    const delta = readTeamPollDelta(await this.request({ action: 'poll', cursor: this.listed?.cursor ?? '' }));
    if (!delta) { this.listed = undefined; throw new Error('Invalid Team catalog.'); }
    const idOf = (item: unknown) => item && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string' ? (item as { id: string }).id : undefined;
    const teams = delta.full || !this.listed ? new Map<string, unknown>() : this.listed.teams;
    if (!delta.full && !this.listed) { this.listed = undefined; throw new Error('Invalid Team catalog.'); }
    for (const id of delta.left) teams.delete(id);
    for (const item of delta.teams) { const id = idOf(item); if (id !== undefined) teams.set(id, item); }
    this.listed = { cursor: delta.cursor, teams };
    // Each tick reads its own copy, as it would a full answer: nothing it changes stays in the Teams held for the next merge.
    return structuredClone([...teams.values()]);
  }
  async tick(): Promise<void> {
    if (this.ticking) { this.tickAgain = true; return; }
    if (this.closed || !this.access.available()) return;
    this.ticking = true;
    try {
      await this.ready;
      this.chainReports.retry();
      for (const record of this.records) if (record.creation === 'unknown') await this.removeSeatWorktree(record);
      if (!this.records.some(record => record.creation === 'ready')) return;
      // Replay before polling so restart recovery sees the settled turn. A failed seat
      // retains its own queue and must not be told to repeat the work.
      await Promise.all(this.records.filter(record => record.reports?.length).map(record => this.flushReports(record).catch(() => undefined)));
      const answer = await this.poll();
      // Each team is read on its own and past fields a newer Relay adds: one this Controller cannot read never holds the others' deliveries.
      const value = answer.flatMap(item => readTeam(item) ?? []);
      // An older Relay cannot decode either routine call. Never replay one on the strength of a previous connection.
      for (const record of this.records) if (record.seat.inbox && value.some(team => team.id === record.seat.teamId && team.routineReports))
        await this.flushRoutineReports(record).catch(() => undefined);
      const unreadable = new Set(answer.flatMap(item => { const id = item && typeof item === 'object' ? (item as { id?: unknown }).id : undefined; return typeof id === 'string' && !value.some(team => team.id === id) ? [id] : []; }));
      await this.forgetFinishedTasks(value, unreadable);
      await this.stopOverrunning(value as Team[]);
      const retained = new Set<string>();
      this.restoredEffects = new WeakSet();
      // A main session's task updates wait for it to be idle and then arrive together, as one input.
      const updates = new Map<string, { lease: RemoteHostSessionLease; target: NativeSessionRef; items: Delivery[] }>();
      for (const record of this.records.filter(item => item.creation === 'ready')) {
        const team = (value as Team[]).find(team => team.id === record.seat.teamId);
        try { await this.reconcileReceipts(record, team); } catch { /* Retry receipt reads independently of other seats and lease cleanup. */ }
      }
      for (const team of value as Team[]) for (const member of team.members) {
        const record = this.records.find(item => item.seat.teamId === team.id && item.seat.member.id === member.id && item.creation === 'ready');
        if (!record || member.creation !== 'ready') continue;
        // A retired mailbox can remain visible solely for receipt cleanup. It must never reacquire a session.
        if (team.status === 'archived' && team.routineReports && !team.messages.length) continue;
        // A one-shot run stopped at its deadline is not attached again; its task ends and its seat is forgotten.
        if (record.overran) continue;
        if (!member.nativeSessionId) continue;
        if (member.interrupt !== undefined && member.interrupt !== record.interrupted) await this.interrupt(record, member.interrupt).catch(() => undefined);
        if (member.stopAll && member.stopAll.at !== record.stoppedAll) await this.stopAll(record, team.id, member.id, member.stopAll).catch(() => undefined);
        const restartKey = `${team.id}:${member.id}`;
        if (this.unconfirmed.has(restartKey) && this.inspectingCompletion(record, team, restartKey)) continue;
        if (this.unsaved.has(record) || this.needsUsage(record)) {
          // A live native goal may otherwise continue autonomously after a counter regression.
          const held = this.leases.get(`${team.id}:${member.id}`);
          if (this.needsUsage(record) && held && record.goalApplied?.want === 'active' && held.lease.agent.setGoal) {
            retained.add(`${team.id}:${member.id}`);
            try {
              await held.lease.agent.setGoal({ kind: 'pause' });
              record.goalApplied = { ...record.goalApplied, revision: -1, want: 'paused' };
              await this.saveUsage(record);
            } catch { /* Keep this seat fenced and retry the pause while the runtime is held. */ }
          }
          this.checkUsage(record);
          continue;
        }
        // A runtime of a task, link, room or inbox is held while something must reach it and until it reports idle; otherwise the Host
        // releases it when idle and the next delivery resumes the same session.
        const deliveries = team.messages.filter(item => item.to === member.id && (['queued','dispatching','unknown'].includes(item.status) || item.status === 'accepted' && !['started','handled'].includes(item.acceptance ?? '')));
        const pending = deliveries.length > 0;
        const leaseKey = `${team.id}:${member.id}`;
        let current = this.leases.get(leaseKey);
        // Drop a replaced runtime before deciding whether this inbox can stay asleep.
        if (current && this.access.resident?.(member.providerId, member.nativeSessionId, current.lease.agent) === false) {
          this.release(leaseKey, current);
          current = undefined;
        }
        // The live session decides for a held runtime: reported presence can lag a delivery that just started a turn.
        // A live sub-session's session stays held, so its ended turns, pending interactions and the person's input to it are seen.
        const working = !!record.seat.task && member.role === 'leader' && team.task?.state !== 'ended';
        // Observing a direct turn must never acquire a lease or reopen a session the owner put to sleep.
        if (record.seat.inbox && !current && this.access.liveSnapshot) {
          const state = this.access.liveSnapshot(member.providerId, member.nativeSessionId);
          const active = !!state?.activeTurn || !!state?.pendingInteractions.length;
          const native = nativeActivity(state, deliveries);
          const delivery = deliveries.some(item => {
            if (item.status !== 'queued') return true;
            const key = nativeNoticeKey(item.text);
            return key ? native.nativeRuns?.some(run => run.key === key) : active || !parseTaskInputs(item.text)?.every(input => input.kind === 'busy');
          });
          if (!delivery) {
            const interaction = state && pendingInteraction(state), turnForMs = state && turnLength(state);
            if (active || member.activity !== 'idle' || pending || native.nativeRuns) await this.request({ action: 'presence', ...native, teamId: team.id, memberId: member.id,
              activity: active ? 'busy' : 'idle', ...(turnForMs === undefined ? {} : { turnForMs }), ...(interaction ? { interaction } : {}) }).catch(() => undefined);
            continue;
          }
        }
        if (!working && !pending && member.activity === 'idle' && !(current && !idle(current.lease))) continue;
        // The busy it last reported belonged to a runtime this Host no longer holds (let sleep, released when idle, a restart): no turn runs
        // without one, so it is idle now, and nothing opens it again until a message comes.
        if (!working && !pending && !current && this.access.resident?.(member.providerId, member.nativeSessionId) === false) {
          await this.request({ action: 'presence', teamId: team.id, memberId: member.id, activity: 'idle' }).catch(() => undefined);
          continue;
        }
        try {
          const target = this.access.sessionRouting.resolve(this.anchor(record.seat)).target;
          if (target.providerId !== member.providerId || target.nativeSessionId !== member.nativeSessionId) continue;
          this.access.sessionRouting.assertCurrent(this.anchor(record.seat), target);
          let held = this.leases.get(leaseKey);
          if (held && nativeSessionRefKey(held.target) !== nativeSessionRefKey(target)) { this.release(leaseKey, held); held = undefined; }
          if (!held) {
            const lease = await this.access.acquire(target.providerId, target.nativeSessionId); held = { target, lease };
            if (record.seat.task && member.role === 'leader') { const seat = record; held.unsubscribe = lease.agent.subscribe(event => this.observeWorkerInput(seat, event)); }
            // A bot's main session: the last thing it did starts its current step, which the Relay reads for a main session busy too long.
            else if (record.seat.inbox) { const watched = held; watched.unsubscribe = lease.agent.subscribe(() => { watched.stepAt = Date.now(); }); }
            this.leases.set(leaseKey, held);
          }
          this.access.sessionRouting.assertCurrent(this.anchor(record.seat), target);
          retained.add(leaseKey); const lease = held.lease;
          if (record.reports?.length || this.needsUsage(record) || this.unsaved.has(record)) continue;
          if (this.unconfirmed.has(leaseKey)) {
            // Preserve the unknown effect for settlement below. It must never trigger an automatic resume.
            if (Object.values(record.receipts).some(r => r.status === 'unknown' || r.status === 'dispatching')) this.unconfirmed.delete(leaseKey);
            else await this.confirmRestart(leaseKey, team, member.id, lease);
          }
          if (record.seat.task && member.role === 'leader') await this.syncGoal(record, team, lease).catch(() => undefined);
          // A task worker that was just given input may not show its turn yet: its presence waits for the next poll, so an ended turn is never inferred from it.
          let dispatched = false;
          await this.pruneClaims(record, team);
          for (const message of deliveries.sort(byRank)) {
            const receipt = record.receipts[message.id], reclaim = message.status === 'dispatching' && !receipt && record.claims?.[message.id] !== undefined;
            if (receipt && receipt.status !== 'dispatching') { await this.settle(team.id, member.id, message.id, receipt); continue; }
            if (message.status === 'dispatching' && !receipt && !reclaim) {
              // A claim survived but its local effect boundary did not, and this Host never sent it. Never infer it was unexecuted.
              await this.settle(team.id, member.id, message.id, { status: 'unknown', resolvedTarget: message.resolvedTarget, error: 'Delivery claim has no local receipt. Inspect this session before resolving.' }); continue;
            }
            if (record.seat.inbox && message.status === 'queued') {
              const key = nativeNoticeKey(message.text);
              if (key ? !nativeActivity(lease.agent.snapshot().payload, deliveries).nativeRuns?.some(run => run.key === key)
                : idle(lease) && parseTaskInputs(message.text)?.every(input => input.kind === 'busy')) continue;
            }
            // This Host's claim of it was answered too late: nothing was sent, so it is claimed again, or reported undelivered once its Team ended.
            if (reclaim && team.status !== 'active') { await this.settleUnsent(record, team.id, member.id, message, 'The message was not delivered before its Team ended.'); continue; }
            if (!(message.status === 'queued' || reclaim) || team.status !== 'active' || !availableDelivery(lease, message.steer === true, false)) continue;
            // A queued acknowledgement reaches a seat with the input it waited for, so a worker takes them together as a main session does.
            if (member.role === 'requester' || team.messages.some(item => item.to === member.id && item.ack && item.status === 'queued')) {
              const key = nativeSessionRefKey(target), batch = updates.get(key) ?? { lease, target, items: [] };
              batch.items.push({ record, team, message }); updates.set(key, batch); dispatched = member.role !== 'requester' && !!record.seat.task;
            } else { await this.dispatch([{ record, team, message }], lease, target); dispatched = !!record.seat.task; }
          }
          this.access.sessionRouting.assertCurrent(this.anchor(record.seat), target);
          const interaction = working || record.seat.inbox ? pendingInteraction(lease.agent.snapshot().payload) : undefined;
          const busy = !idle(lease), stepForMs = busy && record.seat.inbox ? Math.max(0, Date.now() - (held.stepAt ?? Date.now())) : undefined;
          const turnForMs = busy && record.seat.inbox ? turnLength(lease.agent.snapshot().payload) : undefined;
          const native = record.seat.inbox ? nativeActivity(lease.agent.snapshot().payload, deliveries) : {};
          if (!dispatched) await this.request({ action: 'presence', ...native, teamId: team.id, memberId: member.id, activity: busy ? 'busy' : 'idle', ...(interaction ? { interaction } : {}), ...(stepForMs === undefined ? {} : { stepForMs }), ...(turnForMs === undefined ? {} : { turnForMs }) });
        } catch { /* Pending records remain durable; next poll retries reads and receipts, never uncertain effects. */ }
      }
      for (const batch of updates.values()) {
        try { await this.dispatch(batch.items.sort((a, b) => byRank(a.message, b.message)), batch.lease, batch.target); }
        catch { /* Receipts stay durable; the next poll settles them and retries what was never sent. */ }
      }
      for (const [id, held] of this.leases) if (!retained.has(id)) this.release(id, held);
    } finally {
      this.ticking = false;
      if (this.tickAgain) { this.tickAgain = false; void this.tick().catch(() => undefined); }
    }
  }
  /**
   * Forgets the seats of tasks that finished and whose deliveries settled, and of tasks the Relay removed: a task's seats are never
   * used again, and every task would otherwise hold two of the Host's seats.
   */
  private async forgetFinishedTasks(listed: readonly Team[], unreadable: ReadonlySet<string>): Promise<void> {
    if (this.access.tasks?.() !== true) return;
    const settled = (team: Team, memberId: string) => !team.messages.some(message => message.to === memberId && (['queued', 'dispatching', 'unknown'].includes(message.status)
      || message.status === 'accepted' && !['started', 'handled'].includes(message.acceptance ?? '')));
    const forgotten = new Set<LocalSeat>(), cancelled = new Set<LocalSeat>(), now = Date.now();
    for (const record of this.records) {
      if (record.pendingUsageId || record.heldReports?.length || record.reports?.length || this.unsaved.has(record) || this.invalidUsage.has(record)) continue;
      if (record.seat.inbox && Object.values(record.receipts).some(receipt => receipt.routine?.terminal)) continue;
      // A retired inbox disappears from polls after the last claim settles. Keep its evidence until then.
      if (record.seat.inbox && Object.values(record.receipts).some(receipt => receipt.status === 'accepted' && !['started', 'handled'].includes(receipt.acceptance ?? ''))) continue;
      if (!(record.seat.task || record.seat.ask || record.seat.inbox) || record.creation === 'dispatching' || Object.values(record.receipts).some(receipt => receipt.status === 'dispatching' || receipt.status === 'unknown')) continue;
      const team = listed.find(item => item.id === record.seat.teamId);
      if (team) {
        this.missingTasks.delete(team.id);
        if (team.task?.state === 'ended' && record.seat.member.role === 'leader') cancelled.add(record);
        // An answer session stays while the Relay lists it; a retired one is no longer listed.
        if (record.seat.task && team.task?.state === 'ended' && settled(team, record.seat.member.id)) forgotten.add(record);
        continue;
      }
      // A team the Relay lists that this Controller cannot read is still there: its seats wait for a Controller that reads it.
      if (unreadable.has(record.seat.teamId)) continue;
      // A Team just created can be missing from a poll answered before its seats were committed; only a long absence means the Relay removed it.
      const since = this.missingTasks.get(record.seat.teamId) ?? now;
      this.missingTasks.set(record.seat.teamId, since);
      if (record.creation !== 'ready' || now - since >= TASK_MISSING_FORGET_MS) forgotten.add(record);
    }
    if (!forgotten.size) return;
    for (const record of forgotten) {
      const key = `${record.seat.teamId}:${record.seat.member.id}`, held = this.leases.get(key);
      if (held) {
        // The goal the CLI kept for it goes with the sub-session.
        if (record.goalApplied?.objective) await held.lease.agent.setGoal?.({ kind: 'clear' }).catch(() => undefined);
        // A stopped task's worker stops its running turn before its runtime is let go.
        if (cancelled.has(record) && !idle(held.lease)) await this.access.execute(held.lease.agent, { operationId: operationId(`task-cancel:${record.seat.teamId}`), kind: 'cancel', parameters: null, maximumResultBytes: 4096 },
          { dispatch: async () => { await held.lease.agent.cancel?.(); } }).catch(() => undefined);
        this.release(key, held);
      }
      // A task's seat this Host created for it (a sub-session, a work triage, a self-review) is never used again: its runtime ends now rather than
      // idling out, so a finished run leaves no process. A seat bound to a session that existed before (a bot's main session, `bindWorker`)
      // has no creation time here and is left to the residency rules: the bot and the person still use it. A run stopped at its deadline already ended it.
      if (record.seat.task && record.seat.member.role === 'leader' && record.createdAt !== undefined && !record.overran) await this.endRuntime(record);
      // A worktree task's changes went to its owner as a patch with the report.
      await this.removeSeatWorktree(record);
    }
    for (const record of forgotten) { this.warned.delete(record); this.retryAt.delete(record); }
    this.records = this.records.filter(item => !forgotten.has(item));
    for (const id of [...this.missingTasks.keys()]) if (!this.records.some(item => item.seat.teamId === id)) this.missingTasks.delete(id);
    await this.save();
  }
  private async reconcileRestoreHolds(record: LocalSeat, messages: TeamMessage[]): Promise<void> {
    // A restored Relay may cancel an old queue entry while this Host still holds its later receipt.
    // Settlement needs no lease. A refusal on one ID must not stall other messages on this seat.
    for (const message of messages) {
      if (message.status !== 'canceled' || message.error !== RESTORE_DELIVERY_HOLD || message.to !== record.seat.member.id) continue;
      if (record.claims?.[message.id] !== undefined) {
        delete record.claims[message.id];
        if (!Object.keys(record.claims).length) delete record.claims;
        await this.save();
      }
      const receipt = record.receipts[message.id];
      if (receipt?.status === 'unknown' && receipt.resolvedTarget &&
          (!message.resolvedTarget || nativeSessionRefKey(message.resolvedTarget) === nativeSessionRefKey(receipt.resolvedTarget))) {
        this.restoredEffects.add(receipt);
      }
      if (!receipt?.resolvedTarget || !(receipt.status === 'rejected' ||
          receipt.status === 'accepted' && ['started', 'handled'].includes(receipt.acceptance ?? ''))) continue;
      await this.settle(record.seat.teamId, message.to, message.id, receipt).catch(() => undefined);
    }
  }
  private async reconcileReceipts(record: LocalSeat, team?: Team): Promise<void> {
    if (team) await this.reconcileRestoreHolds(record, team.messages);
    const pending = Object.entries(record.receipts).filter(([id, receipt]) => !team?.messages.some(message => message.id === id)
      && (['dispatching', 'unknown'].includes(receipt.status) || receipt.status === 'accepted' && !['started', 'handled'].includes(receipt.acceptance ?? '')));
    // A full poll prioritizes live inputs. Check the read endpoint for any displaced cancellation evidence.
    const overflow = team?.messages.length === 200 && (Object.keys(record.receipts).length || Object.keys(record.claims ?? {}).length);
    if (!pending.length && !overflow) return;
    const value = await this.request({ action: 'read', teamId: record.seat.teamId, memberId: record.seat.member.id }) as Team & { receipts?: unknown[] };
    if (!value || typeof value !== 'object') return;
    const { receipts, ...listed } = value, publicTeam = readTeam(listed);
    if (!Array.isArray(receipts) || !publicTeam || publicTeam.id !== record.seat.teamId) return;
    if (overflow && team) {
      const shown = new Set(team.messages.map(row => row.id));
      const holds = receipts.flatMap(row => {
        if (!row || typeof row !== 'object' || !('status' in row) || row.status !== 'canceled') return [];
        if (!('id' in row) || typeof row.id !== 'string' || shown.has(row.id) ||
            !record.receipts[row.id] && record.claims?.[row.id] === undefined) return [];
        return readTeam({ ...publicTeam, messages: [{ ...row, text: 'receipt' }] })?.messages ?? [];
      });
      await this.reconcileRestoreHolds(record, holds);
    }
    let changed = false;
    for (const [id, local] of pending) {
      const receipt = receipts.find(row => row && typeof row === 'object' && 'id' in row && row.id === id) as TeamMessage | undefined;
      if (!receipt || receipt.to !== record.seat.member.id || !readTeam({ ...publicTeam, messages: [{ ...receipt, text: 'receipt' }] })
        || !(receipt.status === 'rejected' || receipt.status === 'accepted' && ['started', 'handled'].includes(receipt.acceptance ?? ''))
        || receipt.resolvedTarget && local.resolvedTarget && nativeSessionRefKey(receipt.resolvedTarget) !== nativeSessionRefKey(local.resolvedTarget)) continue;
      local.status = receipt.status; local.acceptance = receipt.acceptance; local.error = receipt.error; changed = true;
    }
    if (changed) await this.save();
  }
  /** A claim stops waiting once its message has a receipt or is no longer queued or claimed on the Relay. */
  private async pruneClaims(record: LocalSeat, team: Team): Promise<void> {
    if (!record.claims) return;
    const open = new Set(team.messages.filter(item => item.to === record.seat.member.id && (item.status === 'queued' || item.status === 'dispatching')).map(item => item.id));
    const done = Object.keys(record.claims).filter(id => !open.has(id) || record.receipts[id]);
    if (!done.length) return;
    for (const id of done) delete record.claims[id];
    if (!Object.keys(record.claims).length) delete record.claims;
    await this.save();
  }
  /** A message this Host claimed and never sent is reported undelivered, so its sender can send it again. */
  private async settleUnsent(record: LocalSeat, teamId: string, memberId: string, message: TeamMessage, error: string): Promise<void> {
    await this.settle(teamId, memberId, message.id, { status: 'rejected', ...(message.resolvedTarget ? { resolvedTarget: message.resolvedTarget } : {}), error });
    if (record.claims) { delete record.claims[message.id]; if (!Object.keys(record.claims).length) delete record.claims; await this.save(); }
  }
  private settle(teamId: string, memberId: string, messageId: string, receipt: {status:string;error?:string;acceptance?:AgentInputAcceptance['disposition'];resolvedTarget?:NativeSessionRef}) {
    return this.request({ action: 'settle', teamId, memberId, messageId, outcome: receipt.status as 'accepted'|'rejected'|'unknown', ...(receipt.resolvedTarget ? {resolvedTarget:receipt.resolvedTarget} : {}), ...(receipt.acceptance && receipt.acceptance !== 'unknown' ? {acceptance:receipt.acceptance} : {}), ...(receipt.error ? {error:receipt.error} : {}) });
  }
  /**
   * Delivers one input to a session: one message, or several task updates of one main session joined. Each message is claimed and its
   * receipt made durable before the one native call; they settle together.
   */
  private async dispatch(items: Delivery[], lease: RemoteHostSessionLease, target: NativeSessionRef) {
    // A child may finish while other seats in this batch are being polled.
    items = items.filter(({ message, record }) => {
      const key = record.seat.inbox && nativeNoticeKey(message.text);
      return !key || nativeActivity(lease.agent.snapshot().payload, []).nativeRuns?.some(run => run.key === key);
    });
    if (!items.length || this.chainReports.blocked(target)) return;
    // Keep advisory steering separate so a late answer cannot reject the person's input with it.
    const ordinary = items.filter(item => !occupancyNotice(item));
    if (ordinary.length) items = ordinary;
    const advisory = ordinary.length === 0;
    const state = advisory ? lease.agent.snapshot().payload : undefined;
    const turn = state?.activeTurn?.turnId;
    if (state) {
      // A new turn can start between polls, before presence has retired the previous turn's notices.
      const expired = !turn || (turnLength(state) ?? Infinity) < 30_000;
      if (expired) {
        for (const { record, team, message } of items) {
          if (message.status === 'dispatching' && !nativeNoticeKey(message.text))
            await this.settleUnsent(record, team.id, message.to, message, 'The main turn ended before its notice arrived.');
        }
        items = items.filter(item => nativeNoticeKey(item.message.text));
      }
      if (!items.length || lease.agent.isAnswering?.()) return;
    }
    if (items.some(({ record }) => this.needsUsage(record) || this.unsaved.has(record))) return;
    const first = items[0]!, seat = first.record.seat;
    // Tasks, links, rooms and inboxes deliver between turns: steering races a turn that is ending, and their work does not need it. Input
    // the Relay marks steer (a mission its chief set) joins a running turn where the agent takes input mid-turn. The Relay frames what a bot reads.
    const delivery = availableDelivery(lease, items.every(item => item.message.steer === true), false);
    if (!delivery || this.closed || !this.access.available()) return;
    this.access.sessionRouting.assertCurrent(this.anchor(seat), target);
    const receipts: Array<{ item: Delivery; receipt: LocalSeat['receipts'][string] }> = [];
    const check = () => {
      // A reply may start during a claim, receipt write or serialized native operation.
      if (advisory && (lease.agent.isAnswering?.() || lease.agent.snapshot().payload.activeTurn?.turnId !== turn))
        throw new AgentOperationRejectedError('team_not_ready', 'The occupancy notice no longer applies.');
      for (const { record } of items) {
        if (this.chainReports.blocked(target) || this.needsUsage(record) || this.unsaved.has(record)) throw new AgentOperationRejectedError('team_not_ready', 'Worker usage verification pending.');
        try { this.access.sessionRouting.assertCurrent(this.anchor(record.seat), target); }
        catch (error) { throw new AgentOperationRejectedError('team_recipient_unavailable', errorText(error)); }
      }
      if (this.closed || !this.access.available() || !deliveryAllowed(lease, delivery)) throw new AgentOperationRejectedError('team_not_ready', 'Team session is not ready for this input delivery.');
    };
    const settleAll = () => Promise.all(receipts.map(({ item, receipt }) => this.settle(item.team.id, item.record.seat.member.id, item.message.id, receipt)));
    try {
      // Succession must not prepare between the claims and their durable receipts, which then take over as the fence.
      const recipient = nativeSessionRefKey(target);
      this.claiming.set(recipient, (this.claiming.get(recipient) ?? 0) + 1);
      try {
        for (const item of items) {
          // A message that cannot be claimed now stays queued for a later poll; the ones claimed are still delivered.
          const inputId = items.length === 1 && item.record.seat.inbox && item.message.routineTurn && item.message.chain && target.providerId === 'codex' &&
            parseTaskInputs(item.message.text)?.[0]?.kind === 'routine' ? randomUUID() : undefined;
          let claim: TeamMessage & { routineInputId?: string };
          // The claim is noted before it is sent, so an answer that never comes (a timeout, a dropped uplink, a restart) leads to claiming it again,
          // never to an unknown delivery. The Relay answers a repeated claim of the same recipient with the claim it made.
          const reclaim = item.message.status === 'dispatching';
          if (!reclaim) { (item.record.claims ??= {})[item.message.id] = Date.now(); await this.save(); }
          try { claim = await this.request({ action: 'claim', ...(inputId ? { routineInputId: inputId } : {}), teamId: item.team.id, memberId: item.record.seat.member.id, messageId: item.message.id, expectedNativeSessionId: target.nativeSessionId }) as TeamMessage; }
          catch (error) {
            // A Relay without claim recovery explicitly refuses a repeated claim. A maintenance hold or
            // temporary refusal leaves the original claim pending until that same recipient can resume.
            if (error instanceof TeamRequestRefused) {
              if (reclaim) {
                if (error.message === 'Message is already claimed.' || error.message === 'Team recipient moved or does not match the claim.') {
                  await this.settleUnsent(item.record, item.team.id, item.record.seat.member.id, item.message, 'The message was not delivered; send it again if it is still needed.').catch(() => undefined);
                }
              }
              else if (item.record.claims) { delete item.record.claims[item.message.id]; if (!Object.keys(item.record.claims).length) delete item.record.claims; await this.save(); }
            }
            if (items.length === 1) throw error; continue;
          }
          if (!claim || !isNativeSessionRef(claim.resolvedTarget) || nativeSessionRefKey(claim.resolvedTarget) !== nativeSessionRefKey(target)) continue;
          if (claim.status !== 'dispatching' || claim.id !== item.message.id || claim.to !== item.record.seat.member.id || claim.from !== item.message.from ||
              claim.createdAt !== item.message.createdAt || claim.chain !== item.message.chain || claim.steer !== item.message.steer ||
              typeof claim.text !== 'string' || !claim.text.length || claim.text.length > 16000) {
            await this.settleUnsent(item.record, item.team.id, item.record.seat.member.id, { ...item.message, resolvedTarget: target },
              'Claim evidence did not match this delivery.').catch(() => undefined);
            continue;
          }
          // A poll can predate recovery. Both the durable receipt and the native operation use the claim.
          const routine = inputId && claim.routineInputId && item.message.chain ? { inputId: claim.routineInputId, chain: item.message.chain } : undefined;
          const receipt = { ...(routine ? { routine } : {}), text: claim.text, status: 'dispatching' as const, resolvedTarget: structuredClone(claim.resolvedTarget) };
          item.record.receipts[item.message.id] = receipt; receipts.push({ item, receipt });
          if (item.record.claims) { delete item.record.claims[item.message.id]; if (!Object.keys(item.record.claims).length) delete item.record.claims; }
          await this.save();
        }
      } finally {
        const remaining = (this.claiming.get(recipient) ?? 1) - 1;
        if (remaining > 0) this.claiming.set(recipient, remaining); else this.claiming.delete(recipient);
      }
      if (!receipts.length) return;
      const text = receipts.length === 1 ? receipts[0]!.receipt.text : joinTaskInputs(receipts.map(({ receipt }) => receipt.text));
      const onAcceptance = (acceptance: AgentInputAcceptance) => {
        if (!receipts.length || !['started','queued','handled'].includes(acceptance.disposition) || this.closed) return;
        for (const { receipt } of receipts) {
          if (receipt.acceptance !== 'started' && receipt.acceptance !== 'handled') receipt.acceptance = acceptance.disposition;
          receipt.status = 'accepted'; delete receipt.error;
        }
        void this.save().then(settleAll).catch(() => {});
      };
      // Stopping the recipient removed this input before it ran; report it undelivered so the sender can resend.
      const onWithdrawn = () => {
        if (this.closed) return;
        let changed = false;
        for (const { receipt } of receipts) {
          if (receipt.acceptance === 'started' || receipt.acceptance === 'handled') continue;
          receipt.status = 'rejected'; delete receipt.acceptance; receipt.error = 'The recipient was stopped before this message ran. Send it again if it is still needed.'; changed = true;
        }
        if (changed) void this.save().then(settleAll).catch(() => {});
      };
      const identity = receipts.length === 1 ? receipts[0]!.item.message.id : receipts.map(({ item }) => item.message.id).sort().join(':');
      const result = await this.access.execute(lease.agent, { operationId: operationId(identity), kind: 'send_message', parameters: { text, delivery }, maximumResultBytes: 4096 }, {
        beforeDispatch: check,
        dispatch: async () => {
          check();
          const inputId = receipts[0]?.receipt.routine?.inputId;
          return lease.agent.sendMessage(text, { delivery, onAcceptance, onWithdrawn, ...(inputId ? { inputId } : {}) });
        },
      });
      if (result && typeof result === 'object' && 'disposition' in result && ['started','queued','handled'].includes(String(result.disposition))) onAcceptance(result as AgentInputAcceptance);
      // A fulfilled SDK operation confirms acceptance without inventing a native disposition.
      for (const { receipt } of receipts) if (receipt.status === 'dispatching') receipt.status = 'accepted';
    } catch (error) {
      if (!receipts.length) return;
      for (const { receipt } of receipts) {
        if (receipt.status !== 'accepted') receipt.status = error instanceof AgentOperationRejectedError || error instanceof OperationCacheError && !['operation_outcome_unknown', 'native_file_limit'].includes(error.code) ? 'rejected' : 'unknown';
        receipt.error = errorText(error);
      }
    }
    if (receipts.length) { await this.save(); await settleAll(); }
  }
  /** The person stopped what this seat's session works on: a running turn stops, once for each stop the Relay records. */
  /**
   * Makes the goal of a sub-session's session what the Relay asks. A loop goal is the Relay's own: it shows as the session's goal. A goal the
   * CLI keeps (Codex) is set, paused, resumed or cleared there, once for each revision the Relay made; a CLI that cannot is reported to the Relay.
   */
  private async syncGoal(record: LocalSeat, team: Team, lease: RemoteHostSessionLease): Promise<void> {
    const goal = team.task?.goal, revision = team.task?.goalRevision;
    if (this.needsUsage(record) || this.unsaved.has(record)) return;
    if (goal?.mechanism !== 'native') lease.agent.setGoalOverlay?.(goal ? loopGoalOf(goal) : undefined);
    else lease.agent.setGoalOverlay?.(undefined);
    if (revision === undefined || record.goalApplied?.revision === revision || !lease.agent.setGoal) return;
    const desired = goal?.mechanism === 'native' ? { objective: goal.objective, want: goal.want, ...(goal.tokenBudget !== undefined ? { tokenBudget: goal.tokenBudget } : {}) } : undefined;
    const before = record.goalApplied, steps: AgentGoalRequest[] = [];
    if (!desired) { if (before?.objective) steps.push({ kind: 'clear' }); }
    else {
      if (before?.objective !== desired.objective || before.tokenBudget !== desired.tokenBudget) steps.push({ kind: 'set', objective: desired.objective, ...(desired.tokenBudget !== undefined ? { tokenBudget: desired.tokenBudget } : {}) });
      if (desired.want === 'paused' && (before?.want !== 'paused' || steps.length)) steps.push({ kind: 'pause' });
      else if (desired.want === 'active' && before?.want === 'paused') steps.push({ kind: 'resume' });
    }
    try { for (const step of steps) await lease.agent.setGoal(step); }
    catch (error) {
      record.goalApplied = { revision }; await this.save();
      await this.request({ action: 'sub_goal_failed', teamId: team.id, memberId: record.seat.member.id, revision, reason: (error instanceof Error ? error.message : 'The agent could not take the goal.').slice(0, 1024) }).catch(() => undefined);
      return;
    }
    record.goalApplied = { revision, ...(desired ?? {}) }; await this.save();
  }
  /**
   * The first look of this run at a sub-session an earlier run kept (sub-session results R8). Stopping or updating the Controller ends every CLI of that
   * run with its turn and background work (native process lifecycle L13), so what the Relay still holds as running of it is gone: once the session is open
   * and idle here, before anything is delivered to it, the Relay is told, and it tells the session and its bot. A turn running here (a runtime that
   * survives a restart, such as the managed OpenCode server's) reports its own end. A failed report is retried on the next poll before any delivery.
   */
  private async confirmRestart(key: string, team: Team, memberId: string, lease: RemoteHostSessionLease): Promise<void> {
    const item = team.task, state = lease.agent.snapshot().payload;
    if (!item || item.state === 'ended' || state.activeTurn !== null) { this.unconfirmed.delete(key); return; }
    if (!idle(lease)) return;
    if (item.background || item.state === 'working' || item.waiting?.reason === 'interaction') await this.request({ action: 'sub_restarted', teamId: team.id, memberId, at: this.startedAt });
    this.unconfirmed.delete(key);
  }
  private async interrupt(record: LocalSeat, at: number): Promise<void> {
    const target = this.access.sessionRouting.resolve(this.anchor(record.seat)).target;
    const held = [...this.leases.values()].find(item => nativeSessionRefKey(item.target) === nativeSessionRefKey(target));
    const lease = held?.lease ?? await this.access.acquire(target.providerId, target.nativeSessionId);
    try {
      if (!idle(lease)) await this.access.execute(lease.agent, { operationId: operationId(`chain-stop:${record.seat.teamId}:${record.seat.member.id}:${at}`), kind: 'cancel', parameters: null, maximumResultBytes: 4096 },
        { dispatch: async () => { await lease.agent.cancel?.(); } });
    } finally { if (!held) lease.release(); }
    record.interrupted = at; await this.save();
  }
  /**
   * Stop everything for one seat (coordination gaps design 1): its running turn, unless the bot stopped itself, then the background work of its session,
   * once per stop; the Relay is told what was stopped. A session that is not open now has no turn and no background work to stop.
   */
  private async stopAll(record: LocalSeat, teamId: string, memberId: string, stop: { at: number; turn: boolean }): Promise<void> {
    const target = this.access.sessionRouting.resolve(this.anchor(record.seat)).target;
    const held = [...this.leases.values()].find(item => nativeSessionRefKey(item.target) === nativeSessionRefKey(target));
    let turn = false, tasks = 0;
    if (held) {
      const lease = held.lease;
      // A turn the agent cannot stop still lets its background work stop, and the Relay is told what was stopped.
      if (stop.turn && !idle(lease)) {
        try {
          await this.access.execute(lease.agent, { operationId: operationId(`stop-all:${teamId}:${memberId}:${stop.at}`), kind: 'cancel', parameters: null, maximumResultBytes: 4096 },
            { dispatch: async () => { await lease.agent.cancel?.(); } });
          turn = true;
        } catch { /* Reported as not stopped. */ }
      }
      tasks = (await lease.agent.stopBackground?.().catch(() => undefined))?.tasks ?? 0;
    }
    record.stoppedAll = stop.at; await this.save();
    await this.request({ action: 'stop_report', teamId, memberId, at: stop.at, turn, tasks }).catch(() => undefined);
  }
  /** Whether a session is a one-shot run's (a work triage or a self-review), for the Host's process registry. */
  oneShot(providerId: string, nativeSessionId: string): 'triage' | 'review' | undefined {
    const task = this.records.find(record => record.seat.member.providerId === providerId && record.seat.member.nativeSessionId === nativeSessionId && record.seat.member.role === 'leader')?.seat.task;
    return task?.triage ? 'triage' : task?.review ? 'review' : undefined;
  }
  private async endRuntime(record: LocalSeat): Promise<void> {
    const { providerId, nativeSessionId } = record.seat.member;
    if (nativeSessionId) await this.access.releaseNow?.(providerId, nativeSessionId).catch(() => undefined);
  }
  /** One-shot runs (a work triage, a self-review) past their deadline: the turn is stopped and the runtime ended, once. */
  private async stopOverrunning(listed: readonly Team[]): Promise<void> {
    const now = Date.now();
    for (const record of this.records) {
      const task = record.seat.task, kind = task?.triage ? 'triage' : task?.review ? 'review' : undefined;
      if (this.needsUsage(record) || this.unsaved.has(record)) continue;
      if (!kind || record.overran || record.creation !== 'ready' || record.seat.member.role !== 'leader' || record.createdAt === undefined || now - record.createdAt < ONE_SHOT_DEADLINE_MS[kind]) continue;
      if (listed.find(team => team.id === record.seat.teamId)?.task?.state === 'ended') continue;
      record.overran = true;
      const key = `${record.seat.teamId}:${record.seat.member.id}`, held = this.leases.get(key);
      if (held) {
        await this.access.execute(held.lease.agent, { operationId: operationId(`one-shot-deadline:${record.seat.teamId}`), kind: 'cancel', parameters: null, maximumResultBytes: 4096 },
          { dispatch: async () => { await held.lease.agent.cancel?.(); } }).catch(() => undefined);
        this.release(key, held);
      }
      await this.endRuntime(record);
      await this.save();
      // The stopped turn may never report its end once its runtime is gone: the Relay is told here, so the run and its sub-session end rather than stay working.
      await this.reportTurn({ action: 'sub_turn_end', teamId: record.seat.teamId, memberId: record.seat.member.id, outcome: 'interrupted', text: `The ${kind} passed its deadline and was stopped.` }).catch(() => undefined);
    }
  }
  private release(key: string, held: { lease: RemoteHostSessionLease; unsubscribe?: () => void }) { held.unsubscribe?.(); held.lease.release(); this.leases.delete(key); }
  /** What the person writes to a task's worker directly reaches its owner too; the Relay's own framed inputs do not. */
  private observeWorkerInput(record: LocalSeat, event: AgentManagerEvent): void {
    if (event.type !== 'agent_stream' || event.delivery === 'history' || event.event.type !== 'timeline' || event.event.item.type !== 'user_message') return;
    const item = event.event.item, text = item.text.trim();
    if (!text || item.withdrawn || parseTaskInputs(text)) return;
    const id = item.messageId ?? item.clientMessageId ?? createHash('sha256').update(text).digest('hex').slice(0, 64);
    void this.request({ action: 'sub_told', teamId: record.seat.teamId, memberId: record.seat.member.id, operationId: id,
      text: text.length > TASK_TOLD_LIMIT ? `${text.slice(0, TASK_TOLD_LIMIT - 1)}…` : text }).catch(() => undefined);
  }
  async close() { this.closed = true; clearInterval(this.timer); for (const held of this.leases.values()) { held.unsubscribe?.(); held.lease.release(); } this.leases.clear(); await this.chainReports.close(); await this.persistence; }
}
