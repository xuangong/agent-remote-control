/**
 * Every bot's own calls (bots design 2, 3, 5.1), made as its main session. A standing bot is a bot of the Window groups. A sub-session is
 * a working session of a bot, not a bot: it is named by an id that no bot lookup resolves, it is reached only by its bot's own calls and
 * the person, and it reads and writes its bot's board and reports with `communicate_update`. A message goes to a bot; anything to a
 * standing bot goes to its inbox.
 */
import { createHash, randomUUID } from 'node:crypto';
import { isCommunicationReport, defaultRoutineModel, type ChainAction, MISSION_VERSIONS_KEPT, MISSION_WHY_LIMIT, standingMission, NORMAL_HOLD_MS, type TeamMessage, workLogLine, assistantMessageText, attachmentLines, boardItemOpen, BOARD_BRIEF_LIMIT, BOT_SPAN_LIMIT, chiefChangedText, itemTagText, nativeSessionRefKey, routineRunChain, runCost, type RoutineRun, taskView, subSessionActivity, type TaskGoalView, type BoardItem, type BoardObservation, type BoardItemEdit, type BoardLink, type BoardPlanEdit, type BotAttachment, type BotFact, type BotMessageResult, MEMORY_KEEP, STOP_ALL_BOTS, stoppedText, restartedText, type RecalledEntry, type TeamHostCall, type TaskView, type TeamMember, UNSUPPORTED } from '@orchardworks/agent-remote-protocol';
import { peerStatus, peerStatusOut } from './peer-status.js';
import { receiptsFrom } from './message-receipts.js';
import { accountDirectory, callerAssistant, sessionAssistant, type Assistant, type AssistantBrokerPorts, type AssistantMessages, type AssistantPorts } from './assistants.js';
import { botLive, delegation, ownerTasks, OWNER_HANDOFF, taskAction, type TaskGroups } from './tasks.js';
import { ACCOUNT_TEAM_LIMIT, withoutHeldInput, type SavedTeam } from './team-delivery.js';
import { plain } from './drafts.js';
import { pruneCoordination } from './coordination-retention.js';
import type { BotInboxes } from './inboxes.js';
import type { Rooms } from './rooms.js';
import type { BotRoutines, RoutineSpec } from './routines.js';
import type { Unattended } from './unattended.js';
import { pageList, type BotPages } from './bot-pages.js';
import { heldItem, type BotBoard, type ItemEdit, type ItemNotice } from './bot-board.js';
import { newBotId } from './bot-store.js';
import type { BotAsks } from './bot-asks.js';
import { confirmStop, staffLine, stopBot } from './bot-stop.js';
import { ownerFollowUp } from './work-signals.js';
import { boardChecks, endRoutineSubSessions } from './routines.js';
import { assertWritable, byRank, forgetIn, rankedIn, recallLimit, rememberIn, type TierList } from './bot-memory.js';
import { subSessionId } from './chain-scope.js';
import { cutReply } from './reply-text.js';
import { checkMission } from './mission-check.js';
import type { AttachmentStore } from './attachments.js';
import { chooseHost } from './host-choice.js';
import { sessionLines } from './host-place-summary.js';
import type { HostPlaces } from './host-places.js';
import type { BotHostNotes } from './host-notes.js';

type Call<A extends TeamHostCall['action']> = Extract<TeamHostCall, { action: A }>;
type Owner = { providerId: string; nativeSessionId: string };
/** A native session id identifies a model catalog only on its own Host. */
const modelOwner = (owner: Owner, home: string, hostId = home) => ({ hostId, providerId: owner.providerId, ...(hostId === home ? { nativeSessionId: owner.nativeSessionId } : {}) });
/** A bot as the calls see it. A sub-session carries its Team (`task`) and is no bot: it makes only the calls it is given. */
/** answer: the bot's answer session this caller is, which may read, keep the board and the memory, and answer, nothing more. */
export type Bot = { key: string; name: string; standing?: Assistant; task?: SavedTeam; answer?: SavedTeam };
/** session: the bot's main session when it is on the caller's Host, which the Controller reads the goal of; it is never shown to a bot. */
export interface BotListing { id: string; name: string; label?: string; mission?: string; primary?: true; host?: { id: string; name: string }; session?: { providerId: string; nativeSessionId: string } }
/** An item as a list shows it: where it stands, without its brief. */
const summary = (item: BoardItem) => ({ key: item.key, title: item.title, status: item.status, assignee: item.assignee, ...(item.report ? { report: item.report } : {}) });
const clip = (text: string, limit: number) => text.length > limit ? `${text.slice(0, limit - 1)}…` : text;

const fail = (message: string): never => { throw new Error(message); };
/** What an item records of where its bot works, and what the creating call returns of it. */
const placeLinks = (place?: { name: string; cwd: string }): BoardLink[] => place ? [{ kind: 'host', value: place.name.slice(0, 300) }, { kind: 'folder', value: place.cwd.slice(0, 300) }] : [];
const placeResult = (place?: { name: string; cwd: string; chose?: string }) => place ? { host: place.name, folder: place.cwd, ...(place.chose ? { chose: place.chose } : {}) } : {};
const fold = (text: string) => text.trim().toLocaleLowerCase('en');
const running = (team: SavedTeam) => team.status === 'active' && (team.task?.state === 'working' || team.task?.state === 'needs_input');
export { subSessionId };
type SendCall = Pick<Call<'bot_message'>, 'owner' | 'operationId' | 'text' | 'status' | 'replyTo' | 'patch' | 'cause' | 'item' | 'priority'> & { tag?: string; final?: boolean };
/** A goal as a bot reads it. */
const goalOut = (goal: TaskGoalView) => ({ objective: goal.objective, status: goal.status, mechanism: goal.mechanism, iterations: goal.iterations, tokens_used: goal.tokensUsed,
  ...(goal.tokenBudget !== undefined ? { token_budget: goal.tokenBudget } : {}), ...(goal.costCapUsd !== undefined ? { cost_cap_usd: goal.costCapUsd } : {}), ...(goal.lastReason ? { last_reason: goal.lastReason } : {}) });
const NOT_FOUND = 'No bot of this account answers to that name. List them with list_bots.';
/** How many archived items one board read returns; it says how many more matched. */
const ARCHIVE_READ_LIMIT = 50;

export class BotCalls {
  constructor(private readonly broker: AssistantBrokerPorts, private readonly ports: AssistantPorts, private readonly tasks: TaskGroups, private readonly messages: AssistantMessages, private readonly inboxes: BotInboxes, private readonly rooms: Rooms, private readonly work: BotRoutines, private readonly board: BotBoard, private readonly asks: BotAsks, private readonly pages: BotPages, private readonly places?: HostPlaces, private readonly hostNotes?: BotHostNotes,
    /** Whether the person paused this bot's unattended work, or all of it. */
    private readonly unattendedPaused: (botId: string) => boolean = () => false,
    /** The account's unattended ledger, which `read_usage` reads. */
    private readonly usage?: Unattended) {}
  private key(hostId: string, providerId: string, nativeSessionId: string): string | undefined {
    try { return nativeSessionRefKey(this.broker.ports.resolveSession(hostId, providerId, nativeSessionId)); } catch { return undefined; }
  }
  /** The standing bot a call comes from, for what it writes to the account's shared records: its name is the author. */
  standingCaller(hostId: string, owner: Owner): { key: string; name: string } {
    const standing = this.caller(hostId, owner).standing ?? fail('Only a standing bot writes the account\'s shared records.');
    return { key: standing.key, name: standing.name };
  }
  /** The review a caller is: the bot it reviews and the sub-session, or undefined when the caller is no review. */
  reviewCaller(hostId: string, owner: Owner): { bot: Assistant; team: SavedTeam } | undefined {
    const self = this.caller(hostId, owner);
    if (!self.task?.task?.review) return undefined;
    const bot = this.ownerOf(self)?.standing;
    return bot ? { bot, team: self.task } : undefined;
  }
  /** The work triage or quiet event run a caller is: the bot it serves and the sub-session, or undefined when the caller is neither. */
  triageCaller(hostId: string, owner: Owner): { bot: Assistant; team: SavedTeam } | undefined {
    const self = this.caller(hostId, owner);
    if (!self.task?.task?.triage && !self.task?.task?.quiet) return undefined;
    const bot = this.ownerOf(self)?.standing;
    return bot ? { bot, team: self.task } : undefined;
  }
  /** The bot wrote the account's lists itself (facts about the person, skills), so its session holds them as they are now. */
  async knowsLists(hostId: string, owner: Owner, lists: { about?: true; skills?: true }): Promise<void> {
    const standing = this.caller(hostId, owner).standing;
    if (standing) await this.inboxes.known(standing, lists);
  }
  /** The standing bot whose main session makes the call; a sub-session or an answer session is refused. */
  mainBot(hostId: string, owner: Owner): Assistant { return this.main(hostId, owner).standing ?? fail('Only a standing bot does this.'); }
  /** The calling bot's id. */
  callerKey(hostId: string, owner: Owner): string { return this.caller(hostId, owner).key; }
  /** The calling bot and, when it is a sub-session, its Team. */
  callerOf(hostId: string, owner: Owner): { key: string; subSession?: SavedTeam } { const bot = this.caller(hostId, owner); return { key: bot.key, ...(bot.task ? { subSession: bot.task } : {}) }; }
  private subSession(team: SavedTeam): Bot { return { key: subSessionId(team.id), name: team.task!.title, task: team }; }
  /** The caller: a standing bot whose view shows this session, or a sub-session whose session it is. */
  private caller(hostId: string, owner: Owner): Bot {
    if (!this.ports.capable(hostId)) fail('Update the Controller to use bots.');
    // An answer session is its bot's own session: it reads and writes the bot's board and memory as that bot.
    const answer = this.asks.forSession(hostId, owner);
    if (answer) {
      const standing = accountDirectory(this.ports.groups()).find(item => item.key === answer.ask!.botId) ?? fail('This answer session\'s bot is gone.');
      return { key: standing.key, name: standing.name, standing, answer };
    }
    const own = this.key(hostId, owner.providerId, owner.nativeSessionId);
    const worker = own ? this.broker.ports.read().find(team => team.task && team.members[0]!.hostId === hostId && team.members[0]!.nativeSessionId
      && this.key(hostId, team.members[0]!.providerId, team.members[0]!.nativeSessionId) === own) : undefined;
    if (worker) return this.subSession(worker);
    const standing = callerAssistant(this.broker.ports.resolveSession, hostId, owner, accountDirectory(this.ports.groups()));
    return { key: standing.key, name: standing.name, standing };
  }
  /** The calling bot's main session: the calls that coordinate (create, message, staff, mission, timers, chief) are made there, never in an answer session. */
  private main(hostId: string, owner: Owner): Bot {
    const self = this.caller(hostId, owner);
    if (self.task) fail('A sub-session is not a bot: it reports with communicate_update and writes the items it owns.');
    return self.answer ? fail('An answer session answers with its final text; it does not message or manage bots. Your main session does that.') : self;
  }
  /** The standing bot a sub-session belongs to: the bot whose main session owns it. */
  private ownerOf(bot: Bot): Bot | undefined {
    if (!bot.task) return undefined;
    const seat = bot.task.members[1]!, key = this.key(seat.hostId, seat.providerId, seat.nativeSessionId!);
    const standing = sessionAssistant(accountDirectory(this.ports.groups()).filter(item => this.key(item.hostId, item.providerId, item.nativeSessionId) === key));
    return standing ? { key: standing.key, name: standing.name, standing } : undefined;
  }
  /** The sub-sessions a bot's session owns. */
  private staff(hostId: string, owner: Owner): SavedTeam[] { return ownerTasks(this.broker.ports.read(), this.broker.ports.resolveSession, hostId, owner); }
  /**
   * The one scope rule of reading another bot (read only, never a write): the primary bot reads every bot; a bot reads its own standing staff
   * only where the read allows it (`staffToo`: the board), and nothing of any other bot.
   */
  private mayRead(self: Bot, target: Assistant, staffToo = false): boolean { return self.standing?.primary === true || (staffToo && target.chief === self.key); }
  /** The bot a read names, or the caller's own when it names none; `other` says it is another bot, which only the primary bot reads. */
  private reading(self: Bot, name: string | undefined, noun: string): { target: Assistant; other: boolean } {
    const own = self.standing ?? fail(`Only a standing bot reads ${noun}.`);
    const named = name === undefined ? 'self' : this.named(name, self);
    if (named === 'self') return { target: own, other: false };
    if (!this.mayRead(self, own)) fail(`Only the primary bot reads another bot's ${noun}.`);
    return { target: (typeof named === 'object' ? named.standing : undefined) ?? fail(NOT_FOUND), other: true };
  }
  /** The standing bot a name or id means. A sub-session is never one of them. */
  private named(name: string, caller: Bot): Bot | 'self' | undefined {
    const standing = accountDirectory(this.ports.groups()).filter(item => item.key.startsWith('b_')).map((item): Bot => ({ key: item.key, name: item.name, standing: item }));
    const matches = standing.filter(bot => bot.key === name || fold(bot.name) === fold(name));
    if (matches.length !== 1) return undefined;
    return matches[0]!.key === caller.key ? 'self' : matches[0]!;
  }
  /**
   * Where the bot is to work when the caller chose: its Host and folder, an existing one or a new one created once (a replay of the same
   * operation finds the folder its first call made). Undefined when the caller chose nothing: the bot works beside its chief.
   */
  private async chosenPlace(hostId: string, call: Pick<Call<'create_bot'>, 'host' | 'os' | 'cwd' | 'newFolder' | 'provider' | 'operationId' | 'owner'> & { workspace?: string }): Promise<{ hostId: string; name: string; cwd: string; chose?: string } | undefined> {
    if (call.host === undefined && call.cwd === undefined && call.newFolder === undefined) return undefined;
    if (call.cwd !== undefined && call.newFolder !== undefined) fail('Give cwd or new_folder, not both.');
    if (call.cwd === undefined && call.newFolder === undefined) {
      if (call.host === undefined || (call.host === hostId && call.host !== 'auto')) return undefined;
      fail('Name the folder the bot works in on that Host: an existing one (cwd) or a new one (new_folder). list_hosts shows them.');
    }
    if (call.workspace === 'worktree') fail('A worktree starts from your own commit; choose a folder with workspace same or read_only.');
    const places = this.places ?? fail('Choosing a Host or folder is not available on this Relay.');
    const providerId = call.provider ?? call.owner.providerId;
    const first = this.broker.ports.read().find(team => team.operationId === call.operationId && (team.task || team.inbox))?.members[0];
    if (first?.cwd) return { hostId: first.hostId, name: places.name(first.hostId), cwd: first.cwd };
    // `auto` is chosen once, here, from the Hosts' load as they report it now; a replay above finds the Host its first call chose.
    const picked = call.host === 'auto' ? chooseHost(await places.list({ ...(call.os ? { os: call.os } : {}), ...(call.provider ? { provider: call.provider } : {}) }), { ...(call.os ? { os: call.os } : {}), ...(call.provider ? { provider: call.provider } : {}) }) : undefined;
    const target = picked?.place.id ?? call.host ?? hostId, name = places.name(target), chose = picked?.reason;
    if (call.cwd !== undefined) { await places.assertFolder(target, providerId, call.cwd); return { hostId: target, name, cwd: call.cwd, ...(chose ? { chose } : {}) }; }
    return { hostId: target, name, cwd: await places.createFolder(target, providerId, call.newFolder!.name, call.newFolder!.under), ...(chose ? { chose } : {}) };
  }
  /** A bot recruits a standing bot (bots design 2.2): it reports in, and the person finds it in Chats in its chief's group. */
  async create(hostId: string, call: Call<'create_bot'>) {
    const self = this.main(hostId, call.owner);
    // A chief manages at most twelve bots directly (bots design 2.5).
    if (self.standing && this.span(self.standing) >= BOT_SPAN_LIMIT) fail(`You already manage ${BOT_SPAN_LIMIT} bots; give some to a sub-chief.`);
    const item = call.item === undefined ? undefined : this.ownItem(self, call.item);
    const place = await this.chosenPlace(hostId, call);
    return this.createStanding(hostId, self, call, item, place);
  }
  /** A bot starts a sub-session: a working session of its own, which takes up the board items it names. */
  async createSub(hostId: string, call: Call<'create_sub_session'>) {
    const self = this.main(hostId, call.owner);
    const standing = self.standing ?? fail('Only a standing bot starts sub-sessions.');
    const items = (call.trackedTaskKeys ?? []).map(key => this.ownItem(self, key));
    const place = await this.chosenPlace(hostId, call);
    if (call.model) await this.work.checkWorkerModel(modelOwner(call.owner, hostId, place?.hostId), call.provider ?? call.owner.providerId, call.model);
    const first = items[0];
    // The prompt is the sub-session's task. What the items it takes up said before is context only: it comes first, marked as such, and
    // the task comes last, so a stale brief is never read as the work to do. The prompt then becomes the items' brief.
    const context = items.flatMap(item => item.brief && item.brief !== call.prompt ? [`Earlier brief of item ${item.key} "${item.title}" (context only; your task follows): ${item.brief}`] : []);
    const prompt = [...context, call.prompt].join('\n\n');
    const created = await this.tasks.create(hostId, { owner: call.owner, operationId: call.operationId, name: call.name, prompt,
      ...(first ? { item: { board: self.key, key: first.key, title: first.title } } : {}),
      ...(call.workspace ? { workspace: call.workspace } : {}), ...(call.commit ? { commit: call.commit } : {}), ...(call.provider ? { provider: call.provider } : {}), ...(call.model ? { model: call.model } : {}), ...(call.fork ? { fork: call.fork } : {}), ...(call.goal ? { goal: call.goal } : {}) },
    place ? { where: { hostId: place.hostId, cwd: place.cwd } } : {});
    await this.work.watchDelegations(standing);
    const id = subSessionId(created.taskId);
    for (const item of items) await this.notify(await this.board.assign(standing, item.key, id, call.prompt.slice(0, BOARD_BRIEF_LIMIT), self.key, [...placeLinks(place), { kind: 'sub_session', value: id }]));
    return { sub_session_id: id, status: created.state, message: created.message.replace(/^Sub-session \S+/, `Sub-session "${call.name}"`) + (call.fork ? ` It starts with the last ${call.fork.turns} turn${call.fork.turns === 1 ? '' : 's'} of your conversation${call.fork.shortened ? ' (some long messages were shortened)' : ''}.` : ''), ...placeResult(place) };
  }
  /** The sub-session of the caller that an id or a name means. */
  private ownSub(hostId: string, call: { owner: Owner; subSessionId: string }): SavedTeam {
    return this.staff(hostId, call.owner).find(team => subSessionId(team.id) === call.subSessionId || fold(team.task!.title) === fold(call.subSessionId))
      ?? fail('None of your sub-sessions has that id or name; list them with get_sub_session_status.');
  }
  /** More work for one of the caller's sub-sessions, delivered between its turns; `unreachable` once it has ended. */
  async sendSub(hostId: string, call: Call<'send_to_sub_session'>) {
    const self = this.main(hostId, call.owner), team = this.ownSub(hostId, call), standing = self.standing!;
    if (team.task!.state === 'ended') return { sub_session_id: subSessionId(team.id), delivered_as: 'unreachable', message: 'This sub-session has ended. Start a new one for more work.' };
    const items = (call.trackedTaskKeys ?? []).map(key => this.ownItem(self, key));
    const first = items[0];
    const result = await this.tasks.send(hostId, { owner: call.owner, teamId: team.id, operationId: call.operationId, text: call.text, title: call.title, ...(call.delivery ? { delivery: call.delivery } : {}),
      ...(first ? { item: { board: self.key, key: first.key, title: first.title } } : {}) }, first ? itemTagText({ key: first.key, title: first.title, from: self.name }) : undefined);
    if (!result.duplicate) await this.work.watchDelegations(standing);
    const id = subSessionId(team.id);
    for (const item of items) await this.notify(await this.board.assign(standing, item.key, id, call.text.slice(0, BOARD_BRIEF_LIMIT), self.key, [{ kind: 'sub_session', value: id }]));
    const after = this.broker.ports.read().find(item => item.id === team.id)!;
    const delivered = result.duplicate ? 'duplicate' : after.members[0]!.creation === 'ready' ? 'delivered' : 'held';
    return { sub_session_id: id, delivered_as: delivered, status: result.state, message: `${delivered === 'duplicate' ? 'That work was already sent.' : 'Work sent.'} ${OWNER_HANDOFF}` };
  }
  /** The caller's sub-sessions with how each stands: lifecycle, whether a turn runs, the last work and result, and for how long it has been idle. */
  async subStatus(hostId: string, call: Call<'get_sub_session_status'>) {
    const { target, other } = this.reading(this.main(hostId, call.owner), call.bot, 'sub-sessions');
    const now = this.broker.ports.now();
    const asked = other ? { providerId: target.providerId, nativeSessionId: target.nativeSessionId ?? fail('That bot has no session yet.') } : call.owner;
    const listed = this.tasks.status(other ? target.hostId : hostId, { owner: asked, ...(call.subSessionIds ? { subSessionIds: call.subSessionIds } : {}) }, team => subSessionId(team.id)).sub_sessions;
    return { ...(other ? { bot: target.name, readOnly: true } : {}), sub_sessions: listed.map(view => { const id = subSessionId(view.taskId), activity = subSessionActivity(view);
      return { id, name: view.title, lifecycle: view.state === 'queued' ? 'starting' : view.state === 'needs_input' ? 'needs_you' : view.state === 'ended' ? 'ended' : 'live',
        turn_in_flight: activity === 'working', ...(view.result ? { last_terminal_turn_status: view.result.outcome } : {}),
        ...(view.lastWork ? { last_work_title: view.lastWork.title } : {}), ...(view.currentStep ? { current_step: view.currentStep } : {}),
        ...(view.result ? { last_result: !other && call.subSessionIds?.length === 1 ? view.result.text : clip(view.result.text, 300) } : {}), ...(view.waiting?.reason === 'interaction' ? { pending_approval: { summary: view.waiting.text, since_ms: view.waiting.since, waiting_for_ms: Math.max(0, now - view.waiting.since) } } : view.waiting ? { waiting: view.waiting.text } : {}),
        ...(view.goal ? { goal: goalOut(view.goal) } : {}),
        last_activity_at_ms: view.updatedAt, ...(activity === 'idle' ? { idle_for_ms: Math.max(0, now - view.updatedAt) } : {}) }; }),
      message: listed.length ? `${listed.length} sub-session${listed.length === 1 ? '' : 's'}.` : other ? `${target.name} has no sub-sessions.` : 'You have no sub-sessions.' };
  }
  /** A bot sets, pauses, resumes or clears the goal of one of its own sub-sessions, from its main session. */
  async setSubGoal(hostId: string, call: Call<'sub_session_goal'>) {
    this.main(hostId, call.owner);
    // A goal operation this Relay does not know is refused and nothing changes (protocol.md, "Enumerated values").
    const op = call.op === UNSUPPORTED ? fail('This Relay does not support that goal operation, so the goal was not changed.') : call.op;
    const team = this.ownSub(hostId, call);
    const done = await this.tasks.setGoal(hostId, { owner: call.owner, teamId: team.id, op, ...(call.goal ? { goal: call.goal } : {}) });
    return { sub_session_id: subSessionId(team.id), ...(done.goal ? { goal: goalOut(done.goal) } : {}), message: done.message };
  }
  /** A sub-session reports that its goal is met or blocked (update_goal). */
  async subGoalUpdate(hostId: string, call: Call<'sub_goal_update'>) {
    const self = this.caller(hostId, call.owner), team = self.task ?? fail('Only a sub-session reports on its goal.');
    return this.tasks.reportGoal(hostId, { teamId: team.id, memberId: team.members[0]!.id, status: call.status, reason: call.reason });
  }
  /** A bot ends one of its sub-sessions: its running turn stops and its session is released; its conversation stays readable. */
  async stopSub(hostId: string, call: Call<'stop_sub_session'>) {
    this.main(hostId, call.owner);
    const team = this.ownSub(hostId, call);
    if (team.task!.state !== 'ended') await this.tasks.stop(hostId, { owner: call.owner, teamId: team.id });
    return { sub_session_id: subSessionId(team.id), message: 'The sub-session has ended; its conversation stays readable.' };
  }
  /** Where one of the caller's own sub-sessions is, by id or name, for `read_sub_session`; no other bot's, and no bot's. */
  readSub(hostId: string, call: Call<'read_sub_session'>): { providerId: string; nativeSessionId: string } {
    this.main(hostId, call.owner);
    const found = this.ownSub(hostId, { owner: call.owner, subSessionId: call.subSessionId }).members[0]!, nativeSessionId = found.nativeSessionId;
    if (!nativeSessionId || found.hostId !== hostId) throw new Error('That sub-session runs on another computer; its result reaches you as input.');
    const current = this.broker.ports.resolveSession(found.hostId, found.providerId, nativeSessionId);
    return { providerId: current.providerId, nativeSessionId: current.nativeSessionId };
  }
  /** Ends the live sub-sessions of a bot that is no longer one: when a bot retires, its sub-sessions end. A person's own sides stay with the person. */
  async reconcileSubSessions(): Promise<void> {
    const directory = accountDirectory(this.ports.groups());
    if (!directory.length) return;
    const bots = new Set(directory.map(bot => this.key(bot.hostId, bot.providerId, bot.nativeSessionId)));
    const orphans = this.broker.ports.read().filter(team => team.task && team.status === 'active' && team.task.state !== 'ended' && team.task.startedBy !== 'person'
      && !bots.has(this.key(team.members[1]!.hostId, team.members[1]!.providerId, team.members[1]!.nativeSessionId!)));
    // Repair a missing clock after an interrupted send or a Relay upgrade, including owners without a board.
    const teams = this.broker.ports.read();
    const watched = new Set(teams.flatMap(team => team.status === 'active' && team.inbox?.routines?.some(r => r.by === 'system' && r.id === 'delegations' && r.dueAt !== undefined) ? [team.inbox.botId] : []));
    const boards = new Set(teams.flatMap(team => team.status === 'active' && team.inbox?.board?.items.some(ownerFollowUp) ? [team.inbox.botId] : []));
    const outstanding = new Set(teams.flatMap(team => {
      if (!team.task || !delegation(team)) return [];
      const owner = team.members[1]!;
      return [this.key(owner.hostId, owner.providerId, owner.nativeSessionId!)];
    }));
    for (const bot of directory) {
      const key = this.key(bot.hostId, bot.providerId, bot.nativeSessionId);
      if (key && !watched.has(bot.key) && (outstanding.has(key) || boards.has(bot.key))) await this.work.watchDelegations(bot);
    }
    if (!orphans.length) return;
    const ids = new Set(orphans.map(team => team.id));
    await this.broker.change(teams => { for (const team of teams) if (ids.has(team.id)) taskAction(team, this.broker.ports.now(), 'bot_retired'); });
  }
  /** A sub-session reports what it is doing now, or the result of the piece of work it finished (communicate_update). */
  async subUpdate(hostId: string, call: Call<'sub_update'>) {
    const self = this.caller(hostId, call.owner), team = self.task ?? fail('Only a sub-session reports with communicate_update.');
    await this.tasks.update(hostId, { teamId: team.id, memberId: team.members[0]!.id, ...(call.notice && call.notice !== 'silent' ? { notice: call.notice } : {}), ...(call.currentStep ? { currentStep: call.currentStep } : {}), ...(call.finalSummary ? { finalSummary: call.finalSummary } : {}) });
    // A sub-session's first report on the items it was handed is its plan (operating model 2.6).
    const owner = this.ownerOf(self)?.standing, id = subSessionId(team.id), text = call.finalSummary ?? call.currentStep;
    if (owner && text) for (const item of this.board.read(owner)?.items.filter(entry => entry.assignee === id && entry.awaitingPlan) ?? []) await this.board.planned(owner, id, item.key, clip(text, 300));
    return { message: 'Recorded.' };
  }
  /** A sub-session's turn ended: its Host reports how and with what text; its bot reads the result, and the items it owns carry it as their latest report. */
  async subTurnEnd(hostId: string, call: Call<'sub_turn_end'>, charge?: Parameters<TaskGroups['turnEnded']>[2]) {
    let changed = false;
    const done = await this.tasks.turnEnded(hostId, call, charge, (teams, team) => {
      const owner = this.ownerOf(this.subSession(team)), task = team.task!;
      if (owner?.standing && task.result && !task.review && !task.triage && !task.quiet)
        changed = this.board.reportOwned(teams, owner.standing, subSessionId(team.id), clip(task.result.text, 300));
    });
    if (changed) this.work.arm();
    return done;
  }
  /**
   * A standing bot another bot creates (bots design 2.2): its inbox's seat creates its session where its chief works, with its
   * standing instructions; once ready, it is placed in its chief's group (`BotInboxes.place`). Its first message waits in its inbox.
   */
  private async createStanding(hostId: string, self: Bot, call: Call<'create_bot'>, item?: BoardItem, place?: { hostId: string; name: string; cwd: string }) {
    if (!self.standing) fail('Only a standing bot recruits a standing bot.');
    if (!this.ports.placeBot) fail('Standing bots cannot be created on this Relay.');
    const providerId = call.provider ?? call.owner.providerId, botHost = place?.hostId ?? hostId;
    this.broker.ports.assertHost(botHost, providerId);
    // A replay uses the original reservation, even if the Host's model catalog has since changed.
    if (call.model && !this.broker.ports.read().some(team => team.operationId === call.operationId && team.inbox))
      await this.work.checkWorkerModel(modelOwner(call.owner, hostId, botHost), providerId, call.model);
    const { team, notices } = await this.broker.change(teams => {
      const existing = teams.find(item => item.operationId === call.operationId && item.inbox);
      if (existing) return { team: existing, notices: [] };
      pruneCoordination(teams, 1);
      if (plain(teams).length >= ACCOUNT_TEAM_LIMIT) fail('Team capacity reached.');
      const now = this.broker.ports.now(), botId = newBotId();
      const seat: TeamMember = { id: randomUUID(), role: 'leader', hostId: botHost, providerId, name: call.name, responsibility: call.mission.slice(0, 2048), ...(place ? { cwd: place.cwd } : {}), creation: 'reserved', activity: 'unknown',
        summary: '', updatedAt: now };
      // The model waits with the pending bot: an inbox seat carries none (`validShape`), its Host is given it when the seat creates the session.
      const created: SavedTeam = { id: randomUUID(), operationId: call.operationId, revision: 1, title: `${call.name}'s inbox`, status: 'active',
        source: { hostId, providerId: call.owner.providerId, nativeSessionId: call.owner.nativeSessionId, title: self.name }, members: [seat], messages: [],
        inbox: { botId, pending: { name: call.name, mission: call.mission, chief: self.key, groupId: self.standing!.groupId, ...(call.model ? { model: call.model } : {}) } }, createdAt: now, updatedAt: now };
      if (call.message || item) {
        const messageId = `m${createHash('sha256').update(JSON.stringify([created.id, self.key, call.operationId])).digest('hex').slice(0, 12)}`;
        created.messages.push({ id: createHash('sha256').update(JSON.stringify(['first-message', created.id])).digest('hex'), from: seat.id, to: seat.id, status: 'queued', createdAt: now,
          text: assistantMessageText({ messageId, from: self.name, body: [call.message, item?.brief].filter((part, index, parts): part is string => !!part && parts.indexOf(part) === index).join('\n\n') || 'This item is your work.', ...(item ? { tag: itemTagText({ key: item.key, title: item.title, from: self.name }) } : {}) }) });
        // Recorded as received from the chief, so the new bot answers it with reply_to.
        created.inbox!.recent = [{ id: messageId, from: self.key, hop: 1, operationId: call.operationId }];
      }
      teams.push(created);
      const notices = item ? this.board.assignRecruit(teams, self.standing!, item.key, botId, call.name, item.brief ?? call.message ?? call.mission) : [];
      return { team: created, notices };
    });
    if (item) this.work.arm();
    await this.notify(notices);
    await this.broker.provision(team.id, team.members[0]!.id).catch(() => undefined);
    await this.inboxes.place(botHost);
    const placed = !this.broker.ports.read().find(entry => entry.id === team.id)?.inbox?.pending;
    return { botId: team.inbox!.botId, status: placed ? 'ready' : 'waiting', ...placeResult(place),
      message: placed ? `Bot "${call.name}" is ready in your group; it reads its mission first and reports in.` : `Bot "${call.name}" is recorded; its session starts when this computer can create it.` };
  }
  /**
   * A bot sets its own mission and guidance, or a chief those of a bot below it in its chief line (operating model 2.7). Every write is a
   * version (who, when, why) and is checked (mission-check.ts), which warns and never blocks. A chief's write reaches the bot at once: the
   * whole standing text, framed with who set it and why, joins its running turn or starts one. The bot's own write is known to it, and its
   * chief, when that is a bot, is told with a message that waits for its next turn.
   */
  async updateMission(hostId: string, call: Call<'update_mission'>) {
    const caller = this.main(hostId, call.owner), self = caller.standing ?? fail('Only a standing bot has a mission.');
    const setMission = this.ports.setMission ?? fail('Missions cannot be changed on this Relay.');
    if (call.mission === undefined && call.guidance === undefined) fail('Give the whole mission, the guidance (how it works), or both.');
    let target: Assistant = self;
    if (call.bot) {
      const named = this.named(call.bot, caller);
      if (named !== 'self') {
        const bot = typeof named === 'object' ? named.standing : undefined;
        if (!bot || !this.inChiefLine(self.key, bot)) fail('You set your own mission, or that of a bot below you in your chief line; list them with list_bots.');
        target = bot!;
      }
    }
    const staff = target.key !== self.key, why = call.why?.replace(/\s+/g, ' ').trim().slice(0, MISSION_WHY_LIMIT) || undefined;
    if (staff && !why) fail('Say in one line why you set its mission (why): the bot and the person read it with the change.');
    await setMission(target.groupId, target.viewId, { ...(call.mission !== undefined ? { mission: call.mission } : {}), ...(call.guidance !== undefined ? { guidance: call.guidance || null } : {}) });
    const updated = accountDirectory(this.ports.groups()).find(item => item.key === target.key) ?? target;
    // The mission and its guidance are read together: the guidance is the mission's "how it works".
    const findings = checkMission(updated.mission, updated.guidance);
    const delivered = await this.broker.change(teams => {
      const now = this.broker.ports.now();
      const inbox = staff ? this.inboxes.prepare(teams, updated, now, true, { setBy: { by: self.name, ...(why ? { why } : {}) } }) : this.inboxes.open(teams, updated, now);
      if (!inbox?.inbox) return false;
      inbox.inbox.missions = [...inbox.inbox.missions ?? [], { at: now, by: self.name, byBot: self.key, ...(why ? { why } : {}), ...(updated.mission ? { mission: updated.mission } : {}), ...(updated.guidance ? { guidance: updated.guidance } : {}) }].slice(-MISSION_VERSIONS_KEPT);
      // A chief may stop the turn the bot is stuck in, so the new mission starts a fresh one.
      if (staff && call.interrupt === true) inbox.members[0]!.interrupt = now;
      inbox.revision++; inbox.updatedAt = now;
      return staff;
    });
    if (!staff) {
      const written = standingMission(updated.mission, updated.guidance);
      if (written) await this.inboxes.known(updated, { mission: written });
      const chief = updated.chief && accountDirectory(this.ports.groups()).find(item => item.key === updated.chief && item.key.startsWith('b_'));
      if (chief) await this.messages.deliver({ key: self.key, name: self.name }, chief, { operationId: `mission-${randomUUID()}`, priority: 'normal',
        text: `I updated my ${call.mission !== undefined && call.guidance !== undefined ? 'mission and guidance' : call.mission !== undefined ? 'mission' : 'guidance'}${why ? `: ${why}` : '.'} read_bot shows the versions.` }).catch(() => undefined);
    }
    return { bot: updated.name, ...(updated.mission ? { mission: updated.mission } : {}), ...(updated.guidance ? { guidance: updated.guidance } : {}),
      ...(staff ? { delivery: delivered ? (call.interrupt === true ? 'its running turn is stopped; the new mission starts its next turn' : 'joins its running turn before its next step, or starts a turn if it is idle') : 'held: its inbox is full' } : {}),
      mission_check: findings.length ? findings : 'no findings' };
  }
  /** Whether `bot` is below the bot `chiefKey` in its chief line. */
  private inChiefLine(chiefKey: string, bot: Assistant): boolean {
    const directory = accountDirectory(this.ports.groups());
    let above = bot.chief;
    for (let depth = 0; above && depth < 64; depth++) { if (above === chiefKey) return true; above = directory.find(item => item.key === above)?.chief; }
    return false;
  }
  /**
   * A standing bot keeps its own memory, the caller's own and never another bot's: the profile on its record (in every turn), the log and
   * the notes in its inbox (found with recall). A list saved before the tiers settles on the first write: what does not fit the profile moves to the log.
   */
  private async keepMemory(hostId: string, owner: Owner, change: (tiers: TierList, now: number) => { tiers: TierList; entry: RecalledEntry }) {
    const self = this.caller(hostId, owner).standing ?? fail('Only a standing bot has a memory.');
    const setMemory = this.ports.setMemory ?? fail('Memory cannot be changed on this Relay.');
    const now = this.broker.ports.now(), shelf = this.inboxes.current(this.broker.ports.read(), self)?.inbox?.memory;
    const { tiers, entry } = change({ profile: [...self.memory ?? []], log: [...shelf?.log ?? []], notes: [...shelf?.notes ?? []] }, now);
    const memory: BotFact[] = tiers.profile.map(({ id, text, via, at }) => ({ id, text, ...(via ? { via } : {}), ...(at !== undefined ? { at } : {}) }));
    if (JSON.stringify(memory) !== JSON.stringify(self.memory ?? [])) { await setMemory(self.groupId, self.viewId, memory); await this.inboxes.known(self, { memory }); }
    await this.broker.change(teams => {
      const inbox = this.inboxes.current(teams, self) ?? this.inboxes.prepare(teams, self, now) ?? fail('Team capacity reached.');
      const box = inbox.inbox!;
      if (tiers.log.length || tiers.notes.length) box.memory = { log: tiers.log, notes: tiers.notes }; else delete box.memory;
    });
    return { entry, counts: { profile: memory.length, log: tiers.log.length, notes: tiers.notes.length } };
  }
  remember(hostId: string, call: Call<'remember'>) {
    assertWritable('memory', call.text);
    return this.keepMemory(hostId, call.owner, (tiers, now) => rememberIn(tiers, { text: call.text, ...(call.tier ? { tier: call.tier } : {}), ...(call.days !== undefined ? { days: call.days } : {}), ...(call.replace !== undefined ? { replace: call.replace } : {}) }, now, MEMORY_KEEP.bot));
  }
  forget(hostId: string, call: Call<'forget'>) { return this.keepMemory(hostId, call.owner, (tiers, now) => forgetIn(tiers, call.fact, now, MEMORY_KEEP.bot)); }
  /** What a standing bot finds in its memory, and with `about` in the facts about the person: every tier, best match first. */
  recall(hostId: string, call: Call<'recall'>, person: TierList): { entries: Array<RecalledEntry & { about?: 'person' }> } {
    const self = this.caller(hostId, call.owner).standing ?? fail('Only a standing bot has a memory.');
    const now = this.broker.ports.now(), shelf = this.inboxes.current(this.broker.ports.read(), self)?.inbox?.memory, about = call.about ?? 'self';
    const own = about === 'person' ? [] : rankedIn({ profile: [...self.memory ?? []], log: [...shelf?.log ?? []], notes: [...shelf?.notes ?? []] }, call.query, call.tier, now);
    const theirs = about === 'self' ? [] : rankedIn(person, call.query, call.tier, now).map(item => ({ ...item, entry: { ...item.entry, about: 'person' as const } }));
    return { entries: [...own, ...theirs].sort(byRank).slice(0, recallLimit(call.limit)).map(item => item.entry) };
  }
  /** The bots one chief manages directly (sub-sessions are not bots and do not count). */
  private span(chief: Assistant): number {
    return accountDirectory(this.ports.groups()).filter(item => item.chief === chief.key).length;
  }
  /**
   * Moves a standing bot to another chief (a standing bot) or to the person (undefined). The old chief, the new chief and the bot are
   * each told, from the record. The new chief's span counts the bot; a thirteenth is refused. The caller has checked who may ask.
   */
  private async moveChief(bot: Assistant, to: Assistant | undefined): Promise<{ bot: string; chief: string }> {
    const setChief = this.ports.setChief ?? fail('Chiefs cannot be changed on this Relay.');
    const directory = accountDirectory(this.ports.groups());
    if (to?.key === bot.key) fail('A bot cannot be its own chief.');
    for (let above = to; above; above = directory.find(item => item.key === above!.chief)) if (above.chief === bot.key) fail('A bot cannot report to its own staff.');
    const old = bot.chief ? directory.find(item => item.key === bot.chief) : undefined;
    if (bot.chief === to?.key) return { bot: bot.name, chief: to?.name ?? 'the person' };
    if (to && this.span(to) >= BOT_SPAN_LIMIT) fail(`${to.name} already manages ${BOT_SPAN_LIMIT} bots; create a sub-chief for some of them, or choose another chief.`);
    await setChief(bot.key, to?.key ?? null);
    const names = { bot: bot.name, from: old?.name ?? 'the person', chief: to?.name ?? 'the person' }, at = this.broker.ports.now();
    const told: Array<[Assistant | undefined, 'bot' | 'old' | 'new']> = [[bot, 'bot'], [old, 'old'], [to, 'new']];
    for (const [receiver, role] of told) if (receiver) await this.messages.notice(receiver, ['chief', bot.key, role, at], chiefChangedText({ ...names, to: role })).catch(() => undefined);
    return { bot: bot.name, chief: names.chief };
  }
  /** A standing bot's chief moves one of its staff to another chief, or to the person (chief: person). */
  async setChief(hostId: string, call: Call<'set_chief'>) {
    const caller = this.main(hostId, call.owner), self = caller.standing ?? fail('Only a standing bot that is a chief moves its staff.');
    const named = this.named(call.bot, caller);
    const bot = typeof named === 'object' ? named.standing : undefined;
    if (!bot || bot.chief !== self.key) fail('You move your own standing staff only; list them with list_bots.');
    let to: Assistant | undefined;
    if (fold(call.chief) !== 'person') {
      const target = this.named(call.chief, caller);
      to = target === 'self' ? self : typeof target === 'object' ? target.standing : undefined;
      if (!to) fail('A standing bot\'s chief is another standing bot or the person.');
    }
    return this.moveChief(bot!, to);
  }
  /**
   * A standing bot writes one of its own pages, and so does a run of its routine in a sub-session (it works for that bot, on another model); any
   * other sub-session never does, and no call names another bot's page to write.
   */
  async writePage(hostId: string, call: Call<'write_page'>) {
    const self = this.caller(hostId, call.owner);
    const standing = self.task ? (routineRunChain(self.task) ? this.ownerOf(self)?.standing : undefined) ?? fail('A sub-session does not write pages; its bot does.') : self.standing ?? fail('Only a standing bot keeps pages.');
    const { page, created } = await this.pages.write(standing, { title: call.title, contents: call.contents, ...(call.pageId ? { pageId: call.pageId } : {}), ...(call.team ? { team: true as const } : {}) });
    return { pageId: page.pageId, version: page.version, message: `${created ? 'Page created' : 'Page rewritten'}${page.team ? ' as your team page, shown in your conversation and your chief\'s' : ''}.` };
  }
  /** Any standing bot of the account's pages are read: the caller's own by default (a sub-session reads its bot's); with a page id one page, without the list. */
  readPage(hostId: string, call: Call<'read_page'>) {
    const self = this.caller(hostId, call.owner);
    const named = call.bot ? this.named(call.bot, self) : 'self';
    const target = named === 'self' ? (self.task ? this.ownerOf(self)?.standing : self.standing) : named?.standing;
    if (!target) fail(call.bot ? NOT_FOUND : 'Only a standing bot keeps pages.');
    const pages = this.pages.read(target!);
    if (!call.pageId) return { bot: target!.name, pages: pageList(pages) };
    const page = pages.find(item => item.pageId === call.pageId) ?? fail(`${target!.name} has no page ${call.pageId}; list its pages with read_page.`);
    return { bot: target!.name, ...page };
  }
  /**
   * The person marks a standing bot that reports to them as their primary bot, or clears the mark. The Relay's one write keeps at most
   * one; the bots whose role changed are sent their new standing instructions.
   */
  async personSetPrimary(botId: string, primary: boolean) {
    const setPrimary = this.ports.setPrimary ?? fail('The primary bot cannot be set on this Relay.');
    const directory = () => accountDirectory(this.ports.groups()).filter(item => item.key.startsWith('b_'));
    const bot = directory().find(item => item.key === botId) ?? fail('No standing bot of this account has that id.');
    if (primary && bot.chief) fail('Only a bot that reports to you can be primary.');
    const before = directory().filter(item => item.primary).map(item => item.key);
    await setPrimary(botId, primary);
    const after = directory();
    await this.inboxes.ensure(after.filter(item => item.key === botId || before.includes(item.key)));
    return { botId, primary };
  }
  /** The person's own routines of a standing bot: the same operations a bot has, by the person, and Test. */
  async personRoutine(action: Extract<ChainAction, { action: 'routine_set' | 'routine_pause' | 'routine_delete' | 'routine_test' | 'routine_rotate_hook' }>) {
    const bot = accountDirectory(this.ports.groups()).find(item => item.key === action.botId && item.key.startsWith('b_')) ?? fail('No standing bot of this account has that id.');
    if (action.action === 'routine_pause') return this.work.pause(bot, action.name, action.paused);
    if (action.action === 'routine_delete') return this.work.delete(bot, action.name);
    if (action.action === 'routine_test') return this.work.test(bot, action.name);
    if (action.action === 'routine_rotate_hook') return this.work.rotateHook(bot, action.name);
    if (typeof action.model === 'string') {
      const report = this.work.list(bot.key).some(item => item.name === action.name && isCommunicationReport(item));
      await this.work.validateModel(bot, action.model, report ? 'codex' : undefined);
    }
    const { botId: _bot, action: _action, ...spec } = action;
    return this.saveRoutine(bot, spec, 'person');
  }
  private async saveRoutine(bot: Assistant, spec: RoutineSpec, by: 'person' | 'bot', unattended = false) {
    let fallback: string | undefined;
    if (spec.model === undefined && spec.name !== 'work' && spec.name !== 'review' && defaultRoutineModel(bot.providerId)) {
      const offered = await this.ports.models?.(bot.hostId, bot.providerId, bot.nativeSessionId).catch(() => undefined);
      fallback = defaultRoutineModel(bot.providerId, offered);
    }
    return this.work.setRoutine(bot, spec, by, unattended, fallback);
  }
  routines(botKey: string) { return this.work.list(botKey); }
  /**
   * Stop everything (coordination gaps design 1) a bot asks for: its own work, or that of a bot below it in its chief line (with `staff`, that bot's staff
   * too). A bot that stops itself keeps the turn it asks in, and ends it after reading the answer. A sub-session stops nothing.
   */
  async stopAll(hostId: string, call: Call<'stop_all'>) {
    const caller = this.main(hostId, call.owner), self = caller.standing ?? fail('Only a standing bot stops work; a sub-session reports to its bot.');
    let target: Assistant = self;
    if (call.bot) {
      const named = this.named(call.bot, caller);
      if (named !== 'self') {
        const bot = typeof named === 'object' ? named.standing : undefined;
        const directory = accountDirectory(this.ports.groups());
        let above = bot?.chief;
        while (above && above !== self.key) above = directory.find(item => item.key === above)?.chief;
        if (!bot || above !== self.key) fail('You stop your own work, or that of a bot below you in your chief line; list them with list_bots.');
        target = bot!;
      }
    }
    return this.stopLine(target.key, call.staff === true, self.name, call.reason, self.key);
  }
  /** The person stops everything a standing bot runs, and with `staff` all its staff run. */
  personStopAll(botId: string, staff: boolean, reason?: string) { return this.stopLine(botId, staff, 'the person', reason); }
  private async stopLine(botId: string, staff: boolean, by: string, reason: string | undefined, caller?: string) {
    const directory = accountDirectory(this.ports.groups());
    if (!directory.some(item => item.key === botId && item.key.startsWith('b_'))) fail('No standing bot of this account has that id.');
    const line = staffLine(directory, botId, staff, STOP_ALL_BOTS), names = new Map(directory.map(item => [item.key, item.name]));
    const bots = await this.broker.change(teams => {
      const now = this.broker.ports.now();
      const stopped = line.map(key => ({ botId: key, name: names.get(key) ?? key, ...stopBot(teams, key, now, by, { keepTurn: key === caller, ...(reason ? { reason } : {}) }) }));
      endRoutineSubSessions(teams, now);
      // Each bot reads what was stopped with its next input; the line itself starts no turn.
      for (const item of stopped) {
        const inbox = teams.find(team => team.inbox?.botId === item.botId && team.status === 'active');
        if (!inbox) continue;
        const seat = inbox.members[0]!, message = { id: createHash('sha256').update(JSON.stringify(['stopped', inbox.id, now])).digest('hex').slice(0, 32), from: seat.id, to: seat.id, status: 'queued' as const, createdAt: now, ack: true as const,
          text: stoppedText({ by, turns: item.turns, subSessions: item.subSessions, runs: item.runs, messages: item.messages, ...(reason ? { reason } : {}) }) };
        if (!inbox.messages.some(entry => entry.id === message.id)) inbox.messages.push(message);
      }
      return stopped;
    });
    return { bots, note: 'Each Host confirms what it stopped; the bot\'s record shows the confirmed counts.' };
  }
  /**
   * A Controller restart ended a standing bot's running turn, or the background work its last turn left (sub-session results R9). The bot is woken with what
   * ended and since when, so it resumes; its chief, if a bot, is told by a message from it. A restart is told once; a sub-session reports with `sub_restarted`.
   */
  async restarted(hostId: string, call: Call<'bot_restarted'>) {
    const self = this.main(hostId, call.owner), bot = self.standing ?? fail('Only a standing bot is told of a restart; a sub-session reports with sub_restarted.');
    if (!call.turn && call.background === 0) return { told: false };
    const since = new Date(call.at).toISOString().replace(/:\d\d\.\d+Z$/, 'Z');
    await this.messages.notice(bot, ['restarted', bot.key, call.at], restartedText({ since, turn: call.turn, background: call.background }));
    const work = [call.turn ? 'my running turn' : '', call.background ? `${call.background === 1 ? '1 background task' : `${call.background} background tasks`} of mine` : ''].filter(Boolean).join(' and ');
    const chief = bot.chief ? accountDirectory(this.ports.groups()).find(item => item.key === bot.chief && item.key.startsWith('b_')) : undefined;
    if (chief) await this.messages.deliver({ key: bot.key, name: bot.name }, chief, { operationId: `restarted-${call.at}`, priority: 'normal',
      text: `The Controller on my computer restarted (running again since ${since}); ${work} ended with its earlier run. I was told to resume.` }).catch(() => undefined);
    return { told: true };
  }
  /** A Host did what a member's stop asked. */
  async stopReport(call: Call<'stop_report'>) {
    const counted = await this.broker.change(teams => confirmStop(teams, call.teamId, call.memberId, call.at, { turn: call.turn, tasks: call.tasks }));
    return { counted };
  }
  /** The person moves a standing bot to a chief, or to themselves (null). */
  async personSetChief(botId: string, chief: string | null) {
    const directory = accountDirectory(this.ports.groups());
    const bot = directory.find(item => item.key === botId && item.key.startsWith('b_')) ?? fail('No standing bot of this account has that id.');
    const to = chief === null ? undefined : directory.find(item => item.key === chief && item.key.startsWith('b_')) ?? fail('No standing bot of this account has that id.');
    return this.moveChief(bot, to);
  }
  /** A standing bot keeps its routines by name (routines design 6): set, listed, paused and deleted by the bot itself. */
  private routineOwner(hostId: string, owner: { providerId: string; nativeSessionId: string }) { return this.main(hostId, owner).standing ?? fail('Only a standing bot keeps routines.'); }
  async setRoutine(hostId: string, call: Call<'set_routine'>, unattended: boolean) {
    const { name, schedule, prompt, model, maxRunsPerDay, maxUsdPerDay, untilMinutes } = call;
    return this.saveRoutine(this.routineOwner(hostId, call.owner), { name, schedule, ...(prompt !== undefined ? { prompt } : {}), ...(model !== undefined ? { model } : {}),
      ...(maxRunsPerDay !== undefined ? { maxRunsPerDay } : {}), ...(maxUsdPerDay !== undefined ? { maxUsdPerDay } : {}), ...(untilMinutes !== undefined ? { untilMinutes } : {}) }, 'bot', unattended);
  }
  /** The caller's routines, or another bot's for the primary bot (read only). */
  async listRoutines(hostId: string, call: Call<'list_routines'>) {
    const { target, other } = this.reading(this.main(hostId, call.owner), call.bot, 'routines');
    // A run settled before the split reads as its whole chain, never as one run's own cost.
    const shown = (run: RoutineRun) => { const whole = runCost(run).wholeChain; if (!whole) return run; const { tokens: _tokens, usd: _usd, followOn: _followOn, ...rest } = run; return { ...rest, wholeChain: whole }; };
    return { ...(other ? { bot: target.name, readOnly: true } : {}), routines: this.work.list(target.key).map(routine => ({ ...routine, runs: routine.runs.map(shown) })) };
  }
  /** Where the account's unattended usage stands: the caller's own, one bot's or every bot's for the primary bot. ≈$ is the price table's estimate. */
  readUsage(hostId: string, call: Call<'read_usage'>) {
    const unattended = this.usage ?? fail('Usage is not kept on this Relay.');
    const self = this.main(hostId, call.owner), all = call.bot !== undefined && fold(call.bot) === 'all';
    if (all && !this.mayRead(self, self.standing!)) fail('Only the primary bot reads the usage of every bot.');
    const targets = all ? accountDirectory(this.ports.groups()).filter(item => item.key.startsWith('b_')) : [this.reading(self, call.bot, 'usage').target];
    const money = (usd: number) => Math.round(usd * 10_000) / 10_000;
    const day = (row: { usd: number; tokens: number; turns: number; runs: number; unpriced?: number }) => ({ usd_estimate: money(row.usd), tokens: row.tokens, turns: row.turns, runs: row.runs, ...(row.unpriced ? { unpriced_turns: row.unpriced } : {}) });
    const caps = (budget: { perDay?: number; perMonth?: number; runsPerDay?: number }) => ({ ...(budget.perDay !== undefined ? { per_day_usd: budget.perDay } : {}), ...(budget.perMonth !== undefined ? { per_month_usd: budget.perMonth } : {}), ...(budget.runsPerDay !== undefined ? { runs_per_day: budget.runsPerDay } : {}) });
    const view = unattended.view(), total = unattended.usageOf();
    return { day: view.day, time_zone: view.timeZone, note: '≈$ is an estimate from the price table (API-equivalent), for unattended work only.',
      bots: targets.map(bot => { const used = unattended.usageOf(bot.key), waited = this.inboxes.firstReply(bot), seconds = (ms: number) => Math.round(ms / 100) / 10;
        return { id: bot.key, name: bot.name, today: day(used.today), month: day(used.month), caps: caps(used.caps), ...(used.paused ? { paused: true } : {}),
          // How long the person waited for the bot's first word over its latest turns they started, in seconds.
          ...(waited ? { first_reply: { median_s: seconds(waited.medianMs), p90_s: seconds(waited.p90Ms), last_s: seconds(waited.lastMs), turns: waited.turns } } : {}) }; }),
      ...(all ? { account: { today: day(total.today), month: day(total.month) } } : {}),
      account_caps: caps(total.caps), ...(total.paused ? { account_paused: true } : {}),
      provider_limits: view.limits.map(item => ({ provider: item.provider, ...(item.resetsAt !== undefined ? { resets_at: item.resetsAt } : {}) })),
      ...(view.unpriced.length ? { unpriced_models: view.unpriced } : {}) };
  }
  async pauseRoutine(hostId: string, call: Call<'pause_routine'>) { return this.work.pause(this.routineOwner(hostId, call.owner), call.name, call.paused); }
  async deleteRoutine(hostId: string, call: Call<'delete_routine'>) { return this.work.delete(this.routineOwner(hostId, call.owner), call.name); }
  /** The item of the caller's own board a bot is handed work with. */
  private ownItem(self: Bot, key: number): BoardItem {
    const standing = self.standing ?? fail('Only a standing bot keeps a board.');
    return this.board.read(standing)?.items.find(entry => entry.key === key) ?? fail(`No item ${key} on your board; read it with board.`);
  }
  /** The standing bot whose board this is. */
  private boardOwner(key: string): Assistant { return accountDirectory(this.ports.groups()).find(item => item.key === key) ?? fail('The board belongs to a bot that is gone.'); }
  /** Reads a board (bots design 6.1): one's own, or that of a standing bot one is chief of, or any bot's for the primary bot, which is read only; an item handed to the caller on another board. A sub-session reads its bot's board. */
  readBoard(hostId: string, call: Call<'board'>) {
    const self = this.caller(hostId, call.owner);
    let target: Assistant, name = self.name;
    if (self.task) {
      const bot = this.ownerOf(self)?.standing ?? fail('This sub-session\'s bot is gone.');
      target = bot; name = bot.name;
    } else if (call.bot) {
      const named = this.named(call.bot, self);
      if (named === 'self') { target = self.standing ?? fail('Only a standing bot has a board.'); }
      else {
        const owner = typeof named === 'object' ? named.standing : undefined;
        // An assignee also reads the one item that was handed to it, on whichever standing bot's board it sits.
        const handed = owner && call.item !== undefined ? this.board.read(owner)?.items.find(entry => entry.key === call.item && entry.assignee === self.key) : undefined;
        if (owner && handed) return { bot: owner.name, item: handed, readOnly: true };
        if (!owner || !this.mayRead(self, owner, true)) fail(self.standing?.primary ? NOT_FOUND : 'You read the board of your own standing staff, and the items handed to you, only.');
        target = owner!; name = owner!.name;
      }
    } else target = self.standing ?? fail('Only a standing bot has a board.');
    if (call.workLog) {
      if (target.key !== self.key) fail('You read your own work log only.');
      return { bot: name, workLog: this.inboxes.log(target).map(entry => ({ ...entry, line: workLogLine(entry) })) };
    }
    const board = this.board.read(target), items = board?.items ?? [], archive = this.board.archive(target);
    const readOnly = !!call.bot && target.key !== self.key && !self.task;
    if (call.item !== undefined) {
      const item = items.find(entry => entry.key === call.item), gone = item ? undefined : archive.find(entry => entry.key === call.item);
      const ifCurrent = item && !readOnly && !self.task && hostId === target.hostId && call.owner.providerId === target.providerId &&
        call.owner.nativeSessionId === target.nativeSessionId ? this.inboxes.boardCondition(this.broker.ports.read(), target, item.key) : undefined;
      return { bot: name, ...(ifCurrent ? { ifCurrent } : {}), ...(gone ? { item: gone, archived: true } : { item: item ?? fail(`No item ${call.item} on that board, nor in its archive.`) }), ...(readOnly ? { readOnly } : {}) };
    }
    // archived: the finished items that left the board whose title or result hold every word of the query, newest first.
    if (call.archived !== undefined) {
      const words = call.archived.toLowerCase().split(/\s+/).filter(Boolean);
      const found = archive.filter(entry => words.every(word => `${entry.title} ${entry.result ?? ''}`.toLowerCase().includes(word))).reverse();
      return { bot: name, archived: found.slice(0, ARCHIVE_READ_LIMIT), ...(found.length > ARCHIVE_READ_LIMIT ? { more: found.length - ARCHIVE_READ_LIMIT } : {}), ...(readOnly ? { readOnly } : {}) };
    }
    // since: only what changed after that time, and how many items stand unchanged, so a reader that keeps what it read before reads the change.
    const since = call.since, changed = since === undefined ? items : items.filter(entry => entry.updatedAt > since);
    const pendingVerification = since !== undefined && !readOnly && !this.unattendedPaused(target.key)
      ? boardChecks(items.filter(item => item.updatedAt <= since), this.staff(target.hostId, target), this.broker.ports.now()).board.map(item => item.key) : [];
    const ordered = [...changed.filter(entry => boardItemOpen(entry.status)), ...changed.filter(entry => !boardItemOpen(entry.status))];
    const plan = board?.plan && (since === undefined || (board.plan.changes.at(-1)?.at ?? 0) > since) ? board.plan : undefined;
    return { bot: name, ...(plan ? { plan } : {}), items: ordered.map(entry => ({ ...entry, ...(entry.brief ? { brief: clip(entry.brief, 120) } : {}) })),
      ...(pendingVerification.length ? { pendingVerification,
        guidance: 'These unchanged items are due for review. Report the keys to the owner within your existing scope. The owner should verify results and activity before updating the board and continuing authorized work. No permission is granted.' } : {}), ...(since !== undefined ? { since, unchanged: items.length - changed.length } : {}), ...(archive.length ? { archived: archive.length } : {}), ...(readOnly ? { readOnly } : {}) };
  }
  /** Writes the caller's own board, or, for a sub-session, the items it owns on its bot's board; the owners of the items a write changes are told. */
  async updateBoard(hostId: string, call: Call<'update_board'>) {
    const self = this.caller(hostId, call.owner);
    const edits = (call.items ?? []).map((edit): ItemEdit => ({ ...edit, ...(edit.assignee !== undefined ? { assignee: this.assignee(hostId, call.owner, edit.assignee, self) } : {}) }));
    let written;
    if (self.task) {
      if (call.plan) fail('A sub-session does not write the plan note.');
      written = await this.board.write(this.ownerOf(self)?.standing ?? fail('This sub-session\'s bot is gone.'), edits, undefined, self.key, self.key);
    } else {
      const bot = self.standing ?? fail('Only a standing bot keeps a board.');
      if (edits.some(edit => edit.ifCurrent !== undefined) && (hostId !== bot.hostId || call.owner.providerId !== bot.providerId ||
        call.owner.nativeSessionId !== bot.nativeSessionId)) fail('The main session changed. Read the board again.');
      written = await this.board.write(bot, edits, call.plan, self.key);
    }
    await this.notify(written.notices.filter(notice => notice.to !== self.key));
    return { items: written.items, ...(written.plan ? { plan: written.plan } : {}) };
  }
  /**
   * The person writes a standing bot's board as the person: the same write as the bot's own, so a stale edit says what it overwrote and
   * every bot an edited item is assigned to is told once, from the record. The person assigns items to the bot itself, its standing
   * staff or its sub-sessions.
   */
  async personUpdateBoard(botId: string, items: readonly BoardItemEdit[] | undefined, plan: BoardPlanEdit | undefined, ifItem?: BoardObservation) {
    const bot = accountDirectory(this.ports.groups()).find(item => item.key === botId && botId.startsWith('b_')) ?? fail('No standing bot of this account has that id.');
    const edits = (items ?? []).map((edit): ItemEdit => ({ ...edit, ...(edit.assignee !== undefined ? { assignee: this.staffAssignee(bot, edit.assignee) } : {}) }));
    const written = ifItem ? await this.board.writeObserved(bot, edits, plan, ifItem) : await this.board.write(bot, edits, plan, 'person');
    await this.notify(written.notices);
    return { items: written.items, ...(written.plan ? { plan: written.plan } : {}) };
  }
  /** An assignee the person names for an item of this bot's board: the bot (self), one of its standing staff or one of its sub-sessions, by id. */
  private staffAssignee(owner: Assistant, id: string): string {
    if (id === 'self' || id === owner.key) return 'self';
    const sub = this.staff(owner.hostId, { providerId: owner.providerId, nativeSessionId: owner.nativeSessionId }).find(team => subSessionId(team.id) === id && team.task!.state !== 'ended');
    if (sub) return id;
    const bot = this.byKey(id);
    return bot?.standing && bot.standing.chief === owner.key ? bot.key : fail('An item is assigned to the bot itself, its standing staff or its sub-sessions.');
  }
  /** Who an item is assigned to: self, a standing bot, or one of the caller's sub-sessions, by name or id. */
  private assignee(hostId: string, owner: Owner, name: string, caller: Bot): string {
    if (fold(name) === 'self') return 'self';
    const sub = this.staff(hostId, owner).find(team => team.task!.state !== 'ended' && (subSessionId(team.id) === name || fold(team.task!.title) === fold(name)));
    if (sub) return subSessionId(sub.id);
    const bot = this.named(name, caller);
    if (bot === 'self') return 'self';
    return bot ? bot.key : fail(NOT_FOUND);
  }
  /** Tells the owners of an item what changed (a bot or a sub-session): written from the record, so one that is gone or ended simply is not told. */
  private async notify(notices: readonly ItemNotice[]): Promise<void> {
    for (const notice of notices) {
      if (notice.to.startsWith('s_')) {
        const team = this.broker.ports.read().find(item => item.task && subSessionId(item.id) === notice.to);
        if (team) await this.tasks.notice(team.id, notice.key, notice.text, notice.held).catch(() => undefined);
        continue;
      }
      const to = this.byKey(notice.to);
      if (to?.standing) await this.messages.notice(to.standing, notice.key, notice.text, notice.held).catch(() => undefined);
    }
  }
  private files(): AttachmentStore { return this.broker.ports.attachments ?? fail('This Relay does not take attachments.'); }
  /** A bot's files: uploaded in chunks and finished, then read back by the bots a message names them to (bots design 3.4). */
  async attachment(hostId: string, call: Call<'attachment_begin' | 'attachment_chunk' | 'attachment_finish' | 'attachment_read'>) {
    this.caller(hostId, call.owner);
    const files = this.files();
    if (call.action === 'attachment_begin') return files.begin({ name: call.name, mediaType: call.mediaType, byteLength: call.byteLength, sha256: call.sha256 });
    if (call.action === 'attachment_finish') return files.finish(call.attachment);
    if (call.action === 'attachment_chunk') {
      const bytes = Buffer.from(call.contentBase64, 'base64');
      if (bytes.toString('base64') !== call.contentBase64) fail('Invalid file chunk.');
      return files.chunk(call.attachment, call.offset, bytes);
    }
    const chunk = await files.read(call.attachment, call.offset);
    return { attachment: chunk.attachment, offset: chunk.offset, contentBase64: Buffer.from(chunk.bytes).toString('base64') };
  }
  /** Sends one message and says what became of it (bots design 3.2). A refusal is an outcome the sender reads, not an error. */
  async message(hostId: string, call: Call<'bot_message'>): Promise<BotMessageResult> {
    const from = this.caller(hostId, call.owner);
    if (from.task) return { outcome: 'forbidden', reason: 'A sub-session is not a bot and messages no one; its result goes to its bot when its turn ends.' };
    if (from.answer) return { outcome: 'forbidden', reason: 'An answer session answers with its final text; it does not message bots.' };
    // A room the sender is a member of: its turn's answer, a pass, or the room's result.
    const room = this.rooms.memberRoom(hostId, call.owner, call.to);
    if (room) {
      if (call.attachments) fail('A room message cannot carry files.');
      await this.rooms.speak(hostId, call.pass ? { action: 'room_pass', owner: call.owner, roomId: room.id }
        : { action: 'room_say', owner: call.owner, roomId: room.id, text: call.text, ...(call.status === 'done' ? { done: true } : {}) });
      return { outcome: 'delivered' };
    }
    const to = this.named(call.to, from);
    if (to === 'self') return { outcome: 'forbidden', reason: 'You cannot message yourself.' };
    if (!to) return { outcome: 'unreachable', reason: NOT_FOUND };
    // The files the message carries are listed after the sender's words, written from their records.
    const files: BotAttachment[] = call.attachments ? await Promise.all(call.attachments.map(id => this.files().metadata(id))) : [];
    const text = files.length ? `${call.text}\n${attachmentLines(files)}` : call.text;
    // A message with a status to the bot whose board holds an item assigned to the sender is a report on that item; any other message
    // naming an item only tags the exchange with it: an item is assigned by create_bot with the item or by a board write, never by a message.
    const held = call.status !== undefined && call.status !== 'ack' && to.standing ? heldItem(this.board.read(to.standing), from.key, call.item) : undefined;
    if (call.item !== undefined && !held && from.standing) {
      // The item its receiver's board holds for the sender is the one it names; otherwise it names one of its own board.
      const item = (to.standing ? heldItem(this.board.read(to.standing), from.key, call.item) : undefined) ?? this.board.read(from.standing)?.items.find(entry => entry.key === call.item);
      if (!item) return { outcome: 'forbidden', reason: `No item ${call.item} on your board; read it with board.` };
      return this.route(hostId, from, to, { ...call, text, item: item.key, tag: itemTagText({ key: item.key, title: item.title, from: from.name }) });
    }
    const { item: _named, ...plainCall } = call;
    const result = await this.route(hostId, from, to, { ...plainCall, text, ...(held ? { item: held.key, tag: itemTagText({ key: held.key, title: held.title, from: from.name }) } : {}) });
    // The report is the item's latest, whoever made it; its status follows only when the assignee is the bot created for the item.
    if (held && to.standing && (result.outcome === 'delivered' || result.outcome === 'held')) await this.board.report(to.standing, from.key, held.key, call.status, call.text, false);
    return result;
  }
  /** Sends where the sender and receiver say, and marks the messages a standing sender answered by it (bots design 3.3). */
  private async route(hostId: string, from: Bot, to: Bot, call: SendCall): Promise<BotMessageResult> {
    const result = await this.send(hostId, from, to, call);
    // The turn answered its sender by this message, or this message names the one it answers.
    const answers = [...call.replyTo ? [call.replyTo] : [], ...call.cause?.kind === 'framed' && call.cause.answers ? [call.cause.answers] : []];
    // A message about a board item answers what the receiver sent the sender about it (coordination gaps design 2, rule e); an ack answers nothing.
    const item = call.status === 'ack' ? undefined : call.item;
    if (from.standing && (answers.length || item !== undefined) && (result.outcome === 'delivered' || result.outcome === 'held')) await this.inboxes.answered(from.standing, answers, to.key, item);
    // The receiver of a handed-over item answers with its plan: its first message about the item (operating model 2.6).
    if (to.standing && call.status !== 'ack' && (result.outcome === 'delivered' || result.outcome === 'held')) await this.board.planned(to.standing, from.key, call.item, call.text.slice(0, 300));
    return result;
  }
  /** Where a message goes by who sends it to whom, and the outcome. A bot's message is urgent unless its sender marked it not urgent. */
  private async send(_hostId: string, from: Bot, to: Bot, call: SendCall): Promise<BotMessageResult> {
    return this.messages.deliver(from.standing ?? { key: from.key, name: from.name }, to.standing!, { operationId: call.operationId, text: call.text, ...(call.replyTo ? { replyTo: call.replyTo } : {}), ...(call.final ? { final: true } : {}), ...(call.tag ? { tag: call.tag } : {}), ...(call.item !== undefined ? { item: call.item } : {}), ...(call.status === 'ack' ? { ack: true as const } : { priority: call.priority ?? 'urgent', ...(call.status ? { status: call.status } : {}) }) });
  }
  /**
   * A standing bot's turn ended with a final text, and one message from another bot started it (bots design 3.3): the text goes
   * back to that message's sender as the reply, cut where a bot's message is cut. Nothing is sent when the turn already answered.
   */
  async reply(hostId: string, call: Call<'bot_reply'>): Promise<BotMessageResult> {
    const from = this.main(hostId, call.owner), standing = from.standing;
    const entry = standing && this.inboxes.current(this.broker.ports.read(), standing)?.inbox?.recent?.find(item => item.id === call.cause.answers);
    if (!entry) return { outcome: 'forbidden', reason: 'No message of yours has that id.' };
    if (entry.answered) return { outcome: 'duplicate', reason: 'This turn already answered it.' };
    const to = this.byKey(entry.from);
    if (!to) return { outcome: 'unreachable', reason: 'The sender is gone.' };
    return this.route(hostId, from, to, { owner: call.owner, operationId: `reply-${entry.id}`, text: cutReply(call.text, from.name), replyTo: entry.id, final: true, cause: call.cause });
  }
  /**
   * The person wrote into a standing bot's session (bots design 3.5): its chief, when a bot, reads the first 300 characters framed
   * as what they are. Nothing is queued for a bot whose chief is the person, who already sees it.
   */
  async told(hostId: string, call: Call<'bot_told'>): Promise<BotMessageResult> {
    const self = this.caller(hostId, call.owner), bot = self.standing;
    if (self.answer) return { outcome: 'forbidden', reason: 'The person asks an answer session; nobody else needs to hear it.' };
    if (!bot) return { outcome: 'forbidden', reason: 'A sub-session\'s bot hears the person through the sub-session\'s own report.' };
    // The first direct turn can precede all Team traffic. Bind a bare seat without waking the bot.
    if (!this.inboxes.current(this.broker.ports.read(), bot)) {
      await this.broker.change(teams => { this.inboxes.open(teams, bot, this.broker.ports.now()); });
      void this.inboxes.bind(bot).catch(() => undefined);
    }
    const chief = bot.chief ? this.byKey(bot.chief) : undefined;
    if (!chief?.standing) return { outcome: 'unreachable', reason: 'The person is its chief, or its chief is gone.' };
    return this.messages.deliver(bot, chief.standing, { operationId: call.cause.messageId, text: call.text, frame: 'person' });
  }
  /** The standing bot an id means. */
  private byKey(key: string): Bot | undefined {
    const standing = accountDirectory(this.ports.groups()).find(item => item.key === key && key.startsWith('b_'));
    return standing ? { key: standing.key, name: standing.name, standing } : undefined;
  }
  /** Whether a standing bot can answer now: the Relay's facts about its Host, its inbox and the person's pause, as the status a bot reads. */
  private peer(bot: Assistant, viewer?: string) {
    const inbox = this.inboxes.current(this.broker.ports.read(), bot), seat = inbox?.members[0], host = this.ports.host?.(bot.hostId) ?? { online: true };
    const residency = bot.providerId && bot.nativeSessionId ? this.ports.residency?.(bot.hostId, bot.providerId, bot.nativeSessionId) : undefined;
    const now = this.broker.ports.now(), forSeat = (messages: readonly TeamMessage[]) => messages.filter(message => message.to === seat?.id && (message.status === 'queued' || message.status === 'dispatching'));
    // Input held for the bot's next turn waits by design: only what its Host is given now can show that it does not answer.
    const unpicked = forSeat(inbox?.messages ?? []), given = inbox ? forSeat(withoutHeldInput(inbox, now).messages) : [];
    const held = unpicked.filter(message => message.priority === 'normal' && !given.includes(message));
    const presence = this.ports.presence?.(bot.key);
    return { ...peerStatusOut(peerStatus({ now, hostOnline: host.online, ...('reconnecting' in host && host.reconnecting ? { hostReconnecting: true } : {}), ...('uninstalledAt' in host && host.uninstalledAt !== undefined ? { hostUninstalledAt: host.uninstalledAt } : {}), ...('offlineSince' in host && host.offlineSince !== undefined ? { offlineSince: host.offlineSince } : {}),
      ...(bot.providerId && bot.nativeSessionId && this.ports.providerAvailable?.(bot.hostId, bot.providerId) === false ? { providerUnavailable: true } : {}),
      ...(residency ? { resident: residency.resident, ...(residency.openFailure ? { openFailure: residency.openFailure } : {}) } : {}),
      paused: inbox?.inbox?.paused === true || this.unattendedPaused(bot.key), waitingOnPerson: inbox?.inbox?.waiting === true, activity: seat?.activity ?? 'unknown', ...(seat ? { activitySince: seat.updatedAt } : {}),
      ...(seat?.busySince !== undefined ? { busySince: seat.busySince } : {}), ...(seat?.stepSince !== undefined ? { stepSince: seat.stepSince } : {}),
      queued: unpicked.length, ...(given.length ? { oldestQueuedAt: Math.min(...given.map(message => message.createdAt)) } : {}),
      ...(held.length ? { heldUntil: Math.min(...held.map(message => message.createdAt)) + NORMAL_HOLD_MS } : {}) })),
      ...(presence ? { presence: { state: presence.state, ...(presence.reason ? { reason: presence.reason } : {}), ...(presence.failure ? { failure: presence.failure } : {}) } } : {}),
      ...(() => { const receipts = viewer ? receiptsFrom(inbox?.inbox?.recent, viewer, now) : []; return receipts.length ? { your_messages: receipts } : {}; })() };
  }
  /** The standing bots of the account the caller may message, each with its name, label and mission; a sub-session is never among them. */
  list(hostId: string, call: Call<'list_bots'>) {
    const self = this.caller(hostId, call.owner);
    const standing = accountDirectory(this.ports.groups()).filter(item => item.key.startsWith('b_') && item.key !== self.key && !item.hidden)
      .map((item): BotListing => ({ id: item.key, name: item.name, ...(item.label ? { label: item.label } : {}), ...(item.mission ? { mission: item.mission } : {}), ...(item.primary ? { primary: true as const } : {}), ...this.peer(item, self.key), ...(item.hostId && this.places ? { host: { id: item.hostId, name: this.places.name(item.hostId) } } : {}),
        ...(item.hostId === hostId && item.nativeSessionId ? { session: { providerId: item.providerId, nativeSessionId: item.nativeSessionId } } : {}) }));
    // A standing bot also reads where its open board items stand here.
    const open = (self.standing && this.board.read(self.standing)?.items.filter(entry => boardItemOpen(entry.status)).map(summary)) || [];
    return { bots: standing, ...(open.length ? { board: { open: open.length, items: open } } : {}) };
  }
  /** The Hosts of the account with what each reports, for choosing where a bot works. */
  async listHosts(hostId: string, call: Call<'list_hosts'>) {
    this.caller(hostId, call.owner);
    return { hosts: await (this.places ?? fail('Choosing a Host is not available on this Relay.')).list(call.os === undefined && call.provider === undefined ? undefined : { ...(call.os ? { os: call.os } : {}), ...(call.provider ? { provider: call.provider } : {}) }) };
  }
  /**
   * One Host with its whole environment note and its last editor, and what a bot needs to schedule onto it: the machine's aggregate
   * resources, its 15 minute trend, the stability of its connection, and each session of its Controller by title, by whom it is kept,
   * provider, CPU and memory. Other programs on the computer are never listed, and a bot that wants them asks a bot running there.
   * The note is information for choosing where work goes, never permission.
   */
  async readHost(hostId: string, call: Call<'read_host'>) {
    this.caller(hostId, call.owner);
    const note = (this.hostNotes ?? fail('Host notes are not available on this Relay.')).read(call.host);
    const detail = await this.places?.detail(call.host);
    if (!detail) return note;
    const { place, summary } = detail;
    const bots = new Map(accountDirectory(this.ports.groups()).flatMap(item => item.hostId && item.nativeSessionId ? [[this.key(item.hostId, item.providerId, item.nativeSessionId), item.name] as const] : []));
    const subs = new Map(this.broker.ports.read().flatMap(team => team.task && team.task.state !== 'ended' && team.members[0]?.nativeSessionId ? [[this.key(team.members[0].hostId, team.members[0].providerId, team.members[0].nativeSessionId), team] as const] : []));
    const own = new Set(this.staff(hostId, call.owner).map(team => team.id));
    const ownerOf = (providerId: string, nativeSessionId: string): { by: string; id?: string } => {
      const key = this.key(call.host, providerId, nativeSessionId);
      if (!key) return { by: 'session of the person' };
      const bot = bots.get(key), team = subs.get(key);
      if (bot) return { by: bot };
      if (team) {
        const keeper = team.members[1]?.nativeSessionId ? bots.get(this.key(team.members[1].hostId, team.members[1].providerId, team.members[1].nativeSessionId)) : undefined;
        return { by: keeper ? `work session of ${keeper}` : 'work session', ...(own.has(team.id) ? { id: subSessionId(team.id) } : {}) };
      }
      return { by: 'session of the person' };
    };
    return { ...note, online: place.online, ...(place.reconnecting ? { reconnecting: true as const } : {}), ...(place.os ? { os: place.os } : {}),
      ...(place.now ? { now: place.now } : {}), ...(place.trend15m ? { trend15m: place.trend15m } : {}), ...(place.controllerSessions ? { controllerSessions: place.controllerSessions } : {}),
      ...(place.stability ? { stability: place.stability } : {}), ...(summary ? { sessions: sessionLines(summary, ownerOf) } : {}) };
  }
  /** Replaces a Host's note as the calling bot or sub-session, which the history names with its reason. */
  async updateHostNote(hostId: string, call: Call<'update_host_note'>) {
    const self = this.caller(hostId, call.owner);
    return (this.hostNotes ?? fail('Host notes are not available on this Relay.')).write(call.host, { text: call.text, by: { kind: 'bot', id: self.key, name: self.name }, why: call.why });
  }
  /** Where a bot's conversation is, for `read_bot`: any standing bot of the account (the person's bots are not secret from each other). A sub-session is no bot: `readSub` reads it. */
  readSession(hostId: string, call: Call<'bot_session'>): { providerId: string; nativeSessionId: string; status?: string; for?: string; queued_input?: number } {
    const self = this.caller(hostId, call.owner);
    // An answer session reads the conversation it was asked from ("asking") and its bot's main session ("main").
    const own = self.answer && fold(call.bot) === 'asking' ? self.answer.ask!.from : self.answer && fold(call.bot) === 'main' ? self.standing : undefined;
    const bot = own ? undefined : this.named(call.bot, self), found = own ?? (typeof bot === 'object' ? bot.standing : undefined);
    if (!found?.nativeSessionId || found.hostId !== hostId) fail(found ? 'That bot runs on another computer; ask it with message instead.' : NOT_FOUND);
    const current = this.broker.ports.resolveSession(found!.hostId, found!.providerId, found!.nativeSessionId!);
    // Reading another bot also says whether it can answer now.
    return { providerId: current.providerId, nativeSessionId: current.nativeSessionId, ...(!own && typeof bot === 'object' && bot.standing ? this.peer(bot.standing, self.key) : {}) };
  }
}
