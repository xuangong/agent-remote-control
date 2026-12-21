/**
 * Bots' inboxes on the Team path (bots design 3): one Team per bot, whose only seat is the bot's main session, bound where it is.
 * Whatever reaches the bot arrives there as a message the Relay framed and is delivered between its turns, at most once. The first
 * thing sent is the bot's standing instructions, again whenever they change: a resumed Claude Code session ignores instructions
 * appended when it opens (design 5.1).
 */
import { createHash, randomUUID } from 'node:crypto';
import { coreInstructions, standingMission, type MissionSetter, firstReplySummary, keepFirstReply, type FirstReplySummary, standingDelta, toldOf, type AccountContext, type BotFact, nativeSessionRefKey, standingInstructionsText, workLogLine, workLogText, WORK_LOG_ANSWER_LIMIT, WORK_LOG_KEEP, WORK_LOG_QUESTION_LIMIT, type TeamMember, type WorkLogEntry } from '@orchardworks/agent-remote-protocol';
import { ACCOUNT_TEAM_LIMIT, assertTeamQueueCapacity, type SavedTeam } from './team-delivery.js';
import { handoffInbox } from './inbox-handoff.js';
import { plain } from './drafts.js';
import { accountDirectory, assistantSeat, type Assistant, type AssistantBrokerPorts, type AssistantPorts } from './assistants.js';
import { pruneCoordination } from './coordination-retention.js';
import { pushBackQuietRoutines } from './routines.js';

const digest = (value: unknown) => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
/** Which core of the standing instructions a bot was sent: the hash of its text (the base, the primary role and the mission). The lists are tracked by `told`. */
export const instructionsHash = (mission: string | undefined, role?: { primary?: boolean; personality?: string }, style?: string, policy?: AccountContext['launchPolicy']) => digest(coreInstructions(mission, role, style, policy));

/** A mission or guidance someone set just now (operating model 2.7): its standing text says who and why, and joins the bot's running turn. */
export interface MissionSet { setBy: MissionSetter }

export class BotInboxes {
  /** account: what the account shares with a bot of a provider (facts about the person, the time zone, skills its CLI cannot load); part of the standing instructions. */
  constructor(private readonly broker: AssistantBrokerPorts, private readonly ports?: Pick<AssistantPorts, 'placeBot'>, private readonly account: (providerId: string) => AccountContext = () => ({}), private readonly onPrepared?: () => void) {}
  // One broker per account. A restart or account switch invalidates every previous observation.
  private readonly boardScope = randomUUID();

  /** A condition for one live item on an unambiguous, settled main seat. Never follow a move alias. */
  boardCondition(teams: readonly SavedTeam[], bot: Assistant, key: number): string | undefined {
    const directory = accountDirectory(this.broker.ports.assistants?.groups() ?? []);
    const matches = directory.filter(entry => entry.key === bot.key);
    const current = matches[0];
    if (matches.length !== 1 || !current || current.groupId !== bot.groupId || current.viewId !== bot.viewId ||
      current.hostId !== bot.hostId || current.providerId !== bot.providerId || current.nativeSessionId !== bot.nativeSessionId) return;
    const session = this.sessionKey(bot.hostId, bot.providerId, bot.nativeSessionId);
    const active = teams.filter(team => team.inbox?.botId === bot.key && team.status !== 'archived');
    const team = active[0], seat = team?.members[0], box = team?.inbox;
    if (!session || active.length !== 1 || team?.status !== 'active' || !seat || box?.pending || team.members.length !== 1 ||
      seat.hostId !== bot.hostId || seat.providerId !== bot.providerId || seat.nativeSessionId !== bot.nativeSessionId) return;
    const board = box?.board, rows = board?.items.filter(item => item.key === key);
    if (!board || rows?.length !== 1 || board.archive?.some(item => item.key === key)) return;
    return digest([this.boardScope, bot.key, bot.groupId, bot.viewId, team.id, team.createdAt, seat.id,
      seat.hostId, seat.providerId, seat.nativeSessionId, session, board.plan?.version, rows[0]]);
  }

  /** The account's Style, which every bot's standing text starts with. */
  style(): string | undefined { return this.account('').style; }
  private sessionKey(hostId: string, providerId: string, nativeSessionId: string): string | undefined {
    try { return nativeSessionRefKey(this.broker.ports.resolveSession(hostId, providerId, nativeSessionId)); } catch { return undefined; }
  }
  /** The bot's active inbox whose seat is the session the bot shows now. */
  current(teams: readonly SavedTeam[], bot: Assistant): SavedTeam | undefined {
    const key = this.sessionKey(bot.hostId, bot.providerId, bot.nativeSessionId);
    const mine = teams.filter(team => team.inbox?.botId === bot.key && team.status === 'active');
    const exact = mine.find(team => {
      const seat = team.members[0]!;
      return seat.hostId === bot.hostId && seat.providerId === bot.providerId && seat.nativeSessionId === bot.nativeSessionId;
    });
    if (exact || key === undefined) return exact;
    return mine.find(team => this.sessionKey(team.members[0]!.hostId, team.members[0]!.providerId, team.members[0]!.nativeSessionId!) === key)
      // A move gives the inbox its new seat just before the bot's view is bound to it: in between, the inbox is found by the session it moved from.
      ?? mine.find(team => { const from = team.inbox!.moves?.at(-1)?.from; return !!from && this.sessionKey(from.hostId, from.providerId, from.nativeSessionId) === key; });
  }
  /**
   * In a change: the bot's inbox bound to its current main session, created when it has none (an inbox left on a session the bot no
   * longer shows is archived), with its standing instructions queued when it was not sent this text yet. Undefined at capacity.
   */
  prepare(teams: SavedTeam[], bot: Assistant, now: number, notes = true, set?: MissionSet): SavedTeam | undefined {
    const inbox = this.open(teams, bot, now);
    return inbox && this.tell(inbox, bot, now, notes, set);
  }
  /**
   * In a change: the bot's inbox, created bare when it has none. A bare inbox holds no standing instructions and queues nothing, so it wakes no
   * bot: it is where the Relay keeps what it counts for a bot (its turns toward a review) before the bot has anything to be told.
   */
  open(teams: SavedTeam[], bot: Assistant, now: number): SavedTeam | undefined {
    let inbox = this.current(teams, bot);
    if (!inbox) {
      pruneCoordination(teams, 1);
      if (plain(teams).length >= ACCOUNT_TEAM_LIMIT) return undefined;
      inbox = { id: randomUUID(), operationId: digest(['inbox', bot.key, now]), revision: 1, title: `${bot.name}'s inbox`, status: 'active',
        source: { hostId: bot.hostId, providerId: bot.providerId, nativeSessionId: bot.nativeSessionId, title: bot.name },
        members: [assistantSeat(bot, now)], messages: [], inbox: { botId: bot.key }, createdAt: now, updatedAt: now };
      teams.push(inbox);
    }
    const predecessors = teams.filter(team => team.id !== inbox.id && team.inbox?.botId === bot.key && team.status !== 'archived');
    for (const stale of predecessors.sort((a, b) => b.createdAt - a.createdAt)) handoffInbox(stale, inbox, now);
    return inbox;
  }
  /** A turn the person started in the bot's main session ended: how long they waited for its first word joins the latest (`first-reply.ts`). */
  async firstReplied(bot: Assistant, waitMs: number): Promise<void> {
    await this.broker.change(teams => {
      const now = this.broker.ports.now(), inbox = this.open(teams, bot, now);
      if (!inbox) return;
      inbox.inbox!.firstReplies = keepFirstReply(inbox.inbox!.firstReplies, waitMs);
      inbox.revision++; inbox.updatedAt = now;
    });
  }
  /** How long the person waits for the bot's first word, over the latest turns they started; none before the first. */
  firstReply(bot: Assistant): FirstReplySummary | undefined { return firstReplySummary(this.current(this.broker.ports.read(), bot)?.inbox?.firstReplies); }
  private tell(inbox: SavedTeam, bot: Assistant, now: number, notes: boolean, set?: MissionSet): SavedTeam {
    const box = inbox.inbox!, account = this.account(bot.providerId), mission = standingMission(bot.mission, bot.guidance), hash = instructionsHash(mission, bot, account.style, account.launchPolicy), seat = inbox.members[0]!;
    const queue = (id: string, text: string) => {
      const message = { id: digest([id, inbox.id, hash, JSON.stringify(box.told ?? null), text.length]), from: seat.id, to: seat.id, text, status: 'queued' as const, createdAt: now, ...(set ? { steer: true as const } : {}) };
      const queued = inbox.messages.find(item => item.id === message.id);
      if (!queued) {
        // A mission set now supersedes standing text still waiting: the bot reads the latest one only.
        if (set) inbox.messages = inbox.messages.filter(item => !(item.status === 'queued' && item.from === seat.id && item.to === seat.id && /^\[Your standing instructions · /.test(item.text)));
        assertTeamQueueCapacity(inbox, message); inbox.messages.push(message); pushBackQuietRoutines(inbox, now);
      } else if (set && queued.status === 'queued') queued.steer = true;
      inbox.revision++; inbox.updatedAt = now;
    };
    // The core (base, primary role, mission) changed or was never sent: the whole text. A change of the lists alone: a note of what differs, never the whole text unless that is shorter.
    const delta = box.instructions === hash && box.told && !set ? standingDelta(box.told, bot.memory, account) : { kind: 'full' as const };
    // The first text an inbox gives its session changes nothing for the person: it is marked so, and the conversation shows no line for it.
    if (delta.kind === 'full') { queue('standing', standingInstructionsText(mission, bot.memory, bot, account, set?.setBy, box.instructions === undefined)); box.instructions = hash; box.told = toldOf(bot.memory, account); }
    // A caller that queues no input of its own (a routine's setting, a page) passes `notes: false`: a note alone would start a turn, so it waits for the next input.
    else if (delta.kind === 'note' && notes) { queue('standing-update', delta.text); box.told = toldOf(bot.memory, account); }
    // Whatever is queued next carries what the bot's answer sessions did since it was last told: one frame ahead of it.
    const log = inbox.inbox!.worklog ?? [], seen = inbox.inbox!.logSeen ?? 0, fresh = log.filter(entry => entry.seq > seen);
    if (fresh.length) {
      const seat = inbox.members[0]!, last = fresh.at(-1)!.seq;
      const message = { id: digest(['work-log', inbox.id, last]), from: seat.id, to: seat.id, text: workLogText({ lines: fresh.map(workLogLine), total: fresh.length }), status: 'queued' as const, createdAt: now };
      if (!inbox.messages.some(item => item.id === message.id)) { assertTeamQueueCapacity(inbox, message); inbox.messages.push(message); pushBackQuietRoutines(inbox, now); }
      inbox.inbox!.logSeen = last; inbox.revision++; inbox.updatedAt = now;
    }
    return inbox;
  }
  /** In a change: one entry of the bot's work log, bounded; the log keeps the latest `WORK_LOG_KEEP`, so a bot that is asked a great deal keeps a recent picture in a few kilobytes. Delivered with the next input the bot gets. */
  appendLog(teams: SavedTeam[], bot: Assistant, now: number, entry: { where: string; question: string; answer: string }): void {
    const inbox = this.current(teams, bot) ?? this.prepare(teams, bot, now);
    if (!inbox) return;
    const log = inbox.inbox!.worklog ??= [], one = (text: string, limit: number) => { const line = text.replace(/\s+/g, ' ').trim(); return line.length > limit ? `${line.slice(0, limit - 1)}…` : line || '…'; };
    log.push({ seq: (log.at(-1)?.seq ?? inbox.inbox!.logSeen ?? 0) + 1, at: now, where: one(entry.where, 256), question: one(entry.question, WORK_LOG_QUESTION_LIMIT), answer: one(entry.answer, WORK_LOG_ANSWER_LIMIT) });
    if (log.length > WORK_LOG_KEEP) log.splice(0, log.length - WORK_LOG_KEEP);
    inbox.revision++; inbox.updatedAt = now;
  }
  /** The bot's work log, oldest first. */
  log(bot: Assistant): WorkLogEntry[] { return [...this.current(this.broker.ports.read(), bot)?.inbox?.worklog ?? []]; }
  /**
   * Places the standing bots other bots created whose sessions on this Host are ready: their view and details go into the chief's
   * group, and the inbox becomes an ordinary one. The session was created with its standing instructions, so they count as sent. A
   * placement that fails is tried again at the Host's next poll.
   */
  async place(hostId: string): Promise<void> {
    if (!this.ports?.placeBot) return;
    const ready = this.broker.ports.read().filter(team => team.inbox?.pending && team.status === 'active' && team.members[0]!.creation === 'ready' && team.members[0]!.hostId === hostId);
    for (const team of ready) {
      const seat = team.members[0]!, pending = team.inbox!.pending!;
      try {
        await this.ports.placeBot(pending.groupId, { id: `bot-${team.inbox!.botId.slice(2, 14)}`, binding: { hostId: seat.hostId, providerId: seat.providerId, nativeSessionId: seat.nativeSessionId!, title: pending.name } },
          { botId: team.inbox!.botId, name: pending.name, mission: pending.mission, chief: pending.chief });
      } catch { continue; }
      await this.broker.change(teams => {
        const current = teams.find(item => item.id === team.id);
        if (!current?.inbox?.pending) return;
        current.inbox = { botId: current.inbox.botId, instructions: instructionsHash(pending.mission), told: toldOf(undefined, this.account(seat.providerId)), ...(current.inbox.recent ? { recent: current.inbox.recent } : {}) };
        current.revision++; current.updatedAt = this.broker.ports.now();
      });
    }
  }
  /** The bot wrote this mission and memory itself, so it has these standing instructions already: they count as sent. */
  async known(bot: Assistant, written: { mission?: string; memory?: readonly BotFact[]; about?: true; skills?: true }): Promise<void> {
    await this.broker.change(teams => {
      const inbox = this.current(teams, bot);
      if (!inbox?.inbox) return;
      const box = inbox.inbox, account = this.account(bot.providerId);
      // Only what the bot wrote is known to it: a list the person changed meanwhile is still to be told.
      if (written.mission !== undefined || box.instructions === undefined) box.instructions = instructionsHash(written.mission ?? standingMission(bot.mission, bot.guidance), bot, account.style, account.launchPolicy);
      const was = box.told ?? toldOf(undefined, {}), current = toldOf(written.memory ?? bot.memory, account);
      box.told = box.told ? { ...was, ...(written.memory ? { memory: current.memory } : {}), ...(written.about ? { about: current.about } : {}), ...(written.skills ? { skills: current.skills } : {}) } : current;
      inbox.revision++; inbox.updatedAt = this.broker.ports.now();
    });
  }
  /**
   * The bot answered these messages of its inbox, from the sender named: a reply from its final text then has nothing left to answer. A message to the
   * sender about a board item also answers what the sender sent about that item.
   */
  async answered(bot: Assistant, ids: readonly string[], sender: string, item?: number): Promise<void> {
    const answers = (entry: { id: string; from: string; item?: number }) => entry.from === sender && (ids.includes(entry.id) || item !== undefined && entry.item === item);
    const inbox = this.current(this.broker.ports.read(), bot);
    if (!inbox?.inbox?.recent?.some(entry => answers(entry) && !entry.answered)) return;
    await this.broker.change(teams => {
      const current = this.current(teams, bot);
      for (const entry of current?.inbox?.recent ?? []) if (answers(entry)) entry.answered = true;
      if (current) { current.revision++; current.updatedAt = this.broker.ports.now(); }
    });
  }
  /** Binds the bot's inbox seat when it is not bound yet; the seat as it stands after. */
  async bind(bot: Assistant): Promise<TeamMember | undefined> {
    const inbox = this.current(this.broker.ports.read(), bot);
    if (!inbox) return undefined;
    if (inbox.members[0]!.creation === 'ready') return inbox.members[0];
    return (await this.broker.provision(inbox.id, inbox.members[0]!.id).catch(() => undefined))?.members[0];
  }
  /**
   * Sends a bot with a mission its standing instructions when it was not sent that text yet. A bot without one is left quiet: it
   * gets them with the first message another bot sends it (`prepare`), so a deployment wakes no bot by itself.
   */
  async ensure(directory: readonly Assistant[]): Promise<void> {
    // Only a standing bot, one with a bot id, has an inbox; a view without one is not told anything.
    const bots = directory.filter(bot => bot.key.startsWith('b_'));
    const pending = (teams: readonly SavedTeam[]) => bots.filter(bot => {
      const current = this.current(teams, bot);
      if (teams.some(team => team.inbox?.botId === bot.key && team.id !== current?.id && team.status !== 'archived' && !team.inbox.pending)) return true;
      const sent = current?.inbox?.instructions;
      const account = this.account(bot.providerId);
      // The time zone alone wakes no bot: a deployment sends nothing until the account shares facts or skills with it.
      return sent ? sent !== instructionsHash(standingMission(bot.mission, bot.guidance), bot, account.style, account.launchPolicy) : !!bot.mission || !!bot.guidance || !!account.style || !!account.launchPolicy || !!bot.personality || !!bot.memory?.length || !!bot.primary || !!account.about?.length || !!account.skills?.length;
    });
    if (pending(this.broker.ports.read()).length) {
      await this.broker.change(teams => { const now = this.broker.ports.now(); for (const bot of pending(plain(teams))) this.prepare(teams, bot, now); });
      // An archiving predecessor had no active timer. Recompute deadlines after committing the transfer.
      this.onPrepared?.();
    }
    // Binding a main session where it is never creates anything, so a Host that was offline is asked again at its next poll.
    for (const bot of bots) await this.bind(bot);
  }
}
