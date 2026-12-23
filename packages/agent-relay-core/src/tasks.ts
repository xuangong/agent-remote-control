import { createHash, randomUUID } from 'node:crypto';
import { isUsageVerificationStep, routineSilent, parseTaskInput, goalView, itemTagText, subGoalText, nativeSessionRefKey, SUB_SESSION_LIVE_LIMIT, taskBriefText, taskResultText, taskSenderName, taskUpdateText, taskView, routineRunChain, TASK_SUMMARY_LIMIT, TASK_TOLD_LIMIT, type Team, type TeamMessage,
  type TeamHostCall, type TeamMember, type TeamTask, type TaskGoalAsk, type TaskGoalReport, type TaskGoalView, type TaskOutcome, type TaskView } from '@orchardworks/agent-remote-protocol';
import { ACCOUNT_TEAM_LIMIT, assertTeamQueueCapacity, type SavedTeam } from './team-delivery.js';
import { plain } from './drafts.js';
import { pruneCoordination } from './coordination-retention.js';
import type { TeamBrokerPorts, TurnLedgers } from './teams.js';
import { newGoal, reportGoal, settleGoalTurn, type GoalTurn } from './sub-goal.js';

/** What the Team broker lends sub-sessions. */
export interface TaskBrokerPorts {
  ports: TeamBrokerPorts;
  change: TeamBrokerPorts['change'];
  provision(teamId: string, memberId: string): Promise<Team>;
}
/** The Host facts sub-sessions depend on. */
export interface TaskPorts {
  /** The Host runs sub-sessions; others never see them. */
  capable(hostId: string): boolean;
  /** Throws unless the Host runs sub-sessions. */
  assertHost(hostId: string): void;
  /** The provider's adapter declared goals a program may set (`sessionGoals` with the automatic origin), as the Host registered it; absent means none. */
  nativeGoals?(hostId: string, providerId: string): boolean;
  /** The provider's adapter declared that it keeps a session read-only (`sessionAccess.readOnly`), as the Host registered it: a self-review needs it. */
  readOnly?(hostId: string, providerId: string): boolean;
}
type CreateCall = Extract<TeamHostCall, { action: 'create_sub_session' }>;
type SendCall = Extract<TeamHostCall, { action: 'send_to_sub_session' }>;
type StatusCall = Extract<TeamHostCall, { action: 'get_sub_session_status' }>;
type StopCall = Extract<TeamHostCall, { action: 'stop_sub_session' }>;
type TellCall = Extract<TeamHostCall, { action: 'sub_told' }>;
/** What a sub-session's call is made by: the session itself, naming its Team and seat. */
type Worker = { teamId: string; memberId: string };

const fail = (message: string): never => { throw new Error(message); };
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const task = (team: Team): TeamTask => team.task ?? fail('Team is not a sub-session.');
const owner = (team: Team): TeamMember => team.members[1] ?? fail('Sub-session has no owner.');
/** A sub-session that is not ended can still be given work. */
const live = (state: TeamTask['state']) => state !== 'ended';
const clip = (text: string) => text.length > TASK_TOLD_LIMIT ? `${text.slice(0, TASK_TOLD_LIMIT - 1)}…` : text;
// A newly assigned owner can dispatch work before it receives its first standing
// instructions. Every dispatch receipt must explain when the result can arrive.
export const OWNER_HANDOFF = 'When only delegated work remains, give a brief update and end this turn now. The full result starts your next turn automatically. Staying in this turn delays delivery. Do not sleep, poll status, read the session for progress or ask it to resend.';
const withoutResult = (outcome: TaskOutcome) => outcome === 'failed' ? 'The turn failed without a message.' : outcome === 'interrupted' ? 'The turn was interrupted.' : 'The turn ended without a summary.';
/** Whether more input is on its way to a member: queued or being delivered. An input already accepted was taken by the turn that just ended; a held acknowledgement is not input. */
const inbound = (team: Team, memberId: string) => team.messages.some(message => message.to === memberId
  && (message.status === 'queued' && !message.ack || message.status === 'dispatching'));
/** Queues an input; its id makes a repeated call queue it once. A person-started sub-session stays beside its conversation: nothing it says reaches its owner. */
/** Whether the message of this key was queued or delivered already: still among the messages, or kept as a receipt once settled. */
function sent(team: SavedTeam, key: unknown[]): boolean {
  const id = digest(key);
  return team.messages.some(message => message.id === id) || !!team.deliveryReceipts?.some(receipt => receipt.id === id);
}
/** Queues a message once per key: a key already queued or delivered (a receipt) queues nothing again. */
function enqueue(team: SavedTeam, from: TeamMember, to: TeamMember, key: unknown[], text: string, now: number, ack?: true): TeamMessage {
  const id = digest(key);
  if (team.task?.startedBy === 'person' && to.id === owner(team).id) return { id, from: from.id, to: to.id, text, status: 'canceled' as const, createdAt: now };
  const existing = team.messages.find(message => message.id === id);
  if (existing) return existing;
  const receipt = team.deliveryReceipts?.find(item => item.id === id);
  if (receipt) return { id, from: receipt.from, to: receipt.to, text, status: receipt.status, createdAt: receipt.createdAt };
  const message = { id, from: from.id, to: to.id, text, status: 'queued' as const, createdAt: now, ...(ack ? { ack } : {}) };
  assertTeamQueueCapacity(team, message);
  team.messages.push(message);
  return message;
}
function touch(team: SavedTeam, item: TeamTask, now: number) { item.updatedAt = now; team.revision++; team.updatedAt = now; }
function wait(team: SavedTeam, item: TeamTask, reason: NonNullable<TeamTask['waiting']>['reason'], text: string, now: number) {
  item.state = 'needs_input'; item.waiting = { reason, text: clip(text), since: now }; touch(team, item, now);
}
/** The session continues: what it waited for arrived, or new work did. A pending native interaction still waits for the person. */
function resume(team: SavedTeam, item: TeamTask, now: number) {
  if (item.waiting?.reason === 'interaction') return;
  item.state = 'working'; delete item.waiting; touch(team, item, now);
}
/** The goal the CLI keeps changed, so the Controller must apply it again. */
function bump(item: TeamTask) { item.goalRevision = (item.goalRevision ?? 0) + 1; }
/** The words of a goal's outcome that its bot reads with the result. */
const goalLine = (goal: NonNullable<TeamTask['goal']>) => `Goal ${goal.status.replace('_', ' ')}${goal.lastReason ? `: ${goal.lastReason}` : ''} (${goal.iterations} turn${goal.iterations === 1 ? '' : 's'}, ${goal.tokensUsed} tokens).`;
/** Ends a sub-session; what was still on its way to it is withdrawn and its running turn is asked to stop. */
function end(team: SavedTeam, item: TeamTask, by: NonNullable<TeamTask['endedBy']>, now: number) {
  const worker = team.members[0]!;
  for (const message of team.messages) if (message.to === worker.id && message.status === 'queued') message.status = 'canceled';
  // A pending approval's notice that the bot has not been given goes with the sub-session.
  const unsettled = item.waiting?.reason === 'interaction' ? team.messages.find(message => message.id === approvalNoticeId(team, item.waiting!.since) && message.status === 'queued') : undefined;
  if (unsettled) unsettled.status = 'canceled';
  withdrawNotices(team);
  worker.interrupt = now;
  if (item.goal?.status === 'active') { item.goal.status = 'paused'; item.goal.want = 'paused'; item.goal.lastReason = 'The sub-session was stopped.'; item.goal.updatedAt = now; if (item.goal.mechanism === 'native') bump(item); }
  item.state = 'ended'; item.endedBy = by; delete item.waiting; delete item.currentStep; delete team.subSessionApprovals; delete team.delegationWake; delete team.rejectedWork; touch(team, item, now);
}

/**
 * How long a sub-session's pending approval is kept from its bot. Many requests clear on their own within moments (the worktree folder rule
 * approves them), so the bot hears only of one that is still pending after this window.
 */
export const APPROVAL_SETTLE_MS = 10_000;
/** The notice that tells the bot of a pending approval: its id follows from when the sub-session started waiting. */
const approvalNoticeId = (team: Team, since: number) => digest(['sub-interaction', team.id, since]);
/**
 * What a Host is given of a sub-session: the notice of a pending approval waits out `APPROVAL_SETTLE_MS`, so a request that clears on its
 * own never reaches the bot. Any other team is given as it is.
 */
export function withoutUnsettledApproval(team: SavedTeam, now: number): SavedTeam {
  const waiting = team.task?.waiting;
  if (waiting?.reason !== 'interaction' || now - waiting.since >= APPROVAL_SETTLE_MS) return team;
  const id = approvalNoticeId(team, waiting.since);
  return team.messages.some(message => message.id === id && message.status === 'queued') ? { ...team, messages: team.messages.filter(message => message.id !== id) } : team;
}
/**
 * A pending approval cleared. A notice the bot has not been given is withdrawn; one it was given (a delivered one is compacted away) is followed by its resolution, which waits for
 * the bot's next input so it starts no turn of its own.
 */
function approvalCleared(team: SavedTeam, self: TeamMember, item: TeamTask, waiting: NonNullable<TeamTask['waiting']>, now: number) {
  const notice = team.messages.find(message => message.id === approvalNoticeId(team, waiting.since));
  if (notice?.status === 'canceled') return;
  if (notice?.status === 'queued') { notice.status = 'canceled'; return; }
  enqueue(team, self, owner(team), ['sub-interaction-resolved', team.id, waiting.since], taskUpdateText({ taskId: team.id, kind: 'resolved', label: item.title,
    body: `It no longer waits on: ${waiting.text}` }), now, true);
}

/** A sub-session's presence: a pending interaction waits for the person, and the person typing into an idle one makes it work. */
export function taskPresence(team: SavedTeam, self: TeamMember, _before: TeamMember['activity'], interaction: string | undefined, now: number): void {
  const item = team.task;
  if (!item || self.role !== 'leader' || team.status !== 'active' || !live(item.state)) return;
  // The Controller skips worker presence while usage is fenced. A fresh poll releases only its reserved step.
  if (isUsageVerificationStep(item.currentStep)) {
    delete item.currentStep;
    touch(team, item, now);
  }
  if (interaction && item.state !== 'needs_input') {
    wait(team, item, 'interaction', interaction, now);
    enqueue(team, self, owner(team), ['sub-interaction', team.id, now], taskUpdateText({ taskId: team.id, kind: 'needs_you', label: item.title, body: interaction }), now);
    return;
  }
  if (!interaction && item.state === 'needs_input' && item.waiting?.reason === 'interaction') {
    approvalCleared(team, self, item, item.waiting, now);
    item.state = self.activity === 'busy' ? 'working' : 'idle'; delete item.waiting; touch(team, item, now); return;
  }
  if (self.activity === 'busy' && item.state === 'idle') { item.state = 'working'; touch(team, item, now); }
  // A turn ended after the latest work was sent and nothing waits: the session is idle, though its end was reported before the work's delivery settled.
  if (self.activity === 'idle' && item.state === 'working' && !inbound(team, self.id)
    && (item.result && item.result.at >= (item.lastWork?.at ?? 0) || !item.background && lastDelivery(team)?.status === 'rejected')) { item.state = 'idle'; touch(team, item, now); }
}
function lastDelivery(team: SavedTeam) {
  if (team.rejectedWork) return { id: team.rejectedWork, status: 'rejected' as const, acceptance: undefined };
  const at = team.task?.lastWork?.at;
  const matches = (message: Pick<TeamMessage, 'to' | 'createdAt'>) => message.to === team.members[0]?.id && message.createdAt === at;
  return team.messages.filter(matches).at(-1) ?? team.deliveryReceipts?.filter(matches).at(-1);
}

// A work request stays open until its result or definitive rejection reaches its owner.
// A notification alone does not change lastWork and cannot start a check.
export function delegation(team: SavedTeam) {
  const item = task(team), worker = team.members[0]!, work = item.lastWork;
  if (!work || item.waiting?.reason === 'interaction' || item.review || item.triage || item.quiet || routineRunChain(team)
    || item.startedBy === 'person' || item.state === 'ended' || team.status !== 'active') return;
  const delivery = lastDelivery(team);
  const result = !item.background && item.result && item.result.at >= work.at ? item.result : undefined;
  const notice = result ? digest(['sub-result', team.id, result.at])
    : delivery?.status === 'rejected' ? digest(['sub-rejected', team.id, delivery.id])
      : delivery?.status === 'unknown' ? digest(['sub-unknown', team.id, delivery.id]) : undefined;
  if (notice) {
    const status = (team.messages.find(m => m.id === notice) ?? team.deliveryReceipts?.find(m => m.id === notice))?.status;
    if (status === 'queued' || status === 'dispatching' || status === 'accepted') return;
    // Compaction eventually forgets both receipts. An idle completed assignment stays closed.
    if (!status && !delivery && result && item.state === 'idle') return;
  }
  if (item.state === 'idle' && !notice) return;
  return { id: team.id, name: item.title, work: work.title, at: work.at, activity: worker.activity, state: item.state,
    delivery: delivery?.status ?? 'unconfirmed', acceptance: delivery?.acceptance, result: result?.outcome,
    notice: notice ? 'owner receipt unconfirmed' : undefined, background: item.background?.tasks,
    step: item.currentStep?.slice(0, 160), updated: item.updatedAt };
}

function notifyRejected(team: SavedTeam, message: TeamMessage, now: number) {
  const item = task(team), worker = team.members[0]!;
  if (item.state === 'needs_input' && item.waiting?.reason === 'input_unknown' && message.createdAt === item.lastWork?.at) {
    delete item.waiting; item.state = 'working'; touch(team, item, now);
  }
  if (item.state === 'working' && worker.activity !== 'busy' && !item.background && !inbound(team, worker.id)
      && message.createdAt >= (item.lastWork?.at ?? 0)) {
    item.state = 'idle';
    touch(team, item, now);
  }
  if (item.review || item.triage || item.quiet || routineRunChain(team)) return;
  const work = message.createdAt === item.lastWork?.at ? item.lastWork.title : item.title;
  enqueue(team, worker, owner(team), ['sub-rejected', team.id, message.id], taskUpdateText({
    taskId: team.id, kind: 'failed', label: item.title,
    body: `Input "${work}" was rejected before it ran. ${message.error?.slice(0, 240) ?? ''} Check current work, then take over or resend with a new operation if still needed.`,
  }), now);
}

// Rejection proves this input did not run. An uncertain delivery needs a decision and must never be replayed automatically.
export function taskSettled(team: SavedTeam, message: TeamMessage, now: number): void {
  const item = team.task;
  if (!item || !live(item.state)) return;
  if (message.to !== team.members[0]?.id) {
    if (team.rejectedWork && message.id === digest(['sub-rejected', team.id, team.rejectedWork]) && message.status === 'accepted'
      && (message.acceptance === 'started' || message.acceptance === 'handled')) delete team.rejectedWork;
    return;
  }
  if (parseTaskInput(message.text)?.kind === 'item_changed') return;
  if (message.status === 'rejected') {
    if (message.createdAt === item.lastWork?.at) team.rejectedWork = message.id;
    notifyRejected(team, message, now);
    return;
  }
  if (message.status !== 'unknown') return;
  const worker = team.members[0]!;
  if (item.state === 'working' && worker.activity !== 'busy' && !item.background && !inbound(team, worker.id)) {
    item.state = 'idle'; touch(team, item, now);
  }
  enqueue(team, worker, owner(team), ['sub-unknown', team.id, message.id], taskUpdateText({ taskId: team.id, kind: 'message', label: item.title,
    body: 'Delivery is uncertain. Check read_sub_session and get_sub_session_status before deciding what to do. Do not resend while execution remains uncertain.' }), now);
}
/** The person ends a sub-session; its bot is told, unless the person started it themselves. */
export function taskAction(team: SavedTeam, now: number, by: 'person' | 'bot' | 'chain' | 'bot_retired' = 'person'): void {
  const item = task(team);
  if (!live(item.state)) return;
  const worker = team.members[0]!, main = owner(team);
  end(team, item, by, now);
  if (by === 'person') enqueue(team, worker, main, ['sub-ended', team.id], taskUpdateText({ taskId: team.id, kind: 'cancelled', label: item.title, body: 'The person ended this sub-session.' }), now);
}
/** The line naming the board item a sub-session works on, in the frames of its session and its bot; none without one. */
const tagOf = (team: Team, from: string): { tag: string } | Record<string, never> => team.task?.item ? { tag: itemTagText({ key: team.task.item.key, title: team.task.item.title, from }) } : {};
const sameKey = (resolve: TeamBrokerPorts['resolveSession'], hostId: string, providerId: string, nativeSessionId: string) => {
  try { return nativeSessionRefKey(resolve(hostId, providerId, nativeSessionId)); } catch { return undefined; }
};

export { quoteFrames } from '@orchardworks/agent-remote-protocol';
/** The session's first input. */
export const briefText = (team: Team, context?: string): string => { const item = task(team); return taskBriefText({ taskId: team.id, from: team.source.title, title: item.title, brief: item.brief, ...(context ? { context } : {}), ...(item.goal?.mechanism === 'loop' ? { goal: item.goal.objective } : {}), ...tagOf(team, team.source.title) }); };
// One milestone and one request for help per assignment. A newer, stronger signal
// supersedes a queued notice but never changes anything already claimed.
function withdrawNotices(team: SavedTeam, progressOnly = false) {
  for (const message of team.messages) {
    if (message.to !== owner(team).id || message.status !== 'queued') continue;
    const kind = parseTaskInput(message.text)?.kind;
    if (kind === 'progress' || !progressOnly && kind === 'blocked') message.status = 'canceled';
  }
}
/** The line a result starts with while background work runs. */
const backgroundLine = (tasks: number) => `${tasks === 1 ? '1 background task' : `${tasks} background tasks`} still running; the result follows when they end`;
const BACKGROUND_ENDED = 'Your background work has ended and no turn of yours took its result. Read what it produced and deliver your result now: report it with communicate_update (final_summary), as at the end of any piece of work.';
export const resultText = (team: Team): string => {
  const item = task(team), result = item.result ?? fail('The sub-session has no result.');
  return taskResultText({ taskId: team.id, outcome: result.outcome, title: item.title, summary: result.text, ...tagOf(team, item.title), ...(routineRunChain(team) ? { routine: true } : {}) });
};

export { taskView };

/** The sub-sessions whose owner seat holds the given session's role now. */
export function ownerTasks(teams: SavedTeam[], resolve: TeamBrokerPorts['resolveSession'], hostId: string, session: { providerId: string; nativeSessionId: string }): SavedTeam[] {
  const target = sameKey(resolve, hostId, session.providerId, session.nativeSessionId);
  if (!target) return [];
  return teams.filter(team => {
    if (!team.task) return false;
    const seat = owner(team);
    return seat.hostId === hostId && !!seat.nativeSessionId && sameKey(resolve, seat.hostId, seat.providerId, seat.nativeSessionId) === target;
  });
}
/**
 * The live sub-sessions a bot started itself: the ones its limit counts, never a person's own `/side`, never the Relay's own heartbeat check and never a
 * routine's run, which is one at a time per routine and ends with its turn.
 */
export const botLive = (teams: SavedTeam[]) => teams.filter(team => team.task && live(team.task.state) && team.task.startedBy !== 'person' && !team.task.triage && !team.task.quiet && !routineRunChain(team));

/** The loop's next input: one framed turn toward the goal, unless input is already on its way to the session. */
function startGoalTurn(team: SavedTeam, item: TeamTask, now: number) {
  const goal = item.goal!, worker = team.members[0]!;
  // A missing receipt cannot prove that the previous goal turn did not run.
  if (inbound(team, worker.id) || team.messages.some(message => message.to === worker.id && message.status === 'unknown')) return;
  enqueue(team, owner(team), worker, ['sub-goal', team.id, goal.startedAt, goal.iterations, now], taskUpdateText({ taskId: team.id, kind: 'goal', label: item.title,
    body: subGoalText({ objective: goal.objective, turn: goal.iterations + 1, ...(goal.lastReason ? { reason: goal.lastReason } : {}) }), ...tagOf(team, owner(team).name) }), now);
  delete team.delegationWake; delete team.rejectedWork;
  item.lastWork = { title: `Goal: ${goal.objective}`.slice(0, 120), at: now }; delete item.currentStep;
  resume(team, item, now);
}

/** Sub-session creation, work, status and results, on top of the Team broker. */
export class TaskGroups {
  constructor(private readonly broker: TaskBrokerPorts, private readonly ports: TaskPorts) {}
  capable(hostId: string): boolean { return this.ports.capable(hostId); }
  /** `where`: the session runs on another Host of the account, or in a folder chosen for it, instead of beside its owner. */
  async create(hostId: string, call: Omit<CreateCall, 'action' | 'trackedTaskKeys' | 'cause'> & { item?: TeamTask['item'] }, options: { startedBy?: 'person'; review?: true; triage?: true; quiet?: true; routine?: true; where?: { hostId: string; cwd?: string } } = {}): Promise<{ taskId: string; state: TaskView['state']; message: string }> {
    this.ports.assertHost(hostId);
    // Only the Relay starts a routine's run, which the bot's limit does not count.
    if (!options.routine !== !routineRunChain(call)) fail('Only a routine\'s run has a routine operation id.');
    const workerHost = options.where?.hostId ?? hostId, cwd = options.where?.cwd;
    this.ports.assertHost(workerHost);
    const providerId = call.provider ?? call.owner.providerId;
    this.broker.ports.assertHost(workerHost, providerId);
    if (call.workspace === 'worktree' && !call.commit) fail('A worktree sub-session needs the commit it starts from.');
    const resolve = this.broker.ports.resolveSession;
    if (!sameKey(resolve, hostId, call.owner.providerId, call.owner.nativeSessionId)) fail('The owner session is not on this Host.');
    const created = await this.broker.change(teams => {
      const now = this.broker.ports.now();
      const existing = teams.find(team => team.operationId === call.operationId);
      if (existing) {
        const item = existing.task, seat = existing.task && owner(existing);
        const worker = existing.members[0];
        if (!item || seat?.nativeSessionId !== call.owner.nativeSessionId || seat.hostId !== hostId || item.title !== call.name || item.brief !== call.prompt
          || (item.workspace ?? 'same') !== (call.workspace ?? 'same') || worker?.providerId !== providerId || worker.model !== call.model
          || worker.hostId !== workerHost || (cwd !== undefined && worker.cwd !== cwd)) fail('Sub-session identity has different input.');
        return existing;
      }
      if (options.startedBy !== 'person' && !options.triage && !options.quiet && !options.routine) {
        const mine = botLive(ownerTasks(plain(teams), resolve, hostId, call.owner));
        if (mine.length >= SUB_SESSION_LIVE_LIMIT) fail(`You already have ${mine.length} live sub-sessions; stop one you will not use again, or send it the work. Live now: ${mine.map(team => `${team.task!.title} (${team.task!.state})`).join(', ')}.`);
      }
      pruneCoordination(teams, 1);
      if (plain(teams).length >= ACCOUNT_TEAM_LIMIT) fail('Team capacity reached.');
      const worker: TeamMember = { id: randomUUID(), role: 'leader', hostId: workerHost, providerId, name: 'Sub-session', responsibility: call.name, ...(cwd ? { cwd } : {}),
        creation: 'reserved', activity: 'unknown', summary: '', updatedAt: now, ...(call.model ? { model: call.model } : {}),
        ...(call.workspace === 'read_only' ? { access: 'read_only' as const } : {}), ...(call.workspace === 'worktree' ? { workspace: { kind: 'worktree' as const, commit: call.commit! } } : {}) };
      const main: TeamMember = { id: randomUUID(), role: 'requester', hostId, providerId: call.owner.providerId, nativeSessionId: call.owner.nativeSessionId,
        name: taskSenderName(call.owner.title), responsibility: 'The session that owns this sub-session.', creation: 'reserved', activity: 'unknown', summary: '', updatedAt: now };
      const team: SavedTeam = { id: randomUUID(), operationId: call.operationId, revision: 1, title: call.name, status: 'active', members: [worker, main], messages: [],
        source: { hostId, providerId: call.owner.providerId, nativeSessionId: call.owner.nativeSessionId, title: taskSenderName(call.owner.title) },
        task: { title: call.name, brief: call.prompt, ...(call.fork ? { forkedFrom: { turns: call.fork.turns } } : {}), ...(call.workspace && call.workspace !== 'same' ? { workspace: call.workspace } : {}),
          ...(call.item ? { item: call.item } : {}), ...(options.startedBy ? { startedBy: options.startedBy } : {}), ...(options.review ? { review: true as const } : {}), ...(options.triage ? { triage: true as const } : {}), ...(options.quiet ? { quiet: true as const } : {}), state: 'working', lastWork: { title: call.name.slice(0, 120), at: now }, createdAt: now, updatedAt: now }, createdAt: now, updatedAt: now };
      if (call.goal) { team.task!.goal = newGoal(call.goal, this.ports.nativeGoals?.(workerHost, providerId) ? 'native' : 'loop', now); if (team.task!.goal.mechanism === 'native') bump(team.task!); }
      const brief = { id: digest(['sub-brief', team.id]), from: main.id, to: worker.id, text: briefText(team, call.fork?.context), status: 'queued' as const, createdAt: now };
      assertTeamQueueCapacity(team, brief);
      team.messages.push(brief);
      teams.push(team);
      return team;
    });
    const team = await this.provision(created.id);
    const view = taskView(team), main = owner(team) as TeamMember & { error?: string };
    // Which seat is not ready, with the Host's reason: the owner's (the bot's own session) binds first.
    const unready = main.creation !== 'ready' ? `your own session's seat is not ready${main.error ? ` (${main.error})` : ''}` : `its session is not ready${view.worker.error ? ` (${view.worker.error})` : ''}`;
    return { taskId: view.taskId, state: view.state,
      message: view.state === 'needs_input' ? `Sub-session ${view.taskId} is recorded, but whether its session started is unknown${view.worker.error ? ` (${view.worker.error})` : ''}. Tell the person; stop it with stop_sub_session if it should not run.`
        : view.state === 'queued' ? `Sub-session ${view.taskId} is recorded but ${unready}. It starts by itself once the Host answers; stop it with stop_sub_session if it should not run. ${OWNER_HANDOFF}`
        : `Sub-session ${view.taskId} started. ${OWNER_HANDOFF}` };
  }
  /**
   * The owner's seat binds first; the session starts in the owner's directory. A seat that is not ready is provisioned again later
   * (`TeamBroker.retrySeats`): the Host never creates a seat's session twice, so asking again is safe.
   */
  async provision(teamId: string): Promise<Team> {
    const saved = this.broker.ports.read().find(team => team.id === teamId) ?? fail('Sub-session not found.');
    const team = await this.broker.provision(teamId, owner(saved).id);
    if (owner(team).creation !== 'ready') return team;
    return this.broker.provision(teamId, team.members[0]!.id);
  }
  /** A sub-session whose session did not start by its deadline waits for its bot or the person, with the Host's reason. */
  startFailed(teamId: string): Promise<void> {
    return this.broker.change(teams => {
      const saved = teams.find(item => item.id === teamId);
      const item = saved?.task, seat = saved && [owner(saved), saved.members[0]!].find(member => member.creation !== 'ready');
      if (!saved || !item || !seat || item.state !== 'working' || saved.status !== 'active') return;
      const reason = (seat as { error?: string }).error;
      wait(saved, item, 'input_unknown', `The sub-session did not start${reason ? `: ${reason}` : '.'}`, this.broker.ports.now());
    });
  }
  /** The sub-sessions a session started, as the page and the bot read them; a person's own `/side` is not among a bot's. */
  status(hostId: string, call: Pick<StatusCall, 'owner' | 'subSessionIds'>, ids: (team: SavedTeam) => string): { sub_sessions: TaskView[] } {
    this.ports.assertHost(hostId);
    const mine = botLive(ownerTasks(this.broker.ports.read(), this.broker.ports.resolveSession, hostId, call.owner));
    const wanted = call.subSessionIds ? mine.filter(team => call.subSessionIds!.includes(ids(team))) : mine;
    return { sub_sessions: wanted.map(taskView).sort((a, b) => b.updatedAt - a.updatedAt) };
  }
  /**
   * More work for a sub-session of the caller (operating model 2.4): by default it joins the running turn before its next step (steer), or
   * starts a turn of an idle one; `queue` waits for the turn to end; `interrupt` stops the running turn first.
   */
  send(hostId: string, call: Pick<SendCall, 'owner' | 'operationId' | 'text' | 'title' | 'delivery'> & { teamId: string; item?: TeamTask['item'] }, tag?: string): Promise<{ taskId: string; state: TeamTask['state']; duplicate: boolean }> {
    return this.ownerChange(hostId, call, (team, item, now) => {
      if (!live(item.state)) fail('This sub-session has ended. Start a new one for more work.');
      const main = owner(team), worker = team.members[0]!;
      // A call is a duplicate by its operation id: its message is still queued, or was delivered and kept as a receipt. Never by a count of
      // messages, which compaction shrinks.
      const key = ['sub-work', team.id, call.operationId];
      if (sent(team, key)) return { taskId: team.id, state: item.state, duplicate: true };
      const work = enqueue(team, main, worker, key, taskUpdateText({ taskId: team.id, kind: 'message', label: main.name, body: call.text, ...(tag ? { tag } : tagOf(team, main.name)) }), now);
      if ((call.delivery ?? 'steer') === 'steer') work.steer = true;
      if (call.delivery === 'interrupt') worker.interrupt = now;
      withdrawNotices(team);
      if (call.item) item.item = call.item;
      delete team.delegationWake; delete team.rejectedWork;
      item.lastWork = { title: call.title.slice(0, 120), at: now }; delete item.currentStep;
      resume(team, item, now);
      return { taskId: team.id, state: item.state, duplicate: false };
    });
  }
  /** A bot (or the person) ends a sub-session. */
  stop(hostId: string, call: { owner: { providerId: string; nativeSessionId: string }; teamId: string }): Promise<{ taskId: string; state: TeamTask['state'] }> {
    return this.ownerChange(hostId, call, (team, item, now) => { taskAction(team, now, 'bot'); return { taskId: team.id, state: item.state }; });
  }
  /** A sub-session reports what it is doing, or the result of the piece of work it finished (communicate_update). */
  update(hostId: string, call: Worker & { notice?: 'progress' | 'blocked'; currentStep?: string; finalSummary?: string }): Promise<{ taskId: string; state: TeamTask['state'] }> {
    return this.workerChange(hostId, call, (team, self, item, now) => {
      if (call.notice && (!call.currentStep || call.finalSummary)) fail('A notice needs a current step alone.');
      if (call.notice && call.currentStep && item.state !== 'ended' && item.startedBy !== 'person' &&
          !item.review && !item.triage && !item.quiet && !routineRunChain(team)) {
        const key = ['sub-notice', team.id, item.lastWork?.at, call.notice];
        if (!sent(team, key)) {
          if (call.notice === 'blocked') withdrawNotices(team, true);
          // The worker may need a decision before it can finish. A runtime with
          // steering takes this notice even if its owner is still in the dispatch turn.
          const notice = enqueue(team, self, owner(team), key, taskUpdateText({ taskId: team.id, kind: call.notice, label: item.title,
            body: call.currentStep, ...tagOf(team, item.title) }), now);
          notice.steer = true;
        }
      }
      if (call.currentStep) item.currentStep = call.currentStep;
      if (call.finalSummary) item.reportedSummary = call.finalSummary.slice(0, TASK_SUMMARY_LIMIT);
      touch(team, item, now);
      return { taskId: team.id, state: item.state };
    });
  }
  /**
   * The session's turn ended: how it ended and its final text. The result is the `final_summary` the session reported during the turn, or
   * the final text; its bot is told once, and the session is idle with its context kept. A turn the session ran for a person's own `/side` tells no bot.
   */
  turnEnded(hostId: string, call: Worker & { recovery?: Extract<TeamHostCall, { action: 'sub_turn_end' }>['recovery']; reportId?: string; outcome: TaskOutcome; text?: string; used?: { tools?: number; tokens: number; usd: number }; goal?: TaskGoalReport; halt?: GoalTurn['halt']; background?: number },
    charge?: (teams: SavedTeam[], team: SavedTeam, usage: () => TurnLedgers) => { used: { tools?: number; tokens: number; usd: number }; halt?: GoalTurn['halt'] } | undefined,
    report?: (teams: SavedTeam[], team: SavedTeam) => void): Promise<{ taskId: string; state: TeamTask['state']; duplicate?: true }> {
    return this.workerChange(hostId, call, (team, self, item, now, teams, usage) => {
      if (call.reportId && team.turnReports?.includes(call.reportId)) return { taskId: team.id, state: item.state, duplicate: true as const };
      if (call.recovery) {
        const delivery = lastDelivery(team), { target, messageId } = call.recovery;
        if (!call.reportId || call.outcome !== 'finished' || !call.text || call.background || call.goal || item.goal || item.background ||
            item.review || item.triage || item.quiet || item.startedBy === 'person' || routineRunChain(team) ||
            item.state !== 'working' || !item.lastWork || item.result && item.result.at >= item.lastWork.at ||
            inbound(team, self.id) || delivery?.id !== messageId || delivery.status !== 'accepted' || delivery.acceptance !== 'started' ||
            !delivery.resolvedTarget || nativeSessionRefKey(delivery.resolvedTarget) !== nativeSessionRefKey(target) ||
            target.providerId !== 'codex' || self.providerId !== target.providerId || self.nativeSessionId !== target.nativeSessionId)
          fail('The completed turn does not match the current assignment.');
      }
      if (call.reportId) {
        team.turnReports = [...(team.turnReports ?? []).slice(-31), call.reportId];
      }
      const done = (state: TeamTask['state']) => {
        report?.(teams, team);
        return { taskId: team.id, state };
      };
      // Background work still running at the turn's end is held as work: the result its turn wrote is not the last word (coordination gaps design 5).
      delete team.delegationWake; delete team.resultReview;
      const pending = call.background ?? 0;
      if (pending > 0) item.background = { since: item.background?.since ?? now, tasks: pending }; else delete item.background;
      const said = call.outcome !== 'finished' && call.text && item.reportedSummary && call.text !== item.reportedSummary
        ? [call.text, item.reportedSummary].join('\n') : item.reportedSummary ?? call.text ?? withoutResult(call.outcome);
      const resultAt = Math.max(now, (item.result?.at ?? -1) + 1);
      item.result = { outcome: call.outcome, text: (pending > 0 ? `[${backgroundLine(pending)}]\n${said}` : said).slice(0, TASK_SUMMARY_LIMIT), at: resultAt };
      delete item.reportedSummary;
      if (call.recovery?.usagePending) item.currentStep = 'Result recovered. Usage verification pending.';
      const cost = call.recovery?.usagePending || routineRunChain(team) ? undefined : charge?.(teams, team, usage), used = cost?.used ?? call.used, halt = cost?.halt ?? call.halt;
      // An ended sub-session stays ended: the turn it was stopped in reports its end after the stop, and that revives nothing and tells no one.
      if (item.state === 'ended') { touch(team, item, now); return done(item.state); }
      if (!call.recovery?.usagePending) delete item.currentStep;
      const goal = item.goal, wanted = goal?.want;
      const step = goal ? settleGoalTurn(goal, { outcome: call.outcome, ...(used?.tools !== undefined ? { tools: used.tools } : {}), tokens: used?.tokens ?? 0, usd: used?.usd ?? 0, ...(call.text ? { text: call.text } : {}),
        ...(call.goal ? { native: call.goal } : {}), ...(halt ? { halt } : {}) }, now) : undefined;
      if (goal?.mechanism === 'native' && goal.want !== wanted) bump(item);
      if (item.state !== 'needs_input' || item.waiting?.reason !== 'interaction') { delete item.waiting; item.state = inbound(team, self.id) ? 'working' : 'idle'; }
      // A goal that goes on is the sub-session's work, not a result: its bot hears when the goal ends.
      if (goal && step?.continue) {
        if (goal.mechanism === 'loop') startGoalTurn(team, item, now);
        else { item.state = 'working'; touch(team, item, now); }
        return done(item.state);
      }
      if (goal && step?.ended) item.result.text = `${goalLine(goal)}\n${item.result.text}`.slice(0, TASK_SUMMARY_LIMIT);
      touch(team, item, now);
      withdrawNotices(team);
      // A self-review and a work triage end silently: the line is the run's record, and neither starts a turn of its bot.
      // A routine's run that did not finish is told by its routine, once for its cause (`BotRoutines`), not as a result.
      // A routine run's result is in the run's chain: the bot's turn that reads it is the turn the run woke. A run that found nothing for its bot
      // ends with `[SILENT]`: its result stays on the sub-session and the run, and the bot is not woken.
      const runChain = routineRunChain(team);
      if (!item.review && !item.triage && !item.quiet && !(runChain && (call.outcome !== 'finished' || routineSilent(item.result?.text)))) { const sent = enqueue(team, self, owner(team), ['sub-result', team.id, resultAt], resultText(team), now); if (runChain && sent.status === 'queued') sent.chain ??= runChain; }
      const state = item.state;
      if (runChain) { charge?.(teams, team, usage); taskAction(team, now, 'chain'); }
      return done(state);
    });
  }
  /**
   * The Host reports the end of a sub-session's background work (coordination gaps design 5). `quiet`: the work ended and the session started no turn of
   * its own; it is told to deliver its result. `expired`: the work still runs after `SUB_BACKGROUND_MAX_MS`; the sub-session is idle and its bot is told.
   * A sub-session with no background work changes nothing.
   */
  backgroundEnded(hostId: string, call: Worker & { ended: 'quiet' | 'expired' }): Promise<{ taskId: string; state: TeamTask['state'] }> {
    return this.workerChange(hostId, call, (team, self, item, now) => {
      if (!item.background || !live(item.state)) return { taskId: team.id, state: item.state };
      const tasks = item.background.tasks;
      delete item.background;
      if (call.ended === 'quiet') {
        enqueue(team, owner(team), self, ['sub-background', team.id, now], taskUpdateText({ taskId: team.id, kind: 'message', label: 'the Relay', body: BACKGROUND_ENDED }), now);
        if (item.state === 'idle') item.state = 'working';
      } else {
        const text = `[${tasks === 1 ? 'Its background task is' : `Its ${tasks} background tasks are`} still running after 2 h; it is idle and will not be woken for them]\n${item.result?.text ?? ''}`.trim();
        item.result = { outcome: item.result?.outcome ?? 'finished', text: text.slice(0, TASK_SUMMARY_LIMIT), at: now };
        enqueue(team, self, owner(team), ['sub-background-expired', team.id, now], resultText(team), now);
      }
      touch(team, item, now);
      return { taskId: team.id, state: item.state };
    });
  }
  /**
   * The sub-session's Controller restarted and the session runs no turn in the new run (sub-session results R8). What the Relay still holds as running ended
   * with the earlier run: a turn (it took its input and no end came, or it waited on an approval) and the background work its last turn left. The session is
   * told what ended and to resume, its bot gets the notice as a result, and nothing is held as running any more. Anything else changes nothing.
   */
  restarted(hostId: string, call: Worker & { at: number }): Promise<{ taskId: string; state: TeamTask['state'] }> {
    return this.workerChange(hostId, call, (team, self, item, now) => {
      if (!live(item.state)) return { taskId: team.id, state: item.state };
      const approval = item.state === 'needs_input' && item.waiting?.reason === 'interaction' ? item.waiting : undefined;
      const turn = !!approval || item.state === 'working' && !inbound(team, self.id), tasks = item.background?.tasks ?? 0;
      if (!turn && !tasks) return { taskId: team.id, state: item.state };
      const when = new Date(call.at).toISOString().replace(/:\d\d\.\d+Z$/, 'Z');
      const background = tasks ? `${tasks === 1 ? '1 background task' : `${tasks} background tasks`} (background commands, monitors, subagents)` : '';
      const what = [turn ? 'running turn' : '', background].filter(Boolean).join(' and ');
      const checkpoint = item.currentStep;
      const earlier = turn ? item.reportedSummary ?? '' : (item.result?.text ?? '').replace(/^\[[^\]\n]*still running; the result follows when they end\]\n?/, '');
      if (approval) { approvalCleared(team, self, item, approval, now); delete item.waiting; }
      withdrawNotices(team);
      delete item.background; delete item.reportedSummary; delete item.currentStep;
      // A self-review, a work triage, an event run and a person's own side are not woken: they end silently or wait for the person.
      const told = !item.review && !item.triage && !item.quiet && item.startedBy !== 'person';
      item.result = { outcome: 'interrupted', text: `[Its ${what} ended when the Controller on its computer restarted (running again since ${when})${told ? '; it was told to resume' : ''}]\n${earlier}`.trim().slice(0, TASK_SUMMARY_LIMIT), at: now };
      if (told) enqueue(team, owner(team), self, ['sub-restarted', team.id, call.at], taskUpdateText({ taskId: team.id, kind: 'message', label: 'the Relay',
        body: `The Controller on this computer restarted (running again since ${when}). Your ${what} ended with its earlier run and did not finish. Check files, logs, commits and receipts before continuing. Report completed work without repeating it. Resume only verified unfinished steps. If a side effect is uncertain, stop and report the blocker. Report your result with communicate_update (final_summary).${checkpoint ? '\nLast reported progress (verify before relying on it): ' + checkpoint : ''}` }), now);
      item.state = inbound(team, self.id) ? 'working' : 'idle';
      touch(team, item, now);
      if (!item.review && !item.triage && !item.quiet) enqueue(team, self, owner(team), ['sub-restarted-result', team.id, call.at], resultText(team), now);
      return { taskId: team.id, state: item.state };
    });
  }
  /** Tells a sub-session something the Relay wrote from the record; one that ended is not told. `held`: it waits for the session's next input. */
  notice(teamId: string, key: unknown[], text: string, held?: true): Promise<void> {
    return this.broker.change(teams => {
      const team = teams.find(item => item.id === teamId), now = this.broker.ports.now();
      if (!team?.task || team.status !== 'active' || !live(team.task.state)) return;
      enqueue(team, owner(team), team.members[0]!, ['sub-notice', team.id, ...key], text, now, held);
    });
  }
  /** The person wrote to the session directly: its bot is told, and what the session waited for may have arrived. */
  tell(hostId: string, call: Pick<TellCall, 'teamId' | 'memberId' | 'operationId' | 'text'>): Promise<{ taskId: string; state: TeamTask['state'] }> {
    return this.workerChange(hostId, call, (team, self, item, now) => {
      // What the person wrote is told once, by its operation id, whether its message still waits or was delivered and kept as a receipt.
      const key = ['sub-told', team.id, call.operationId];
      if (!live(item.state) || sent(team, key)) return { taskId: team.id, state: item.state };
      enqueue(team, self, owner(team), key, taskUpdateText({ taskId: team.id, kind: 'told', label: item.title, body: clip(call.text) }), now);
      if (item.state === 'idle') { item.state = 'working'; touch(team, item, now); }
      else resume(team, item, now);
      return { taskId: team.id, state: item.state };
    });
  }
  /**
   * A bot's goal on one of its sub-sessions. set starts it (a loop goal starts a turn with its first goal input; a native one is applied by the
   * Controller), pause and resume hold and release it, clear removes it. The goal of an ended sub-session cannot change.
   */
  setGoal(hostId: string, call: { owner: { providerId: string; nativeSessionId: string }; teamId: string; op: 'set' | 'clear' | 'pause' | 'resume'; goal?: TaskGoalAsk }): Promise<{ taskId: string; goal?: TaskGoalView; message: string }> {
    return this.ownerChange(hostId, call, (team, item, now) => {
      if (!live(item.state)) fail('This sub-session has ended; start a new one for more work.');
      const worker = team.members[0]!, native = this.ports.nativeGoals?.(worker.hostId, worker.providerId) === true;
      if (call.op === 'set') {
        const ask = call.goal ?? fail('Give the goal an objective.');
        item.goal = newGoal(ask, native ? 'native' : 'loop', now);
        if (native) bump(item); else startGoalTurn(team, item, now);
        touch(team, item, now);
        return { taskId: team.id, goal: goalView(item.goal), message: native ? 'The goal is set; the agent works toward it by itself and reports when it ends.' : 'The goal is set; the sub-session works toward it turn after turn and reports when it ends.' };
      }
      const goal = item.goal ?? fail('This sub-session has no goal.');
      if (call.op === 'clear') { delete item.goal; if (goal.mechanism === 'native') bump(item); touch(team, item, now); return { taskId: team.id, message: 'The goal is cleared.' }; }
      if (call.op === 'pause') {
        if (goal.status !== 'active') fail(`The goal is ${goal.status.replace('_', ' ')}, not active.`);
        goal.status = 'paused'; goal.want = 'paused'; goal.updatedAt = now; if (goal.mechanism === 'native') bump(item); touch(team, item, now);
        return { taskId: team.id, goal: goalView(goal), message: 'The goal is paused; its running turn finishes.' };
      }
      if (goal.status === 'active' || goal.status === 'complete') fail(`The goal is ${goal.status}; there is nothing to resume.`);
      goal.status = 'active'; goal.want = 'active'; goal.quietTurns = 0; goal.blockedTurns = 0; delete goal.blockedNow; delete goal.failed; goal.updatedAt = now;
      if (goal.mechanism === 'native') bump(item); else startGoalTurn(team, item, now);
      touch(team, item, now);
      return { taskId: team.id, goal: goalView(goal), message: 'The goal is resumed.' };
    });
  }
  /** The sub-session says its goal is met or blocked (update_goal): the loop counts it when the turn ends. */
  reportGoal(hostId: string, call: Worker & { status: 'complete' | 'blocked'; reason: string }): Promise<{ message: string }> {
    return this.workerChange(hostId, call, (team, _self, item, now) => {
      const goal = item.goal ?? fail('This sub-session has no goal.');
      const message = reportGoal(goal, call.status, call.reason, now);
      touch(team, item, now);
      return { message };
    });
  }
  /** The Controller could not make the CLI's own goal what the Relay asked: the goal ends as blocked, unless a newer ask replaced it. */
  goalFailed(hostId: string, call: Worker & { revision: number; reason: string }): Promise<void> {
    return this.workerChange(hostId, call, (team, _self, item, now) => {
      const goal = item.goal;
      if (!goal || goal.mechanism !== 'native' || item.goalRevision !== call.revision || goal.status === 'blocked') return;
      goal.status = 'blocked'; goal.lastReason = call.reason.slice(0, 1024); goal.failed = goal.lastReason; goal.updatedAt = now;
      touch(team, item, now);
      enqueue(team, team.members[0]!, owner(team), ['sub-goal-failed', team.id, call.revision], taskUpdateText({ taskId: team.id, kind: 'failed', label: item.title, body: goalLine(goal) }), now);
    });
  }
  private ownerChange<T>(hostId: string, call: { owner: { providerId: string; nativeSessionId: string }; teamId: string }, update: (team: SavedTeam, item: TeamTask, now: number) => T): Promise<T> {
    this.ports.assertHost(hostId);
    return this.broker.change(teams => {
      const team = ownerTasks(teams, this.broker.ports.resolveSession, hostId, call.owner).find(item => item.id === call.teamId) ?? fail('Sub-session not found for this session.');
      if (team.status !== 'active') fail('This sub-session is gone.');
      return update(team, task(team), this.broker.ports.now());
    });
  }
  private workerChange<T>(hostId: string, call: Worker, update: (team: SavedTeam, self: TeamMember, item: TeamTask, now: number, teams: SavedTeam[], usage: () => TurnLedgers) => T): Promise<T> {
    this.ports.assertHost(hostId);
    return this.broker.change((teams, usage) => {
      const team = teams.find(item => item.id === call.teamId) ?? fail('Sub-session not found.'), item = task(team);
      const self = team.members.find(member => member.id === call.memberId) ?? fail('Team member not found.');
      if (self.hostId !== hostId || self.creation !== 'ready' || self.role !== 'leader') fail('Only the sub-session\'s own session does this.');
      if (team.status !== 'active') fail('This sub-session is gone.');
      return update(team, self, item, this.broker.ports.now(), teams, usage ?? (() => fail('Missing turn ledgers.')));
    });
  }
}
