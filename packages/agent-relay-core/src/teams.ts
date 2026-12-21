import { createHash } from 'node:crypto';
import type { HostPlaces } from './host-places.js';
import type { BotHostNotes } from './host-notes.js';
import { quarantinedTeam } from './team-quarantine.js';
import { awaitingRestoreReceipt, deliveryView, compactTeamDeliveries, teamNeedsCompaction, unresolvedTeamDelivery, stripPrivateTeamEvidence, validSavedTeam, withoutHeldInput, heldInput, hostView, type SavedTeam } from './team-delivery.js';
import { freeze } from 'immer';
import { randomUUID } from 'node:crypto';
import { committed, plain } from './drafts.js';
export { teamMessageBudgetBytes } from './team-delivery.js';
import type { AttachmentStore } from './attachments.js';
import { accountDirectory, AssistantMessages, type AssistantPorts } from './assistants.js';
import { roomAction, Rooms } from './rooms.js';
import { BotInboxes } from './inboxes.js';
import { recordReceipt } from './message-receipts.js';
import { recordNativeActivity, recordActivity } from './main-session-busy.js';
import { BotCalls } from './bot-calls.js';
import { BotMigrations, type MigrationPorts } from './bot-migration.js';
import { BotAsks } from './bot-asks.js';
import { BotRoutines, boundMainRun, originalMainRun, recordPausedRefusals, type HookCall } from './routines.js';
import { BotReviews } from './bot-review.js';
import { cheapestModel, reviewPrompt } from './review.js';
import { backgroundOptions, resolveBackgroundModel } from './background-model.js';
import { Unattended, memoryUnattended, type UnattendedStore } from './unattended.js';
import { Library, memoryLibrary, type LibraryStore } from './account-library.js';
import { BotPages } from './bot-pages.js';
import { BotBoard } from './bot-board.js';
import { BotChains, ChainApprovalLimitError, editChainId, goalChainId, memoryChains, type Passed, type ChainStore } from './chains.js';
import { chainScope, inChain, seenBefore, stampChain, subSessionId } from './chain-scope.js';
import { actOnBot, stopInTeams } from './audit.js';
import { approveSubSession, revokeSubSession, subSessionCovering, subSessionHasRoom } from './sub-session-approvals.js';
import { TaskGroups, taskAction, taskPresence, taskSettled, withoutUnsettledApproval, type TaskPorts } from './tasks.js';
import { botSubSessions, heldByBackground, taskView, type TaskView, estimateCost, type FirstReplySummary, routineRunChain, type UnattendedState, nativeSessionRefKey, type ReviewLogEntry, type Routine, type TeamAskRequest, type BotMessageResult, type NativeSessionRef, isTeamMember, type Team, type TeamAction, type TeamCreate, type TeamHostCall, type TeamMember, type TeamMessage, type TeamSeat, type TeamPollDelta, type TurnCause, type BotChain, type ChainAction, type ChainView, type BackgroundModelChoices } from '@orchardworks/agent-remote-protocol';

const MODEL_LISTS_MAX_AGE_MS = 5 * 60_000;

export interface TurnLedgers { receipts: Record<string, { id: string; sequence: number; chain: string }>; chains: BotChain[]; unattended: UnattendedState }
export interface TeamBrokerPorts {
  held?(member: { hostId: string; providerId: string; nativeSessionId?: string }): boolean;
  assertWriter?(hostId: string): void;
  /** Timers of the Relay, for what must happen on time: a room's deadline and a member's turn. */
  scheduler?: { setTimeout(callback: () => void, delayMs: number): unknown; clearTimeout(timer: unknown): void };
  resolveSession(hostId: string, providerId: string, anchorNativeId: string): NativeSessionRef;
  assertRecipient?(target: NativeSessionRef): void;
  /** generic: the replacement is a generic succession, which may also change the recipient's provider. */
  assertRecipientSupport?(hostId: string, generic?: boolean): void;
  read(): SavedTeam[];
  change<T>(update: (teams: SavedTeam[], usage?: () => TurnLedgers) => T): Promise<T>;
  createSeat(hostId: string, seat: TeamSeat): Promise<TeamMember>;
  assertHost(hostId: string, providerId: string): void;
  now(): number;
  /** Absent: this Relay has no tasks. */
  tasks?: TaskPorts;
  /** The account's assistants, which message one another on links. */
  assistants?: AssistantPorts;
  /** Where the account's chains are kept; in memory when absent. */
  chains?: ChainStore;
  /** Where the account's unattended settings, usage and provider limits are kept; in memory when absent. */
  unattended?: UnattendedStore;
  /** Where the account's facts about the person and its skills are kept; in memory when absent. */
  library?: LibraryStore;
  /** Where the files bots attach to messages are kept (bots design 3.4); absent, this Relay takes no attachments. */
  attachments?: AttachmentStore;
  /** Where bots can work: the account's Hosts and their folders, read from their Controllers when asked. */
  places?: HostPlaces;
  /** The environment notes of the account's Hosts, which bots read whole and write. */
  hostNotes?: BotHostNotes;
  /** What moving a bot to another Host needs (`bot-migration.ts`); absent, this Relay moves no bot. */
  migration?: MigrationPorts;
  /** A chain passed one of the person's thresholds: remind the person that this session, the chain's first bot, needs them, once per identity. */
  alertChain?(session: { hostId: string; providerId: string; nativeSessionId: string }, identity: string): void;
}
type StoredRecipientAnchor = Pick<TeamMember, 'hostId' | 'providerId' | 'nativeSessionId'>;
const fail = (message: string): never => { throw new Error(message); };

const unavailableTasks = 'Tasks are unavailable on this Relay.';
const unavailableAssistants = 'Assistant messages are unavailable on this Relay.';
const unavailableMoves = 'Moving bots is unavailable on this Relay.';
const tasksUpgrade = 'Update the Controller to use tasks.';
const find = (teams: SavedTeam[], id: string) => teams.find(team => team.id === id) ?? fail('Team not found.');
const member = (team: Team, id: string) => team.members.find(item => item.id === id) ?? fail('Team member not found.');
const active = (team: Team) => { if (team.status !== 'active') fail('Team is not active.'); };
function touch(team: Team, now: number) { team.revision++; team.updatedAt = now; }
/** How often a Host's poll may run the account-wide check for retired bots' sub-sessions. */
export const RETIRED_CHECK_MS = 60_000;
/** A Host's Team call slower than this is logged. */
const SLOW_HOST_CALL_MS = 500;
/** How long a seat that is not ready is provisioned again after each try: 5 s, then three times longer each time, at most 5 minutes. */
export const seatRetryMs = (attempts: number) => Math.min(5_000 * 3 ** Math.max(0, attempts - 1), 300_000);
/** A sub-session whose session has not started this long after it was created stops retrying and waits for its bot or the person. */
export const SUB_SESSION_START_DEADLINE_MS = 15 * 60_000;
// A legacy task already waiting on uncertain creation needs independent reconciliation.
const unready = (team: SavedTeam) => team.status === 'active' && (!team.task || team.task.state === 'working') && team.members.some(item => item.creation === 'reserved' || item.creation === 'unknown');
/** What a Host's delta poll was last sent of one Team: its shared projection, its members' sessions, and its text when it was projected anew. */
interface PolledTeam { base: Team; seats: string; text?: string }
/** Queued input that never ran can still be reported undelivered when its recipient is stopped. */
const withdrawable = (message: TeamMessage, outcome: string) => message.status === 'accepted' && message.acceptance === 'queued' && outcome === 'rejected';
/** What a seat reports of its session (busy or idle, a pending interaction, how long its step and turn ran), applied to its Team. */
function applyPresence(team: SavedTeam, self: TeamMember, call: Extract<TeamHostCall, { action: 'presence' }>, now: number): Team['status'] {
  if (team.inbox && team.status !== 'active') return team.status;
  const before = self.activity;
  if (team.task) { self.activity = call.activity; taskPresence(team, self, before, call.interaction, now); if (before !== call.activity) self.updatedAt = now; return team.status; }
  // A bot's session waits on the person while an interaction is pending; the other bots read it.
  if (team.inbox && !!team.inbox.waiting !== !!call.interaction) { if (call.interaction) team.inbox.waiting = true; else delete team.inbox.waiting; self.updatedAt = now; }
  if (call.nativeRuns) recordNativeActivity(team, self, now, call.nativeRuns);
  recordActivity(team, self, call.activity, now, call.stepForMs, call.turnForMs);
  if (self.activity === call.activity) return team.status; self.activity = call.activity; self.updatedAt = now; return team.status;
}
/** Membership authority and durable mailboxes; provider execution stays on Controllers. */
export class TeamBroker {
  /** Only one main turn belongs to a routine on its own bot. Concurrent copies share its accounting. */
  private readonly mainReports = new Map<string, Promise<{ chain: string }>>();
  private creating = new Map<string, Promise<Team>>();
  /** When a Host's poll last ran the retired-bots check; it starts before any clock so the first poll runs it. */
  private retiredCheckedAt = Number.NEGATIVE_INFINITY;
  /** Teams with a seat that is not ready, and when each is provisioned again; read from the state at the first poll after a start. */
  private unreadySeats?: Map<string, { attempts: number; nextAt: number }>;
  private retryingSeats = false;
  private readonly tasks?: TaskGroups;
  private readonly assistants?: AssistantMessages;
  private readonly rooms?: Rooms;
  private readonly inboxes?: BotInboxes;
  private readonly bots?: BotCalls;
  private readonly work?: BotRoutines;
  private readonly asks?: BotAsks;
  private readonly reviews?: BotReviews;
  /** Moves of bots to other Hosts; absent where the Relay has no bots or no migration ports. */
  readonly migrations?: BotMigrations;
  private memoryReceipts: TurnLedgers['receipts'] = {};
  private chainCommit = Promise.resolve();
  private readonly chainStore: ChainStore;
  private readonly unattendedStore: UnattendedStore;
  readonly chains: BotChains;
  readonly unattended: Unattended;
  readonly library: Library;
  constructor(private readonly ports: TeamBrokerPorts) {
    const key = (session: { hostId: string; providerId: string; nativeSessionId: string }) => { try { return nativeSessionRefKey(ports.resolveSession(session.hostId, session.providerId, session.nativeSessionId)); } catch { return undefined; } };
    this.unattended = new Unattended(this.unattendedStore = ports.unattended ?? memoryUnattended(), () => ports.now());
    this.library = new Library(ports.library ?? memoryLibrary(), () => ports.now());
    this.chains = new BotChains(this.chainStore = ports.chains ?? memoryChains(), () => ports.now(), (a, b) => { const left = key(a); return left !== undefined && left === key(b); },
      (chain, passed) => {
        // The reminder names the bot that started the chain, or the latest of its bots still there when that one is gone.
        const session = [chain.bot, ...[...chain.bots].reverse()].map(bot => this.botSession(bot)).find(Boolean);
        if (session) for (const item of passed) ports.alertChain?.(session, `chain:${chain.id}:${item}`); });
    if (ports.tasks) this.tasks = new TaskGroups({ ports, change: update => this.change(update), provision: (teamId, memberId) => this.provision(teamId, memberId) }, ports.tasks);
    if (ports.assistants) {
      const lent = { ports, change: <T>(update: (teams: SavedTeam[]) => T) => this.change(update), provision: (teamId: string, memberId: string) => this.provision(teamId, memberId) };
      this.inboxes = new BotInboxes(lent, ports.assistants, providerId => this.library.context(providerId, this.unattended.settings().timeZone), () => this.work?.arm()); this.assistants = new AssistantMessages(lent, ports.assistants, this.inboxes); this.rooms = new Rooms(lent, ports.assistants);
      const workerProvider = (owner: string) => this.prefersCodex() ? 'codex' : owner;
      this.work = new BotRoutines(lent, this.inboxes, this.chains, { zone: () => this.unattended.zone(), nameOf: key => accountDirectory(ports.assistants!.groups()).find(item => item.key === key)?.name,
        review: { available: (hostId, providerId) => ports.tasks?.readOnly?.(hostId, providerId) === true, on: () => this.unattended.settings().reflection !== false,
          owners: () => accountDirectory(ports.assistants!.groups()).filter(bot => bot.key.startsWith('b_')),
          provider: workerProvider,
          models: async (owner, provider = workerProvider(owner.providerId)) => {
            // Native ids are local to a provider. Only a session on the worker's Host can describe the models it offers.
            const seat = provider === owner.providerId && owner.nativeSessionId ? owner : accountDirectory(ports.assistants!.groups())
              .find(bot => bot.hostId === owner.hostId && bot.providerId === provider);
            return seat?.nativeSessionId ? ports.assistants!.models?.(owner.hostId, provider, seat.nativeSessionId) : undefined;
          },
          settings: () => this.unattended.settings(),
          prompt: (inbox, lastAt) => {
            const bot = accountDirectory(ports.assistants!.groups()).find(item => item.key === inbox.inbox!.botId), library = this.library.view();
            return reviewPrompt({ bot: bot?.name ?? 'the assistant', memory: bot?.memory ?? [], about: this.library.sharedTiers().profile, skills: library.skills, ...(lastAt ? { lastAt: new Date(lastAt).toISOString() } : {}) });
          } },
        refuse: (inbox, routine, now) => this.unattended.refuse(inbox.inbox!.botId, `${inbox.members[0]!.hostId}/${this.prefersCodex() || routine.id === 'communication' || routine.id === 'delegations' ? 'codex' : inbox.members[0]!.providerId}`, routine, now),
        started: bot => this.unattended.countRun(bot),
        startSub: async start => { const created = await (this.tasks ?? fail(unavailableTasks)).create(start.hostId, { owner: { providerId: start.providerId, nativeSessionId: start.nativeSessionId, title: start.title }, operationId: start.operationId,
          name: start.name.slice(0, 120), prompt: start.prompt, ...(start.workerProvider || this.prefersCodex() ? { provider: start.workerProvider ?? 'codex' } : {}), ...(start.model ? { model: start.model } : {}), ...(start.workspace ? { workspace: start.workspace } : {}) }, { routine: true, ...(start.review ? { review: true } : start.triage ? { triage: true } : start.quiet ? { quiet: true } : {}) });
          // A session that could not be created (a provider that cannot run read only, say) fails the run with the Host's reason, and the sub-session ends.
          const team = this.ports.read().find(item => item.id === created.taskId), seat = team?.members[0];
          if (team && seat && (seat.creation === 'unknown' || seat.creation === 'abandoned')) {
            const reason = (seat as { error?: string }).error ?? 'The sub-session could not be created.';
            await this.change(teams => { const own = find(teams, team.id); if (own.task?.state !== 'ended') taskAction(own, this.ports.now(), 'chain'); }).catch(() => undefined);
            throw new Error(reason);
          }
        } });
      this.asks = new BotAsks(lent, ports.assistants, this.chains, this.inboxes);
      if (this.tasks) this.bots = new BotCalls(lent, ports.assistants, this.tasks, this.assistants, this.inboxes, this.rooms, this.work, new BotBoard(lent, this.inboxes, this.work), this.asks, new BotPages(lent, this.inboxes), ports.places, ports.hostNotes, botId => this.unattended.settings().bots?.[botId]?.paused === true || this.unattended.settings().paused === true, this.unattended);
      if (this.bots && ports.migration) { const bots = this.bots; this.migrations = new BotMigrations(lent, ports.assistants, this.inboxes, this.assistants, ports.migration, (hostId, owner) => bots.mainBot(hostId, owner)); }
      this.reviews = new BotReviews(lent, ports.assistants, this.library, { reviewCaller: (hostId, owner) => this.bots?.reviewCaller(hostId, owner), noteRun: (chain, reason) => this.work!.noteRun(chain, reason), libraryChanged: () => this.libraryChanged() });
      this.rooms.arm(); this.work.arm(); this.asks.arm();
    }
  }
  /** How long the person waits for a bot's first word, over the latest turns they started; none before the first, or for no bot. */
  firstReply(botId: string): FirstReplySummary | undefined {
    const bot = this.ports.assistants ? accountDirectory(this.ports.assistants.groups()).find(item => item.key === botId) : undefined;
    return bot && this.inboxes?.firstReply(bot);
  }
  private async change<T>(update: (teams: SavedTeam[], usage?: () => TurnLedgers) => T): Promise<T> {
    let memory: TurnLedgers | undefined;
    const inMemory = () => {
      if (!this.chainStore.publishMemory || !this.unattendedStore.publishMemory) throw new Error('Persistent turn ledgers require a shared commit.');
      return memory ??= structuredClone({ receipts: this.memoryReceipts, chains: [...this.chainStore.read()], unattended: this.unattendedStore.read() });
    };
    const value = await this.ports.change((teams, usage) => {
      // teams is a draft: compaction reads the plain Teams and drafts only those it changes.
      const compact = () => plain(teams).forEach((team, index) => {
        const now = this.ports.now();
        if (teamNeedsCompaction(team, now)) compactTeamDeliveries(teams[index]!, now);
      });
      compact();
      const seen = seenBefore(plain(teams));
      const result = update(teams, usage ?? inMemory);
      stampChain(seen, teams);
      compact();
      return result;
    });
    if (memory) { this.memoryReceipts = memory.receipts; this.chainStore.publishMemory!(memory.chains); this.unattendedStore.publishMemory!(memory.unattended); }
    return value;
  }
  /**
   * A Team as clients and Hosts read it. What depends on the Team alone is computed once per committed Team (committed Teams are frozen,
   * so one identity is one content) and shared, frozen; the members' current sessions, which handoffs change outside the Team, are
   * resolved on every read.
   */
  private project(source: SavedTeam): Team {
    const { base, members } = this.projectParts(source);
    return { ...base, members };
  }
  /** `project` in its two parts: what the Team alone decides (shared while the committed Team is the same) and its members as they are now. */
  private projectParts(source: SavedTeam): { base: Team; members: Team['members']; shared: boolean } {
    const saved = plain(source);
    let base = Object.isFrozen(saved) ? this.projections.get(saved) : undefined;
    if (!base) {
      const visible = stripPrivateTeamEvidence(saved);
      const team: Team = structuredClone({ ...visible, messages: deliveryView(visible.messages) });
      if (team.task) team.task.subSessionId = subSessionId(team.id);
      const unresolved = (saved.deliveryReceipts ?? []).flatMap(receipt => {
        if (receipt.status !== 'accepted' || receipt.acceptance !== undefined) return [];
        const { fingerprint: _hash, settledAt: _time, acceptance: _disposition, ...evidence } = receipt;
        return [{ ...evidence, status: receipt.status }];
      });
      if (unresolved.length) team.unresolvedReceipts = structuredClone(unresolved);
      base = freeze(team, true);
      if (Object.isFrozen(saved)) this.projections.set(saved, base);
    }
    const members = base.members.map((recipient, index) => {
      const anchor = saved.members[index]!;
      if (!anchor.nativeSessionId) return recipient;
      try { const current = this.resolveRecipientFromAnchor(anchor); return current.providerId === recipient.providerId && current.nativeSessionId === recipient.nativeSessionId ? recipient : { ...recipient, providerId: current.providerId, nativeSessionId: current.nativeSessionId }; }
      catch { const { nativeSessionId: _gone, ...rest } = recipient; return rest; }
    });
    return { base, members, shared: Object.isFrozen(saved) };
  }
  /**
   * A poll with a cursor: the Teams whose view changed since the poll that returned that cursor, and the ids that left. What each Host was
   * last sent is kept here, in memory only: a cursor this Relay does not hold (the first poll, a lost answer, a restart) gets every Team.
   * A Team's view is unchanged while its shared projection is the same object and its members' sessions are the same; one projected anew
   * (a held input, a paused bot) is compared by its text.
   */
  private pollDelta(hostId: string, cursor: string, views: Array<{ base: Team; members: Team['members']; shared: boolean }>): TeamPollDelta {
    const known = this.polled.get(hostId), full = !known || cursor !== `${this.pollEpoch}.${known.seq}`;
    const sent = new Map<string, PolledTeam>(), teams: Team[] = [];
    for (const { base, members, shared } of views) {
      const seats = members.map(member => member.nativeSessionId ? `${member.providerId}\n${member.nativeSessionId}` : '').join('\t');
      const before = full ? undefined : known!.sent.get(base.id);
      if (before && before.base === base && before.seats === seats) { sent.set(base.id, before); continue; }
      const view = { ...base, members }, text = shared ? undefined : JSON.stringify(view);
      if (before && text !== undefined && before.text === text) { sent.set(base.id, { ...before, base }); continue; }
      sent.set(base.id, { base, seats, ...(text !== undefined ? { text } : {}) }); teams.push(view);
    }
    const left = full ? [] : [...known!.sent.keys()].filter(id => !sent.has(id));
    const seq = (known?.seq ?? 0) + 1;
    this.polled.set(hostId, { seq, sent });
    return { cursor: `${this.pollEpoch}.${seq}`, ...(full ? { full: true as const } : {}), teams, left };
  }
  /** What each Host's delta polls were last answered with, and the epoch that makes a cursor from before a restart unknown. */
  private readonly polled = new Map<string, { seq: number; sent: Map<string, PolledTeam> }>();
  private readonly pollEpoch = randomUUID();
  /** The part of each committed Team's projection that depends on the Team alone (`project`). */
  private readonly projections = new WeakMap<SavedTeam, Team>();
  /** A Host's view of a committed Team (`hostView`), kept with the Team so its projection is shared too. */
  private readonly hostViews = new WeakMap<SavedTeam, SavedTeam>();
  private hostViewOf(team: SavedTeam): SavedTeam {
    const project = (): SavedTeam => {
      const view = hostView(team);
      if (!team.inbox || team.members[0]?.providerId !== 'codex') return view;
      return { ...view, routineReports: true, messages: team.messages.map(message =>
        (message.status === 'queued' || message.status === 'dispatching') && message.chain && originalMainRun(team, message.id, message.chain, message.createdAt)
          ? { ...message, routineTurn: true } : message) };
    };
    if (!Object.isFrozen(team)) return project();
    let view = this.hostViews.get(team);
    if (!view) { view = freeze(project(), true); this.hostViews.set(team, view); }
    return view;
  }
  /** The session that holds the member's role now, which a handoff may have moved to another provider. */
  private resolveRecipientFromAnchor(anchor: StoredRecipientAnchor): NativeSessionRef {
    if (!anchor.nativeSessionId) fail('Team recipient is unavailable.');
    return this.ports.resolveSession(anchor.hostId, anchor.providerId, anchor.nativeSessionId!);
  }
  hasUnsettledRecipient(target: NativeSessionRef): boolean {
    return this.ports.read().some(team => [...team.messages, ...(team.deliveryReceipts ?? [])].some(message => {
      if (!unresolvedTeamDelivery(message)) return false;
      if (message.resolvedTarget) return nativeSessionRefKey(message.resolvedTarget) === nativeSessionRefKey(target);
      const seat = member(team, message.to);
      try {
        const actual = this.ports.resolveSession(seat.hostId, target.providerId, target.nativeSessionId);
        if (actual.controllerId !== target.controllerId) return false;
        const anchor = this.ports.resolveSession(seat.hostId, seat.providerId, seat.nativeSessionId!);
        return nativeSessionRefKey(anchor) === nativeSessionRefKey(actual);
      } catch { return true; }
    }));
  }
  readForClient(teamId: string): Team { return this.project(find(this.ports.read(), teamId)); }
  /**
   * `{ teams }` as JSON, for pages that read the list every few seconds. The text is kept and given again while the shown Teams are the same
   * committed Teams and their members' current sessions are the same; any change to either writes it anew.
   */
  clientTeamsBody(shown: (team: SavedTeam) => boolean): string {
    const visible = this.ports.read().filter(shown);
    const current = visible.filter(team => !team.inbox || team.status === 'active');
    const owners = new Set(current.flatMap(team => team.inbox ? [team.inbox.botId] : []));
    const previous = visible.filter(team => team.status === 'archived' && team.inbox?.board && owners.has(team.inbox.botId));
    const saved = [...current, ...previous], views = saved.map(team => this.project(team));
    const sessions = views.map(view => view.members.map(item => `${item.providerId}\n${item.nativeSessionId ?? ''}`).join('\t'));
    const kept = this.clientBody;
    if (kept && kept.teams.length === saved.length && kept.teams.every((team, index) => team === saved[index] && kept.sessions[index] === sessions[index])) return kept.body;
    // Older clients expect the active inbox first. Only board history survives in the archived snapshot.
    const body = JSON.stringify({ teams: views.map((view, index) => index < current.length ? view
      : { ...view, messages: [], inbox: { botId: view.inbox!.botId, board: view.inbox!.board } }) });
    if (saved.every(team => Object.isFrozen(team))) this.clientBody = { teams: saved, sessions, body };
    return body;
  }
  private clientBody?: { teams: SavedTeam[]; sessions: string[]; body: string };
  assertReplacementSupported(target: NativeSessionRef, hostId: string, generic = false): void {
    for (const team of this.ports.read()) for (const seat of team.members) {
      if (seat.hostId === hostId && seat.creation === 'ready' && nativeSessionRefKey(this.resolveRecipientFromAnchor(seat)) === nativeSessionRefKey(target)) this.ports.assertRecipientSupport?.(seat.hostId, generic);
    }
  }
  /** The sub-sessions a bot session started, as its presence counts them (`botSubSessions`), read without copying the Teams; `held` when background work holds one. */
  subSessionsOf(owner: { hostId: string; providerId: string; nativeSessionId: string }): Array<{ view: TaskView; held: boolean }> {
    return botSubSessions(this.ports.read(), owner).map(team => ({ view: taskView(team as Team), held: heldByBackground(team) }));
  }
  list(): Team[] { return this.ports.read().map(saved => {
    const team = structuredClone(saved); compactTeamDeliveries(team, this.ports.now()); return this.project(team);
  }); }
  async action(input: TeamAction): Promise<Team> {
    if (input.action === 'room_post' || input.action === 'close_room') {
      if (!this.rooms) fail(unavailableAssistants);
      const changed = await this.change(teams => { const team = find(teams, input.teamId); roomAction(team, input as Parameters<typeof roomAction>[1], this.ports.now()); return team; });
      this.rooms?.arm();
      return this.project(changed);
    }
    if (input.action === 'stop_sub_session') {
      if (!this.tasks) fail(unavailableTasks);
      return this.project(await this.change(teams => { const team = find(teams, input.teamId); taskAction(team, this.ports.now(), 'person'); return team; }));
    }
    return fail('This action is not available.');
  }
  /** The routines of a standing bot as they stand now. */
  routines(botKey: string): Routine[] { return this.work?.list(botKey) ?? []; }
  /** A webhook call (the public address of an event routine): accepted, or unknown when the token names no routine or its secret is wrong. */
  async fireHook(token: string, payload: string, call: HookCall = {}) { return (this.work ?? fail(unavailableAssistants)).receive(token, payload, call); }
  /** The person runs a routine of a bot now. */
  routineTest(botKey: string, name: string) { return (this.bots ?? fail(unavailableAssistants)).personRoutine({ action: 'routine_test', botId: botKey, name }); }
  /** Asks the Hosts what each provider of the account's bots offers, now; the view shows what was last said. */
  refreshBackgroundModels(): Promise<void> { return this.work?.refreshModelLists() ?? Promise.resolve(); }
  /** What each provider offers for background work, with the cost of a reference run, what automatic would choose, and why it would choose none. */
  private backgroundModels(): Record<string, BackgroundModelChoices> {
    const known = this.work?.knownModelLists(), settings = this.unattended.settings(), out: Record<string, BackgroundModelChoices> = {};
    if (!known) return out;
    const label = (providerId: string) => this.ports.assistants?.providerLabel?.(providerId);
    for (const providerId of new Set([...known.providers, ...Object.keys(settings.backgroundModels ?? {})])) {
      const models = known.lists.get(providerId) ?? [], automatic = cheapestModel(models, settings), resolved = resolveBackgroundModel({ models, account: settings.backgroundModels?.[providerId], prices: settings });
      out[providerId] = { ...(label(providerId) ? { label: label(providerId)! } : {}), listed: models.length > 0, models: backgroundOptions(models, settings),
        ...(automatic.model ? { automatic: automatic.model } : { flag: automatic.flag as 'no priced model' | 'no model list' }),
        resolved: { ...(resolved.model ? { model: resolved.model } : {}), source: resolved.source as 'account' | 'automatic' | 'fallback', ...(resolved.flags ? { flags: resolved.flags } : {}) } };
    }
    return out;
  }
  /** The account's chains, newest first, and the names of the bots they name. */
  chainView(): ChainView {
    const chains = this.chains.list(), wanted = new Set(chains.flatMap(chain => chain.bots)), names: Record<string, string> = {};
    for (const bot of this.ports.assistants ? accountDirectory(this.ports.assistants.groups()) : []) if (wanted.has(bot.key)) names[bot.key] = bot.name;
    const routines: Record<string, Routine[]> = {};
    const reviews: Record<string, ReviewLogEntry[]> = {};
    for (const team of this.ports.read()) if (team.inbox && team.status === 'active' && team.inbox.routines?.length) routines[team.inbox.botId] = this.work?.list(team.inbox.botId) ?? [];
    for (const team of this.ports.read()) if (team.inbox?.reviewLog?.length && team.status === 'active') reviews[team.inbox.botId] = structuredClone(team.inbox.reviewLog);
    void this.unattended.touch()?.catch(() => undefined);
    void this.work?.refreshModelLists(MODEL_LISTS_MAX_AGE_MS).catch(() => undefined);
    const backgroundModels = this.backgroundModels();
    return { chains, names, unattended: { ...this.unattended.view(), ...(this.work ? { backgroundModels, ...(this.prefersCodex() ? { workerProvider: 'codex' } : {}) } : {}) }, library: { ...this.library.view(), ...(this.unattended.settings().timeZone ? { timeZone: this.unattended.settings().timeZone } : {}) }, ...(Object.keys(reviews).length ? { reviews } : {}), thresholds: this.chains.thresholds(), paused: this.ports.read().filter(team => team.status === 'active' && team.inbox?.paused).map(team => team.inbox!.botId), routines };
  }
  /** The person mentions a bot from a conversation: the bot answers in its answer session for that conversation (bots plan 8b). */
  async ask(input: TeamAskRequest): Promise<Team> { return this.project(await (this.asks ?? fail(unavailableAssistants)).ask(input)); }
  private prefersCodex(): boolean { return !!this.library.view().launchPolicy; }
  private permits(provider: string): boolean {
    const policy = this.library.view().launchPolicy;
    return !policy || provider === 'codex' || policy === 'codex-with-claude' && provider === 'claude';
  }
  private delegation<T extends { provider?: string; owner: { providerId: string }; fork?: unknown }>(call: T): T {
    if (!this.prefersCodex()) return call;
    if (call.provider && !this.permits(call.provider)) fail('This account requires Codex. Report the conflict to the person before changing providers.');
    if (call.fork && call.owner.providerId !== (call.provider ?? 'codex')) fail('A fork cannot change providers. Report the conflict and use a separate Codex session.');
    return { ...call, provider: call.provider ?? 'codex' };
  }
  /** The person starts a sub-session beside a conversation (`/side`, bots design 9): its first work is the text; its result shows beside the conversation and reaches no bot. */
  async startBot(input: TeamCreate): Promise<SavedTeam> {
    const tasks = this.tasks ?? fail(unavailableTasks), bot = input.bot ?? fail('A sub-session needs a name and its first work.');
    if (this.prefersCodex() && input.fork && input.source.providerId !== 'codex') fail('This account requires Codex. A fork cannot change providers.');
    const created = await tasks.create(input.source.hostId, { owner: { providerId: input.source.providerId, nativeSessionId: input.source.nativeSessionId,
      ...(input.source.title ? { title: input.source.title } : {}) }, operationId: input.operationId, ...(this.prefersCodex() ? { provider: 'codex' } : {}), name: bot.name.slice(0, 120), prompt: bot.mission, ...(input.fork ? { fork: input.fork } : {}) }, { startedBy: 'person' });
    return this.ports.read().find(team => team.id === created.taskId) ?? fail('The sub-session could not be started.');
  }
  /** The person's decision from the audit: stop a chain or a bot's part of it, pause or resume a standing bot, retire a temporary one. */
  async chainAction(action: ChainAction): Promise<unknown> {
    if (action.action === 'stop' || action.action === 'stop_bot') {
      if (!this.chains.list().some(chain => chain.id === action.chainId)) fail('No chain of this account has that id.');
      const botId = action.action === 'stop_bot' ? action.botId : undefined;
      await this.chains.stop(action.chainId, botId);
      const result = await this.change(teams => stopInTeams(teams, action.chainId, botId, this.ports.now()));
      return { chainId: action.chainId, ...(botId ? { botId } : {}), ...result };
    }
    if (action.action === 'stop_all') return (this.bots ?? fail(unavailableAssistants)).personStopAll(action.botId, action.staff === true, action.reason);
    if (action.action === 'revoke_approval') {
      // A sub-session's own copy of the approval ends with it.
      const ended = await this.ports.change(teams => { let count = 0; for (const team of teams) if (revokeSubSession(team, action.chainId, action.cwd)) count++; return count; });
      try { await this.chains.revoke(action.chainId, action.cwd); } catch (error) { if (!ended) throw error; }
      return { chainId: action.chainId, cwd: action.cwd };
    }
    if (action.action === 'set_thresholds') { await this.chains.setThresholds(action.thresholds); return { thresholds: action.thresholds }; }
    if (action.action === 'update_board') {
      // What the bots are told of the person's edit is one chain of its own, caused by the person: not the timer chain the bot ran in last.
      const bots = this.bots ?? fail(unavailableAssistants), scope = chainScope(editChainId(action.botId, this.ports.now()));
      try { return await inChain(scope, () => bots.personUpdateBoard(action.botId, action.items, 'plan' in action ? action.plan : undefined, 'ifItem' in action ? action.ifItem : undefined)); }
      finally { await this.chains.record(scope, { cause: 'person', bot: action.botId }).catch(() => undefined); }
    }
    if (action.action === 'routine_set' || action.action === 'routine_pause' || action.action === 'routine_delete' || action.action === 'routine_test' || action.action === 'routine_rotate_hook') return (this.bots ?? fail(unavailableAssistants)).personRoutine(action);
    if (action.action === 'set_unattended') { const result = await this.unattended.patch(action.patch); if (action.patch.timeZone !== undefined) await this.libraryChanged(); return result; }
    if (action.action === 'launch_policy_set') {
      await this.library.setLaunchPolicy(action.policy);
      await this.libraryChanged();
      return { policy: this.library.view().launchPolicy ?? 'inherit' };
    }
    if (action.action === 'style_set') { await this.library.setStyle(action.style); await this.libraryChanged(); return { style: this.library.view().style ?? '' }; }
    if (action.action === 'review_undo') return (this.reviews ?? fail(unavailableAssistants)).undo(action.botId, action.entry);
    if (action.action === 'about_decide') {
      await this.library.decide(action.proposal, action.decision, action.version);
      if (action.decision === 'approve') await this.libraryChanged();
      return { decision: action.decision };
    }
    if (action.action === 'about_forget') { await this.library.forget(action.fact, action.version); await this.libraryChanged(); return { about: this.library.view().about }; }
    if (action.action === 'about_set') { await this.library.setAbout(action.about, action.version); await this.libraryChanged(); return { about: this.library.view().about }; }
    if (action.action === 'skill_save') { const result = await this.library.saveSkill(undefined, action, undefined, true); await this.libraryChanged(); return result; }
    if (action.action === 'skill_delete') { await this.library.deleteSkill(action.name); await this.libraryChanged(); return { name: action.name }; }
    if (action.action === 'skill_restore') { const result = await this.library.restoreSkill(action.name, action.version); await this.libraryChanged(); return result; }
    if (action.action === 'set_primary') return (this.bots ?? fail(unavailableAssistants)).personSetPrimary(action.botId, action.primary);
    if (action.action === 'set_chief') return (this.bots ?? fail(unavailableAssistants)).personSetChief(action.botId, action.chief);
    if (action.action !== 'pause_bot' && action.action !== 'resume_bot') fail('This action is not available.');
    return this.change(teams => actOnBot(teams, action, this.ports.now()));
  }
  /** The standing bots are told the new shared records at once, as when a mission changes: the message is queued only where their instructions differ. */
  private async libraryChanged(): Promise<void> {
    if (this.ports.assistants && this.inboxes) await this.inboxes.ensure(accountDirectory(this.ports.assistants.groups()));
  }
  /** A bot's reading of the library: one skill in full by name, or the names and descriptions that match the query. */
  private skillsFor(name?: string, query?: string) {
    if (name) { const { history: _history, ...skill } = this.library.get(name) ?? fail(`No skill is named ${name}.`); return { skill }; }
    return { skills: this.library.find(query).map(({ name, description, version, by }) => ({ name, description, version, ...(by ? { by } : {}) })) };
  }
  /** Where a bot's main session is: a standing bot's view. */
  private botSession(botId: string): { hostId: string; providerId: string; nativeSessionId: string } | undefined {
    const standing = this.ports.assistants ? accountDirectory(this.ports.assistants.groups()).find(bot => bot.key === botId) : undefined;
    if (standing) return { hostId: standing.hostId, providerId: standing.providerId, nativeSessionId: standing.nativeSessionId };
    return undefined;
  }
  /** Runs a bot's call in the chain of the turn it is made in, then adds what it did to the chain (bots design 7). */
  private async chained<T>(hostId: string, owner: { providerId: string; nativeSessionId: string }, cause: TurnCause | undefined, run: () => Promise<T>, stopped?: (reason: string) => T): Promise<T> {
    const bot = this.bots ? (() => { try { return this.bots!.callerKey(hostId, owner); } catch { return undefined; } })() : undefined;
    if (!bot) return run();
    const found = this.chains.find(this.ports.read(), { hostId, ...owner }, cause), scope = chainScope(found.id);
    if (this.chains.stopped(found.id, bot)) {
      const reason = 'The person stopped this work. Do not go on with it; when the person writes to you, tell them where it stands.';
      return stopped ? stopped(reason) : fail(reason);
    }
    try { return await inChain(scope, run); }
    finally { await this.chains.record(scope, { cause: found.cause, bot }).catch(() => undefined); }
  }
  /** Inside the receipt's commit, after the worker and report id have been checked. Only alerts and timers wait for publication. */
  private chargeSubTurn(teams: SavedTeam[], team: SavedTeam, usage: () => TurnLedgers, call: Extract<TeamHostCall, { action: 'sub_turn_end' }>, published: Array<() => void>) {
    const worker = team.members[0]!, seat = team.members[1]!, goal = team.task?.goal, run = routineRunChain(team);
    const worked = { hostId: worker.hostId, providerId: worker.providerId, nativeSessionId: worker.nativeSessionId ?? '' };
    const found = run ? { id: run, cause: 'routine' as const } : goal ? { id: goalChainId(team.id, goal.startedAt), cause: 'goal' as const }
      : worker.nativeSessionId && (call.tokens || call.usage) ? this.chains.known(plain(teams), worked, call.cause ?? { kind: 'framed' }) : undefined;
    if (!found) return;
    const estimate = estimateCost(call.usage, call.tokens ?? 0, this.unattended.settings());
    const used = { tools: call.tools, tokens: estimate.tokens, usd: estimate.usd, flags: estimate.flags };
    let bot = run ? this.chains.list().find(chain => chain.id === run)?.bot : undefined;
    if (!bot && seat) {
      try { bot = this.bots?.callerKey(seat.hostId, { providerId: seat.providerId, nativeSessionId: seat.nativeSessionId ?? '' }); }
      catch { /* A personal task may have no standing bot. */ }
    }
    const unattended = !!run || !!goal || this.chains.unattended(found.id);
    if (bot) {
      const draft = usage();
      const crossed = this.chains.stage(draft.chains, chainScope(found.id), { cause: found.cause, bot }, { tokens: used.tokens, estimatedUsd: used.usd });
      if (crossed) published.push(() => this.chains.notify(crossed));
      if (unattended) {
        this.unattended.stage(draft.unattended, bot, estimate, call.usage?.model);
        const session = this.botSession(bot);
        if (session) for (const item of this.unattended.tripped(draft.unattended)) {
          const day = this.unattended.view().day;
          published.push(() => this.ports.alertChain?.(session, `budget:${item.scope}:${item.period}:${item.period === 'day' ? day : day.slice(0, 7)}`));
        }
        if (goal && !run) {
          const halt = this.unattended.halt(bot, `${worker.hostId}/${worker.providerId}`, this.ports.now(), draft.unattended);
          return { used, halt };
        }
      }
    }
    if (run) {
      const reason = call.outcome === 'finished' ? team.task?.result?.text ?? call.text : call.text;
      if (this.work?.settleTurn(teams, run, used, call.outcome, reason)) published.push(() => this.work?.arm());
    } else if (!goal && unattended && bot) this.chains.leave(teams, worked);
    return { used };
  }
  /** A native terminal receipt can outlive both the latest seat claim and the short delivery history. */
  private async routineTurn(hostId: string, call: Extract<TeamHostCall, { action: 'routine_turn' | 'routine_ack' }>, assertCurrent: () => void) {
    let crossed: Passed[] = [];
    const result = await this.change((teams, account) => {
      assertCurrent();
      const team = teams.find(item => item.id === call.teamId), seat = team?.members[0], now = this.ports.now();
      if (!team?.inbox || !seat || (team.status !== 'active' && team.status !== 'archived') || seat.id !== call.memberId || seat.hostId !== hostId ||
          seat.creation !== 'ready' || call.target.providerId !== 'codex') return 'unverified';
      const binding = team.routineInputs?.find(row => row.chain === call.chain);
      if (!binding) return call.action === 'routine_ack' ? 'cleared' : 'unverified';
      // The seat authenticates the Host. The claim pins its Controller installation, a different ID, even after succession.
      if (binding.inputId !== call.inputId || nativeSessionRefKey(binding.target) !== nativeSessionRefKey(call.target) || !call.turnId) return 'unverified';
      const found = boundMainRun(teams, team, call.messageId, call.chain, binding.createdAt);
      // A long-disconnected Controller can acknowledge after the history window rotated. Only a committed terminal
      // marker and the original message identity permit cleanup. Older bindings still require their retained run.
      if (binding.messageId !== undefined ? binding.messageId !== call.messageId : !found) return 'unverified';
      if (call.action === 'routine_ack') {
        if (binding.settledTurn !== call.turnId || found && (found.run.endedAt === undefined ||
            found.run.wokenTurnEndedAt !== found.run.endedAt || !['done', 'failed'].includes(found.run.state))) return 'unverified';
        team.routineInputs = team.routineInputs!.filter(row => row.chain !== call.chain);
        if (!team.routineInputs.length) delete team.routineInputs;
        return 'cleared';
      }
      if (call.outcome === 'unknown' || !call.idle || call.endedAt < binding.createdAt) return 'unverified';
      if (binding.settledTurn) return binding.settledTurn === call.turnId ? 'duplicate' : 'unverified';
      // The authenticated Host proves idleness of the immutable native target, never of its replacement.
      if (!found || !this.work || !account) return 'unverified';
      const { routine, run } = found;
      if (run.endedAt !== undefined || run.wokenTurnEndedAt !== undefined || run.followOn || run.tokens !== undefined || run.usd !== undefined ||
          (run.state !== 'waiting' && run.state !== 'running')) return 'unverified';
      // Archived seats no longer publish presence. Their last busy bit can predate the verified native end.
      const retired = team.status === 'archived';
      if (!binding.started || call.endedAt > now || !retired && (seat.activity !== 'idle' || team.inbox.waiting) ||
          plain(teams).some(other => routineRunChain(other) === call.chain ||
            other.messages.some(message => message.chain === call.chain || other.id === team.id && message.id === call.messageId) ||
            !(retired && other.id === team.id) && other.members.some(member => member.chain?.id === call.chain && member.activity === 'busy'))) return 'pending';
      const { unattended: ledger, chains: history } = account(), bot = team.inbox.botId;
      const chain = history.find(row => row.id === call.chain);
      if (chain && (chain.cause !== 'routine' || chain.bot !== bot)) return 'unverified';
      const used = estimateCost(call.usage, call.tokens, ledger.settings);
      this.work.finishMain(routine, run, call.endedAt, call.outcome, used, now);
      this.unattended.stage(ledger, bot, used, call.usage?.model, call.endedAt);
      // Expired chains stay expired. A later claim on this session is independent.
      if (chain) crossed = this.chains.countIn(chain, Math.max(chain.updatedAt, call.endedAt), {
        tokens: call.tokens, estimatedUsd: used.usd, ...(call.costUsd !== undefined ? { costUsd: call.costUsd } : {}),
      });
      if (seat.chain?.id === call.chain) delete seat.chain;
      if (retired && !seat.chain) seat.activity = 'idle';
      if (found.owner.id !== team.id) { found.owner.revision++; found.owner.updatedAt = now; }
      binding.settledTurn = call.turnId;
      team.revision++; team.updatedAt = now;
      return 'settled';
    });
    if (result === 'settled') {
      this.work?.arm();
      const day = this.unattended.view().day, session = { hostId, providerId: call.target.providerId, nativeSessionId: call.target.nativeSessionId };
      for (const item of crossed) this.ports.alertChain?.(session, `chain:${call.chain}:${item}`);
      for (const item of this.unattended.tripped()) this.ports.alertChain?.(session,
        `budget:${item.scope}:${item.period}:${item.period === 'day' ? day : day.slice(0, 7)}`);
    }
    return result;
  }
  /** The receipt, both ledgers, routine settlement and leaving the chain are one durable decision. */
  private async settleChain(hostId: string, call: Extract<TeamHostCall, { action: 'chain_turn' }>, assertCurrent: () => void, original?: { id: string; cause: BotChain['cause'] }) {
    const session = { hostId, ...call.owner }, { receipt } = call;
    const key = createHash('sha256').update(JSON.stringify([hostId, session.providerId, session.nativeSessionId])).digest('hex');
    const published: Array<() => void> = [];
    const result = await this.change((teams, usage) => {
      assertCurrent();
      const draft = usage!(), prior = draft.receipts[key];
      if (receipt) {
        if (prior && receipt.sequence <= prior.sequence) {
          if (receipt.sequence === prior.sequence && receipt.id !== prior.id) fail('Conflicting chain receipt.');
          return { chain: prior.chain, duplicate: true, ...(receipt.sequence < prior.sequence ? { stale: true } : {}) };
        }
        if (receipt.sequence !== (prior?.sequence ?? 0) + 1 || receipt.id === prior?.id) fail('Unexpected chain receipt.');
      }
      const bot = (this.bots ?? fail(unavailableAssistants)).callerKey(hostId, call.owner);
      const found = original ?? this.chains.find(plain(teams), session, call.cause);
      // Automatic continuation has a separate native receipt. It can charge the chain, never end the initiating run.
      const bound = plain(teams).some(team => team.inbox?.botId === bot && team.routineInputs?.some(row => row.chain === found.id && !row.settledTurn));
      if (bound && !receipt) return { chain: found.id, duplicate: true };
      if (receipt) draft.receipts[key] = { ...receipt, chain: found.id };
      const estimate = estimateCost(call.usage, call.tokens, this.unattended.settings());
      const crossed = this.chains.stage(draft.chains, chainScope(found.id), { cause: found.cause, bot },
        { tokens: call.tokens, estimatedUsd: estimate.usd, ...(call.costUsd !== undefined ? { costUsd: call.costUsd } : {}) });
      if (crossed) published.push(() => this.chains.notify(crossed));
      const unattended = this.chains.unattended(found.id);
      if (unattended) {
        this.unattended.stage(draft.unattended, bot, estimate, call.usage?.model);
        const started = this.chains.list().find(chain => chain.id === found.id)?.bot;
        if (!bound && this.work?.settleTurn(teams, found.id, { tokens: estimate.tokens || call.tokens, usd: estimate.usd, flags: estimate.flags },
          'finished', undefined, started !== undefined && started !== bot ? 'other' : 'main')) published.push(() => this.work?.arm());
        const target = this.botSession(bot), day = this.unattended.view().day;
        if (target) for (const item of this.unattended.tripped(draft.unattended))
          published.push(() => this.ports.alertChain?.(target, `budget:${item.scope}:${item.period}:${item.period === 'day' ? day : day.slice(0, 7)}`));
      }
      if (!bound) this.chains.leave(teams, session, original?.id);
      return { chain: found.id, bot, unattended };
    });
    for (const notify of published) notify();
    if ('duplicate' in result) return result;
    if (!result.unattended) {
      const assistant = this.ports.assistants && accountDirectory(this.ports.assistants.groups()).find(item => item.key === result.bot && result.bot!.startsWith('b_'));
      if (assistant) await this.work?.countTurn(assistant).catch(() => undefined);
      if (assistant && call.cause.kind === 'person' && call.firstReplyMs !== undefined) await this.inboxes?.firstReplied(assistant, call.firstReplyMs).catch(() => undefined);
    }
    return { chain: result.chain };
  }
  /**
   * Whether a standing approval covers tool use in this folder: one of the turn's chain, or one the caller holds as a sub-session,
   * whatever chain its turn belongs to. A chain the person stopped answers nothing; a caller that is no bot is covered by nothing.
   */
  private async chainCovers(hostId: string, call: Extract<TeamHostCall, { action: 'chain_approval' }>): Promise<{ allowed: boolean }> {
    const bots = this.bots ?? fail(unavailableAssistants), found = this.chains.known(this.ports.read(), { hostId, ...call.owner }, call.cause), caller = bots.callerOf(hostId, call.owner);
    if (found && this.chains.stopped(found.id, caller.key)) return { allowed: false };
    if (found && await this.chains.covers(found.id, caller.key, call.cwd)) return { allowed: true };
    const sub = caller.subSession;
    if (!sub) return { allowed: false };
    return { allowed: await this.ports.change(teams => {
      const team = teams.find(item => item.id === sub.id), item = team ? subSessionCovering(team, call.cwd) : undefined;
      if (item) item.applied++;
      return !!item;
    }) };
  }
  /**
   * The person's choice "for this chain in this folder". A turn the person began has the chain of their input, started here when it is new.
   * A choice that cannot hold is refused with a code and a reason, never recorded: a turn of no chain (a later request would never find it
   * again), a caller that is no bot's main session, a chain the person stopped, a chain at its limit.
   */
  private async grantChainApproval(hostId: string, call: Extract<TeamHostCall, { action: 'chain_approval' }>): Promise<{ chain: string } | { refused: { code: string; reason: string } }> {
    const refuse = (code: string, reason: string) => ({ refused: { code, reason } });
    const bots = this.bots ?? fail(unavailableAssistants);
    let caller: { key: string; subSession?: SavedTeam };
    try { caller = bots.callerOf(hostId, call.owner); } catch (error) { return refuse('not_a_bot_session', error instanceof Error ? error.message : 'This session is not a bot\'s main session.'); }
    const bot = caller.key, found = this.chains.known(this.ports.read(), { hostId, ...call.owner }, call.cause);
    if (!found) return refuse('chain_unknown', 'This turn belongs to no chain yet, so there is nothing to allow for.');
    if (this.chains.stopped(found.id, bot)) return refuse('chain_stopped', 'You stopped this chain, so a choice for it would not apply.');
    // In a sub-session the choice is also the sub-session's: it must fit there before anything is recorded.
    const sub = caller.subSession ? this.ports.read().find(team => team.id === caller.subSession!.id) : undefined;
    if (sub && !subSessionHasRoom(sub, call.cwd)) return refuse('chain_approval_limit', 'This sub-session already holds the most standing approvals; revoke one first.');
    try { await this.chains.approve(found.id, { cause: found.cause, bot }, call.cwd); }
    catch (error) { if (error instanceof ChainApprovalLimitError) return refuse('chain_approval_limit', error.message); throw error; }
    if (sub) await this.ports.change(teams => { const team = teams.find(item => item.id === sub.id); if (team) approveSubSession(team, call.cwd, found.id, this.ports.now()); });
    return { chain: found.id };
  }

  /** A Host's Team call; one that takes longer than `SLOW_HOST_CALL_MS` is logged with its action, so a slow path is named when the Relay is loaded. */
  async hostCall(hostId: string, call: TeamHostCall, assertCurrent: () => void = () => {}): Promise<unknown> {
    const started = Date.now();
    try { return await this.hostCallOnce(hostId, call, () => { assertCurrent(); this.ports.assertWriter?.(hostId); }); }
    finally {
      const ms = Date.now() - started;
      if (ms >= SLOW_HOST_CALL_MS) console.log(JSON.stringify({ event: 'team_host_call_slow', action: call.action, ms }));
    }
  }

  private async hostCallOnce(hostId: string, call: TeamHostCall, assertCurrent: () => void): Promise<unknown> {
    assertCurrent();
    // A Controller that does not run tasks never sees them.
    // Quarantined records retain their exact bytes. They could not pass the restore filter.
    const visible = (team: SavedTeam) => !((call.action === 'poll' || call.action === 'claim') && (team.inbox || team.task?.review) && quarantinedTeam(team))
      && (!team.task || this.ports.tasks?.capable(hostId) === true)
      && (!team.link && !team.room && !team.inbox && !team.ask || this.ports.assistants?.capable(hostId) === true);
    // Every Host polls every few seconds; ending retired bots' sub-sessions is account-wide work, so it runs at most once a minute.
    if (call.action === 'poll' && this.ports.now() - this.retiredCheckedAt >= RETIRED_CHECK_MS) {
      this.retiredCheckedAt = this.ports.now();
      await this.bots?.reconcileSubSessions().catch(() => undefined);
    }
    // A Host that polls is connected and current: the seats on it that are not ready are provisioned again, without holding up its poll.
    if (call.action === 'poll') void this.retrySeats(hostId).catch(() => undefined);
    if (call.action === 'poll') {
      const now = this.ports.now(), shown = this.ports.read().filter(team => (team.status !== 'archived' || team.inbox && (team.routineInputs?.length || team.messages.some(unresolvedTeamDelivery))) && visible(team) && team.members.some(item => item.hostId === hostId && item.creation === 'ready'))
        // A paused bot's messages wait on the Relay until the person resumes it.
        .map(team => team.inbox?.paused ? { ...team, messages: team.messages.filter(message => message.status !== 'queued') } : withoutUnsettledApproval(team, now))
        .map(team => {
          const paused = team.members.filter(member => member.hostId === hostId && this.ports.held?.(member));
          if (!paused.length) return team;
          const task = team.task && paused.some(member => member.role === 'leader') && team.task.goal?.want === 'active'
            ? { ...team.task, goalRevision: undefined } : team.task;
          return { ...team, task, messages: team.messages.filter(message => message.status !== 'queued' || !paused.some(member => member.id === message.to)) };
        });
      // A held input goes with the next input of its session, whichever team that input comes from.
      const sessionOf = (team: SavedTeam, memberId: string) => { const seat = team.members.find(item => item.id === memberId); return seat?.nativeSessionId ? `${seat.hostId}\n${seat.providerId}\n${seat.nativeSessionId}` : undefined; };
      const given = new Set(shown.flatMap(team => team.messages.filter(message => message.status === 'queued' && !heldInput(message, now)).map(message => sessionOf(team, message.to)).filter(key => key !== undefined)));
      const views = shown.map(team => this.projectParts(this.hostViewOf(withoutHeldInput(team, now, memberId => given.has(sessionOf(team, memberId) ?? '')))));
      if (call.cursor === undefined) return views.map(({ base, members }) => ({ ...base, members }));
      return this.pollDelta(hostId, call.cursor, views);
    }
    // The Host's sessions that are bots: they get the bots' tools and standing instructions. Bots another bot created join their group here.
    if (call.action === 'bot_enablement') {
      if (!this.assistants) return { bots: [] };
      await this.inboxes!.place(hostId);
      await this.inboxes!.ensure(this.assistants.hostBots(hostId));
      return { bots: this.assistants.bots(hostId), library: { ...this.library.share(this.unattended.settings().timeZone) } };
    }
    if ((call.action === 'create_sub_session' || call.action === 'send_to_sub_session' || call.action === 'sub_session_goal' && ['set', 'resume'].includes(call.op))
        && this.ports.held?.({ hostId, ...call.owner })) fail('Delegation is paused for maintenance.');
    if (call.action === 'create_sub_session') { const bots = this.bots ?? fail(unavailableAssistants); return this.chained(hostId, call.owner, call.cause, () => bots.createSub(hostId, this.delegation(call))); }
    if (call.action === 'send_to_sub_session') { const bots = this.bots ?? fail(unavailableAssistants); return this.chained(hostId, call.owner, call.cause, () => bots.sendSub(hostId, call)); }
    if (call.action === 'get_sub_session_status') return (this.bots ?? fail(unavailableAssistants)).subStatus(hostId, call);
    if (call.action === 'stop_sub_session') return (this.bots ?? fail(unavailableAssistants)).stopSub(hostId, call);
    if (call.action === 'sub_update') return (this.bots ?? fail(unavailableAssistants)).subUpdate(hostId, call);
    if (call.action === 'sub_session_goal') return this.chained(hostId, call.owner, call.cause, () => (this.bots ?? fail(unavailableAssistants)).setSubGoal(hostId, call));
    if (call.action === 'sub_goal_update') return (this.bots ?? fail(unavailableAssistants)).subGoalUpdate(hostId, call);
    if (call.action === 'sub_goal_failed') { assertCurrent(); return (this.tasks ?? fail(unavailableTasks)).goalFailed(hostId, call); }
    if (call.action === 'sub_turn_end') {
      assertCurrent();
      const published: Array<() => void> = [];
      const result = await (this.bots ?? fail(unavailableAssistants)).subTurnEnd(hostId, call,
        (teams, team, usage) => { assertCurrent(); return this.chargeSubTurn(teams, team, usage, call, published); });
      for (const notify of published) notify();
      return result;
    }
    if (call.action === 'sub_told') { assertCurrent(); return (this.tasks ?? fail(unavailableTasks)).tell(hostId, call); }
    if (call.action === 'stop_all') return (this.bots ?? fail(unavailableAssistants)).stopAll(hostId, call);
    if (call.action === 'stop_report') { assertCurrent(); return (this.bots ?? fail(unavailableAssistants)).stopReport(call); }
    if (call.action === 'bot_restarted') return (this.bots ?? fail(unavailableAssistants)).restarted(hostId, call);
    if (call.action === 'sub_background') { assertCurrent(); return (this.tasks ?? fail(unavailableTasks)).backgroundEnded(hostId, call); }
    if (call.action === 'sub_restarted') { assertCurrent(); return (this.tasks ?? fail(unavailableTasks)).restarted(hostId, call); }
    if (call.action === 'create_bot') { const bots = this.bots ?? fail(unavailableAssistants); return this.chained(hostId, call.owner, call.cause, () => bots.create(hostId, this.delegation(call))); }
    if (call.action === 'bot_message') { const bots = this.bots ?? fail(unavailableAssistants); return this.chained<BotMessageResult>(hostId, call.owner, call.cause, () => bots.message(hostId, call), reason => ({ outcome: 'forbidden', reason })); }
    if (call.action === 'attachment_begin' || call.action === 'attachment_chunk' || call.action === 'attachment_finish' || call.action === 'attachment_read') return (this.bots ?? fail(unavailableAssistants)).attachment(hostId, call);
    if (call.action === 'bot_reply') { const bots = this.bots ?? fail(unavailableAssistants); return this.chained<BotMessageResult>(hostId, call.owner, call.cause, () => bots.reply(hostId, call), reason => ({ outcome: 'forbidden', reason })); }
    if (call.action === 'bot_answer') return (this.asks ?? fail(unavailableAssistants)).answer(hostId, call);
    if (call.action === 'bot_told') { const bots = this.bots ?? fail(unavailableAssistants); return this.chained<BotMessageResult>(hostId, call.owner, call.cause, () => bots.told(hostId, call), reason => ({ outcome: 'forbidden', reason })); }
    if (call.action === 'result_turn') {
      const key = this.bots?.callerKey(hostId, call.owner);
      const bot = key?.startsWith('b_') && this.ports.assistants && accountDirectory(this.ports.assistants.groups()).find(item => item.key === key);
      if (bot) await this.work?.reviewResults(bot, hostId, call);
      return {};
    }
    if (call.action === 'routine_turn' || call.action === 'routine_ack') return this.routineTurn(hostId, call, assertCurrent);
    if (call.action === 'chain_turn') {
      const found = !call.receipt && call.cause.kind === 'framed' ? this.chains.known(this.ports.read(), { hostId, ...call.owner }, call.cause) : undefined;
      const original = found && this.ports.read().some(team => team.inbox?.botId === this.bots?.callerKey(hostId, call.owner) &&
        team.inbox?.routines?.some(routine => routine.runs.some(run => run.chain === found.id))) ? found : undefined;
      const usage = call.usage;
      const key = original && JSON.stringify([original.id, hostId, call.owner.providerId, call.owner.nativeSessionId, call.tokens, call.costUsd,
        usage?.model, usage?.input, usage?.cachedInput, usage?.cacheCreation, usage?.output]);
      const pending = key && this.mainReports.get(key);
      if (pending) return pending;
      const settled = this.chainCommit.then(() => this.settleChain(hostId, call, assertCurrent, original));
      if (key) {
        this.mainReports.set(key, settled);
        const clear = () => this.mainReports.delete(key);
        void settled.then(clear, clear);
      }
      this.chainCommit = settled.then(() => {}, () => {});
      return settled;
    }
    if (call.action === 'provider_limit') {
      const bots = this.bots ?? fail(unavailableAssistants), bot = bots.callerKey(hostId, call.owner), provider = `${hostId}/${call.owner.providerId}`;
      await this.unattended.setLimit(provider, call.resetsAt);
      const session = this.botSession(bot);
      if (session) this.ports.alertChain?.(session, `limit:${provider}:${call.resetsAt ?? Math.floor(this.ports.now() / 3_600_000)}`);
      return { provider };
    }
    if (call.action === 'chain_approval') return call.grant ? this.grantChainApproval(hostId, call) : this.chainCovers(hostId, call);
    if (call.action === 'set_routine') { const bots = this.bots ?? fail(unavailableAssistants), found = this.chains.find(this.ports.read(), { hostId, ...call.owner }, call.cause); return bots.setRoutine(hostId, call, this.chains.unattended(found.id)); }
    if (call.action === 'list_routines') return (this.bots ?? fail(unavailableAssistants)).listRoutines(hostId, call);
    if (call.action === 'read_usage') return (this.bots ?? fail(unavailableAssistants)).readUsage(hostId, call);
    if (call.action === 'pause_routine') return (this.bots ?? fail(unavailableAssistants)).pauseRoutine(hostId, call);
    if (call.action === 'delete_routine') return (this.bots ?? fail(unavailableAssistants)).deleteRoutine(hostId, call);
    if (call.action === 'board') return (this.bots ?? fail(unavailableAssistants)).readBoard(hostId, call);
    if (call.action === 'update_board') return (this.bots ?? fail(unavailableAssistants)).updateBoard(hostId, call);
    if (call.action === 'write_page') return (this.bots ?? fail(unavailableAssistants)).writePage(hostId, call);
    if (call.action === 'read_page') return (this.bots ?? fail(unavailableAssistants)).readPage(hostId, call);
    if (call.action === 'remember') return (this.bots ?? fail(unavailableAssistants)).remember(hostId, call);
    if (call.action === 'forget') return (this.bots ?? fail(unavailableAssistants)).forget(hostId, call);
    if (call.action === 'recall') return (this.bots ?? fail(unavailableAssistants)).recall(hostId, call, this.library.sharedTiers());
    if (call.action === 'remember_about_person' || call.action === 'forget_about_person') {
      const bot = (this.bots ?? fail(unavailableAssistants)).standingCaller(hostId, call.owner);
      return this.library.propose(bot, call.action === 'forget_about_person' ? { fact: call.fact }
        : { text: call.text, tier: call.tier ?? 'note', replace: call.replace, days: call.days });
    }
    if (call.action === 'list_skills') { const bots = this.bots ?? fail(unavailableAssistants); if (!bots.reviewCaller(hostId, call.owner)) bots.standingCaller(hostId, call.owner); return this.skillsFor(call.name, call.query); }
    if (call.action === 'wake_main') { const caller = (this.bots ?? fail(unavailableAssistants)).triageCaller(hostId, call.owner) ?? fail('Only a work triage or an event run wakes the main session.'); return this.work!.wake(caller.bot, routineRunChain(caller.team)!, call.reason, call.text); }
    if (call.action === 'record_review') return (this.reviews ?? fail(unavailableAssistants)).record(hostId, call);
    if (call.action === 'save_skill') { const by = (this.bots ?? fail(unavailableAssistants)).standingCaller(hostId, call.owner).name, result = await this.library.saveSkill(by, call, call.baseVersion); await this.libraryChanged(); await this.bots!.knowsLists(hostId, call.owner, { skills: true }); return result; }
    if (call.action === 'skill_library') return { skills: this.library.view().skills.map(({ history: _history, ...skill }) => skill) };
    if (call.action === 'set_chief') return (this.bots ?? fail(unavailableAssistants)).setChief(hostId, call);
    if (call.action === 'update_mission') return (this.bots ?? fail(unavailableAssistants)).updateMission(hostId, call);
    if (call.action === 'report_move_readiness') return (this.migrations ?? fail(unavailableMoves)).readiness(hostId, call);
    if (call.action === 'propose_move') return (this.migrations ?? fail(unavailableMoves)).propose(hostId, call);
    if (call.action === 'read_predecessor') return (this.migrations ?? fail(unavailableMoves)).predecessor(hostId, call);
    if (call.action === 'read_host') return (this.bots ?? fail(unavailableAssistants)).readHost(hostId, call);
    if (call.action === 'update_host_note') return (this.bots ?? fail(unavailableAssistants)).updateHostNote(hostId, call);
    if (call.action === 'list_hosts') return (this.bots ?? fail(unavailableAssistants)).listHosts(hostId, call);
    if (call.action === 'list_bots') return (this.bots ?? fail(unavailableAssistants)).list(hostId, call);
    if (call.action === 'bot_session') return (this.bots ?? fail(unavailableAssistants)).readSession(hostId, call);
    if (call.action === 'read_sub_session') return (this.bots ?? fail(unavailableAssistants)).readSub(hostId, call);
    if (call.action === 'open_room') { const rooms = this.rooms ?? fail(unavailableAssistants); return this.chained(hostId, call.owner, call.cause, () => rooms.open(hostId, call)); }
    if (call.action === 'room_say' || call.action === 'room_pass') return (this.rooms ?? fail(unavailableAssistants)).speak(hostId, call);
    if (call.action === 'list_assistants') return (this.assistants ?? fail(unavailableAssistants)).list(hostId, call);
    if (call.action === 'message_assistant') return (this.assistants ?? fail(unavailableAssistants)).message(hostId, call);
    if (call.action === 'presence') { const status = this.unchangedPresence(hostId, call, visible); if (status) return status; }
    let startedRoutine = false;
    const answer = await this.change(teams => {
      assertCurrent();
      const team = find(teams, call.teamId), self = member(team, call.memberId), now = this.ports.now();
      if (self.hostId !== hostId || self.creation !== 'ready') fail('This Host is not the registered Team member.');
      if (!visible(team)) fail(tasksUpgrade);
      if (call.action === 'read') {
        const saved = plain(team), view = this.project(hostView(saved));
        const receipts = saved.deliveryReceipts?.map(({ fingerprint: _hash, settledAt: _time, ...receipt }) => receipt) ?? [];
        if (view.messages.length < saved.messages.length) {
          const shown = new Set(view.messages.map(row => row.id));
          for (const message of saved.messages) if (!shown.has(message.id) && awaitingRestoreReceipt(message)) {
            const { text: _body, ...row } = message;
            receipts.push(row);
          }
        }
        return { ...view, receipts };
      }
      if (call.action === 'presence') {
        const status = applyPresence(team, self, call, now);
        if (team.inbox && call.activity === 'idle') recordPausedRefusals(team, teams, now);
        return status;
      }
      if (call.action === 'settle' || call.action === 'claim') {
        const message = team.messages.find(item => item.id === call.messageId && item.to === self.id);
        if (!message) {
          const receipt = team.deliveryReceipts?.find(item => item.id === call.messageId && item.to === self.id);
          if (!receipt) fail('Message is not addressed to this member.');
          if (call.action === 'claim') return fail('Message is already settled.');
          if (call.resolvedTarget && (!receipt!.resolvedTarget || nativeSessionRefKey(call.resolvedTarget) !== nativeSessionRefKey(receipt!.resolvedTarget))) fail('Team receipt recipient changed.');
          if (receipt!.status !== call.outcome) fail('Message is already settled.');
          const { fingerprint: _hash, settledAt: _time, ...result } = receipt!;
          return result;
        }
        if (awaitingRestoreReceipt(message)) {
          if (call.action === 'claim') return fail('Restore canceled this delivery. Reconcile the original receipt.');
          // A queued snapshot has no binding yet. Only the current recipient may prove a later effect.
          const target = message.resolvedTarget ?? this.resolveRecipientFromAnchor(self);
          if (!call.resolvedTarget || nativeSessionRefKey(call.resolvedTarget) !== nativeSessionRefKey(target)) fail('Team receipt recipient changed.');
          if (call.outcome !== 'rejected' && !(call.outcome === 'accepted' && (call.acceptance === 'started' || call.acceptance === 'handled'))) {
            return fail('Restore requires a final receipt.');
          }
          message.resolvedTarget ??= structuredClone(target);
          message.status = 'unknown'; // Continue through normal settlement in this same transaction.
        }
        if (call.action === 'claim') {
          active(team);
          if (this.ports.held?.(self)) fail('Team delivery is paused for maintenance.');
          // A claim whose answer was lost is sent again by the same member: it is answered with the claim already made, for the same recipient only.
          if (message.status === 'dispatching' && message.resolvedTarget) {
            const target = this.resolveRecipientFromAnchor(self);
            if (call.expectedNativeSessionId !== undefined && call.expectedNativeSessionId !== target.nativeSessionId || nativeSessionRefKey(target) !== nativeSessionRefKey(message.resolvedTarget)) fail('Team recipient moved or does not match the claim.');
            const binding = team.routineInputs?.find(row => row.messageId === message.id && row.chain === message.chain);
            return binding && call.routineInputId ? { ...message, routineInputId: binding.inputId } : message;
          }
          if (message.status !== 'queued') fail('Message is already claimed.');
          if (team.inbox?.paused) fail('The person paused this bot.');
          const target = this.resolveRecipientFromAnchor(self);
          if (call.expectedNativeSessionId === undefined ? target.nativeSessionId !== self.nativeSessionId : call.expectedNativeSessionId !== target.nativeSessionId) fail('Team recipient moved or does not match the claim.');
          this.ports.assertRecipient?.(target);
          if (call.routineInputId && target.providerId === 'codex' && message.chain && message.from === self.id &&
              originalMainRun(team, message.id, message.chain, message.createdAt)) {
            const inputs = team.routineInputs ??= [];
            if (inputs.length >= 128 || inputs.some(row => row.inputId === call.routineInputId || row.chain === message.chain))
              fail('Cannot reserve a distinct routine input.');
            inputs.push({ chain: message.chain, messageId: message.id, createdAt: message.createdAt, target: structuredClone(target), inputId: call.routineInputId });
          }
          message.resolvedTarget = structuredClone(target); message.status = 'dispatching';
          // A claim reserves delivery. Only the Host can report that a worker's turn is actually running.
          if (!team.task || self.role !== 'leader') {
            if (self.activity !== 'busy') { delete self.busySince; recordActivity(team, self, 'busy', now); }
            self.activity = 'busy';
          }
          // The session now works in this message's chain (bots design 7).
          if (message.chain && this.chains.enters(teams, message.chain, { hostId: self.hostId, providerId: self.providerId, nativeSessionId: target.nativeSessionId })) self.chain = { id: message.chain, at: now };
        }
        else { if (call.resolvedTarget && (!message.resolvedTarget || nativeSessionRefKey(call.resolvedTarget) !== nativeSessionRefKey(message.resolvedTarget))) fail('Team receipt recipient changed.'); if (message.status !== 'dispatching' && message.status !== 'unknown' && message.status !== call.outcome && !withdrawable(message, call.outcome)) fail('Message is already settled.'); message.status = call.outcome; if (message.acceptance !== 'started' && message.acceptance !== 'handled') message.acceptance = call.acceptance; message.error = call.error; }
        if (call.action === 'settle') {
          const binding = team.routineInputs?.find(row => row.chain === message.chain);
          const original = binding && boundMainRun(teams, team, message.id, binding.chain, binding.createdAt);
          if (binding && original && message.resolvedTarget && nativeSessionRefKey(message.resolvedTarget) === nativeSessionRefKey(binding.target)) {
            if (message.status === 'accepted' && message.acceptance === 'started') {
              binding.started = true;
              if (original.run.state === 'waiting') {
                original.run.state = 'running';
                original.run.startedAt ??= now;
                startedRoutine = true;
              }
            }
            if (!binding.started && message.status === 'rejected' && message.acceptance === undefined) {
              team.routineInputs = team.routineInputs!.filter(row => row.chain !== binding.chain);
              if (!team.routineInputs.length) delete team.routineInputs;
            }
          }
          taskSettled(team, message, now);
          if (team.inbox && message.status === 'accepted' && (message.acceptance === 'started' || message.acceptance === 'handled')) {
            for (const task of teams) if (task.delegationWake === message.id) task.delegationWake = 'delivered';
          }
          // A late receipt names the original Team even after the bot's thread moved.
          const receiver = team.inbox && team.status === 'archived' ? teams.find(item => item.status === 'active' && item.inbox?.botId === team.inbox!.botId) : team;
          recordReceipt({ id: team.id, inbox: receiver?.inbox }, message, now);
          if (team.inbox && message.status === 'rejected' && self.activity === 'idle') {
            compactTeamDeliveries(team, now);
            recordPausedRefusals(team, teams, now);
          }
        }
        return call.action === 'claim' && call.routineInputId && team.routineInputs?.some(row => row.chain === message.chain && row.inputId === call.routineInputId)
          ? { ...message, routineInputId: call.routineInputId } : message;
      }
      active(team);
      return fail('This Host call is not available.');
    });
    if (startedRoutine) this.work?.arm();
    return answer;
  }
  /**
   * A Host reports each seat's presence every few seconds, and nearly always nothing changed. Such a report is answered from the committed
   * Team without a commit: the report is applied to a copy-on-write draft of that one Team, and a result that is the committed Team itself
   * changed nothing. A report that changes something, or arrives while the Team is due for compaction, takes the ordinary change.
   */
  private unchangedPresence(hostId: string, call: Extract<TeamHostCall, { action: 'presence' }>, visible: (team: SavedTeam) => boolean): Team['status'] | undefined {
    const team = this.ports.read().find(item => item.id === call.teamId), self = team?.members.find(item => item.id === call.memberId), now = this.ports.now();
    if (!team || !self || self.hostId !== hostId || self.creation !== 'ready' || !visible(team) || !Object.isFrozen(team) || teamNeedsCompaction(team, now)) return undefined;
    let status: Team['status'] | undefined;
    const next = committed.produce(team, draft => { status = applyPresence(draft as SavedTeam, member(draft as SavedTeam, call.memberId), call, now); });
    return next === team ? status : undefined;
  }
  private provision(teamId: string, memberId: string): Promise<Team> {
    const key = `${teamId}:${memberId}`, pending = this.creating.get(key); if (pending) return pending;
    const run = this.provisionOnce(teamId, memberId).then(team => { this.noteUnready(team); return team; }).finally(() => this.creating.delete(key)); this.creating.set(key, run); return run;
  }
  /** A Team whose seat did not become ready is provisioned again after a while; one that is ready leaves the list. */
  private noteUnready(team: Team): void {
    if (!this.unreadySeats) return;
    const saved = this.ports.read().find(item => item.id === team.id);
    if (!saved || !unready(saved)) { this.unreadySeats.delete(team.id); return; }
    if (!this.unreadySeats.has(team.id)) this.unreadySeats.set(team.id, { attempts: 1, nextAt: this.ports.now() + seatRetryMs(1) });
  }
  /**
   * Provisions again the seats on this Host that are not ready, each Team with backoff: a seat whose Host refused it or did not answer in
   * time (an overloaded Relay, a dropped uplink) starts once the Host answers. The Host never creates a seat's session twice, so asking
   * again is safe. A sub-session that has not started by its deadline waits for its bot or the person with the Host's reason.
   */
  private async retrySeats(hostId: string): Promise<void> {
    if (this.retryingSeats) return;
    this.retryingSeats = true;
    try {
      const now = this.ports.now();
      if (!this.unreadySeats) this.unreadySeats = new Map(this.ports.read().filter(unready).map(team => [team.id, { attempts: 0, nextAt: now }]));
      for (const [teamId, entry] of [...this.unreadySeats]) {
        const team = this.ports.read().find(item => item.id === teamId);
        if (!team || !unready(team)) { this.unreadySeats.delete(teamId); continue; }
        // A poll on a different Host must also respect the owner's maintenance window.
        if (team.members.some(member => this.ports.held?.(member))) continue;
        // The deadline holds whichever Host polls, so a sub-session whose Host stays away still stops waiting to start.
        if (team.task && now - team.task.createdAt >= SUB_SESSION_START_DEADLINE_MS) {
          this.unreadySeats.delete(teamId);
          await this.tasks?.startFailed(teamId).catch(() => undefined);
          continue;
        }
        if (entry.nextAt > now || !team.members.some(item => item.hostId === hostId && (item.creation === 'reserved' || item.creation === 'unknown'))) continue;
        entry.attempts++; entry.nextAt = now + seatRetryMs(entry.attempts);
        if (team.task && this.tasks) { await this.tasks.provision(teamId).catch(() => undefined); continue; }
        // The requester's seat (a bot's main session) binds before the others.
        for (const seat of [...team.members].sort((a, b) => Number(b.role === 'requester') - Number(a.role === 'requester'))) {
          if (seat.creation !== 'reserved' && seat.creation !== 'unknown') continue;
          const after = await this.provision(teamId, seat.id).catch(() => undefined);
          if (!after || after.members.find(item => item.id === seat.id)?.creation !== 'ready') break;
        }
      }
    } finally { this.retryingSeats = false; }
  }
  private async provisionOnce(teamId: string, memberId: string): Promise<Team> {
    const team = find(this.ports.read(), teamId), item = member(team, memberId); active(team);
    // The owner may have started a drain while another seat was binding.
    if (item.creation === 'ready' || team.members.some(member => this.ports.held?.(member))) return this.project(team);
    let result: TeamMember;
    try {
      if (item.role === 'leader' && !this.permits(item.providerId))
        fail('This account requires Codex. Report the provider conflict before starting another session.');
      // A pending bot's session is created with the model its chief chose; the inbox seat keeps none of it.
      const model = team.inbox?.pending?.model;
      result = await this.ports.createSeat(item.hostId, { teamId, source: team.source, member: model ? { ...item, model } : item,
        ...(team.task ? { task: { title: team.task.title, ...(team.task.review ? { review: true as const } : {}), ...(team.task.triage ? { triage: true as const } : {}), ...(team.task.quiet ? { quiet: true as const } : {}), ...(routineRunChain(team) ? { routine: true as const } : {}) } } : {}), ...(team.link ? { link: { peer: team.members.find(other => other.id !== item.id)!.name } } : {}), ...(team.room ? { room: { name: team.room.name } } : {}), ...(team.ask ? { ask: this.asks!.seat(team) } : {}), ...(team.inbox ? { inbox: { botId: team.inbox.botId, ...(team.inbox.pending ? { mission: team.inbox.pending.mission } : {}) } } : {}) });
      if (!isTeamMember(result) || result.id !== item.id || result.hostId !== item.hostId || result.providerId !== item.providerId || result.role !== item.role || result.creation !== 'ready' || !result.nativeSessionId) fail('Invalid Host member registration.');
      if (team.inbox && result.model !== undefined) { const { model: _created, ...seat } = result; result = seat; }
    } catch (error) { result = { ...item, creation: 'unknown', error: error instanceof Error ? error.message.slice(0, 2048) : 'Member creation is uncertain.' }; }
    return this.change(teams => {
      const current = find(teams, teamId), slot = member(current, memberId);
      // A main session may hold seats in several Teams (its tasks, links, rooms, inbox); any other session holds one Team seat.
      // A bot's inbox seat is its main session even when the seat created that session as its leader.
      const main = (team: SavedTeam, seat: TeamMember) => seat.role === 'requester' || !!team.inbox;
      const holder = result.creation === 'ready' ? teams.find(other => other.members.some(candidate => candidate !== slot && candidate.creation === 'ready' && candidate.hostId === result.hostId && candidate.providerId === result.providerId && candidate.nativeSessionId === result.nativeSessionId
        && !(main(other, candidate) && main(current, result)))) : undefined;
      if (holder) fail(`Native session is already bound to a Team member (${holder.task ? `sub-session "${holder.task.title}"` : holder.inbox ? 'a bot\'s inbox' : `"${holder.title}"`}). Only a bot's main session starts sub-sessions; a sub-session hands further work back to its bot.`);
      if (slot.creation !== 'abandoned') Object.assign(slot, result);
      // An archive may have started while native creation was in progress. Never reactivate it.
      if (current.status === 'active') touch(current, this.ports.now());
      if (!validSavedTeam(current)) fail('Invalid Team state.'); return this.project(current);
    });
  }
}
