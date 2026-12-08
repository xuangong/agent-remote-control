/**
 * Moving a bot's main session to another Host (`docs/current/agent-remote/components/bot-migration.md`).
 *
 * Contract.
 * - `start` checks the one refusal rule (`moveRefusal`) against what the Relay holds now and answers a refusal as 409 with its code; otherwise it
 *   asks the bot, in its inbox, to reach a checkpoint and waits for `report_move_readiness` until `MOVE_READINESS_WAIT_MS`. A start that matches
 *   the bot's own proposal (same Host) is the bot's move, confirmed by the person.
 * - A bot that is not ready ends the move with its words; nothing changes. A ready bot's move waits for its main session to be idle (its turn
 *   that reported ends), up to `MOVE_IDLE_WAIT_MS`, and then runs, in order: the gist of its last turns is read from the journal; a new session
 *   is created on the target in the chosen folder with the chosen provider; the bot's inbox (board, routines, pages, memory of what it was told)
 *   takes the new session as its seat and records the move, its live sub-sessions take the new session as their owner, and the standing
 *   instructions are to be sent again; then the bot's view is bound to the new session (a refusal there puts the inbox back); the opening note
 *   is queued after the standing instructions; the old runtime is released.
 * - The target folder is never cloned: the target Host may not have access to the repository. `check` asks the source Host's Controller for the
 *   repositories of the bot's folder and the target's Controller for the target folder (`folder`), and reads both with `moveReadiness`. A start
 *   whose check fails is refused as `target_not_ready` with the failed checks' reasons; a ready report checks again with the branch the bot
 *   pushed, and a failure there ends the move as failed with `target_not_ready` before anything changes. A proposal carries its check.
 * - At most one move per bot runs at a time, and a bot moves at most once per `MOVE_COOLDOWN_MS`, counted from its last recorded move.
 * - `predecessor` reads the conversation of a session the bot moved from, `back` moves ago, from the Relay's journal: a page of person and bot
 *   turns, newest last, with the cursor of the page before it, optionally only the turns that contain a query.
 * - Move phases and proposals are held in memory: a Relay restart forgets a move under way (the bot stays where it is) and a proposal.
 *   The moves themselves are kept with the inbox and survive a restart.
 *
 * Ports: the Hosts (`target`, `hostName`), the journal (`hasJournal`, `readPage`), session states (`activity`), the Host calls that create a
 * session and release a runtime, the rebinding of the bot's view, the scheduler and the broker's clock.
 */
import { randomUUID } from 'node:crypto';
import { BOT_MOVES_KEPT, MOVE_COOLDOWN_MS, MOVE_GIST_TURNS, MOVE_IDLE_WAIT_MS, MOVE_PROPOSAL_MS, MOVE_READINESS_WAIT_MS, MOVE_REASON_LIMIT, MOVE_REFUSAL_WORDS, PREDECESSOR_PAGE_LIMIT, PREDECESSOR_TEXT_LIMIT,
  boardItemOpen, moveCheckpointText, moveOpeningText, moveReadiness, moveReadinessReason, moveRefusal, nativeSessionRefKey, type BotMove, type FolderRepository, type MoveReadiness, type MoveFailure, type MovePhase, type MovePlace, type MoveProposal, type MoveStatus, type MoveTarget, type TeamHostCall } from '@orchardworks/agent-remote-protocol';
import { accountDirectory, type Assistant, type AssistantBrokerPorts, type AssistantMessages, type AssistantPorts } from './assistants.js';
import { BrokerError } from './broker-types.js';
import { detached } from './drafts.js';
import type { BotInboxes } from './inboxes.js';
import type { SavedTeam } from './team-delivery.js';

type Call<A extends TeamHostCall['action']> = Extract<TeamHostCall, { action: A }>;
type Owner = { providerId: string; nativeSessionId: string };
/** A page of a session's conversation as the journal serves it, cut to what the move reads. */
export interface ConversationPage {
  epoch: string;
  hasOlder: boolean;
  startCursor?: { epoch: string; seq: number } | null;
  entries: ReadonlyArray<{ timestamp: string; item: { type: string; text?: string } }>;
}
export interface MigrationPorts {
  /** What a target Host offers now; undefined for a Host the account does not have. */
  target(hostId: string, providerId: string): Promise<{ name: string; online: boolean; overloaded: boolean; providerPresent: boolean } | undefined>;
  hostName(hostId: string): string;
  /** A Host's Controller's answer about a folder: the repositories to look for the branch on, and the branch; undefined when it gave none. */
  folder(hostId: string, providerId: string, where: { path: string } | { nativeSessionId: string }, request: { sources: readonly string[]; branch?: string }): Promise<FolderRepository | undefined>;
  /** Whether the session has a journal head on the Relay. */
  hasJournal(hostId: string, providerId: string, nativeSessionId: string): Promise<boolean>;
  /** What the session is doing now, as its Host last reported. */
  activity(hostId: string, providerId: string, nativeSessionId: string): 'idle' | 'working' | 'needs_you';
  /** Creates a new session of the provider on the Host, in the folder; the same operation id creates it once. */
  createSession(hostId: string, request: { providerId: string; cwd: string; operationId: string }): Promise<{ nativeSessionId: string }>;
  /** Binds the bot's view to another session. */
  rebind(bot: { botId: string; groupId: string; viewId: string }, binding: { hostId: string; providerId: string; nativeSessionId: string; title: string }): Promise<void>;
  /** Lets the session's runtime go on its Host; its history stays in the journal. */
  release(hostId: string, providerId: string, nativeSessionId: string): void;
  /** A page of the session's conversation from its journal, newest last; undefined when the Relay keeps none. */
  readPage(hostId: string, providerId: string, nativeSessionId: string, request: { limit: number; before?: { epoch: string; seq: number } }): Promise<ConversationPage | undefined>;
  scheduler: { setTimeout(callback: () => void, delayMs: number): unknown; clearTimeout(timer: unknown): void };
}

/** How often a ready move looks again whether the bot's turn ended. */
const IDLE_POLL_MS = 2000;
interface Move { id: string; phase: MovePhase; target: MoveTarget; by: 'person' | 'bot'; startedAt: number; updatedAt: number; deadline?: number; reason?: string; failure?: MoveFailure;
  handoff?: string; branch?: string; timer?: unknown; readiness?: MoveReadiness }
const fail = (message: string): never => { throw new Error(message); };
const clip = (text: string, limit: number) => text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
/** The person's and the bot's turns of a page, oldest first. */
const turnsOf = (page: ConversationPage | undefined) => (page?.entries ?? []).flatMap(entry => entry.item.type === 'user_message' || entry.item.type === 'assistant_message'
  ? [{ at: entry.timestamp, role: entry.item.type === 'user_message' ? 'person' as const : 'bot' as const, text: entry.item.text ?? '' }] : []).filter(turn => turn.text.trim());

export class BotMigrations {
  private readonly moves = new Map<string, Move>();
  private readonly proposals = new Map<string, MoveProposal>();
  constructor(private readonly broker: AssistantBrokerPorts, private readonly assistants: AssistantPorts, private readonly inboxes: BotInboxes, private readonly messages: AssistantMessages,
    private readonly ports: MigrationPorts, private readonly mainOf: (hostId: string, owner: Owner) => Assistant) {}
  private now(): number { return this.broker.ports.now(); }
  private bot(botId: string): Assistant | undefined { return accountDirectory(this.assistants.groups()).find(item => item.key === botId && item.key.startsWith('b_')); }
  private inbox(bot: Assistant): SavedTeam | undefined { return this.inboxes.current(this.broker.ports.read(), bot); }
  private recorded(bot: Assistant): BotMove[] { return [...this.inbox(bot)?.inbox?.moves ?? []]; }
  private proposal(botId: string): MoveProposal | undefined {
    const proposal = this.proposals.get(botId);
    if (proposal && this.now() - proposal.at >= MOVE_PROPOSAL_MS) { this.proposals.delete(botId); return undefined; }
    return proposal;
  }

  /** The bot's move as the page reads it. */
  status(botId: string): MoveStatus {
    const bot = this.bot(botId) ?? fail404();
    const move = this.moves.get(botId), moves = this.recorded(bot), last = moves.at(-1), proposal = this.proposal(botId), cwd = this.inbox(bot)?.members[0]?.cwd;
    return { botId, current: { hostId: bot.hostId, providerId: bot.providerId, ...(cwd ? { cwd } : {}) },
      ...(move ? { move: { phase: move.phase, target: move.target, by: move.by, startedAt: move.startedAt, updatedAt: move.updatedAt, ...(move.deadline !== undefined && (move.phase === 'checkpoint' || move.phase === 'moving') ? { deadline: move.deadline } : {}),
        ...(move.reason ? { reason: move.reason } : {}), ...(move.failure ? { failure: move.failure } : {}), ...(move.readiness ? { readiness: move.readiness } : {}) } } : {}),
      ...(proposal ? { proposal } : {}), moves: [...moves].reverse(),
      ...(last && this.now() - last.at < MOVE_COOLDOWN_MS ? { nextMoveAt: last.at + MOVE_COOLDOWN_MS } : {}) };
  }

  /**
   * Whether the target folder is ready for the bot: the source Host names the repositories of the bot's folder, the target Host answers for
   * its folder with them (and the branch, once the bot pushed one).
   */
  async check(botId: string, target: MoveTarget, branch?: string, reported = false): Promise<MoveReadiness> {
    const bot = this.bot(botId) ?? fail404();
    return this.readinessOf(bot, target, branch, reported);
  }
  private async readinessOf(bot: Assistant, target: MoveTarget, branch: string | undefined, reported: boolean, facts?: { providerPresent: boolean }): Promise<MoveReadiness> {
    const cwd = this.inbox(bot)?.members[0]?.cwd;
    const [source, present] = await Promise.all([
      // The bot's folder as its seat records it, else the one its Controller knows for its session.
      this.ports.folder(bot.hostId, bot.providerId, cwd ? { path: cwd } : { nativeSessionId: bot.nativeSessionId }, { sources: [] }).catch(() => undefined),
      facts ?? this.ports.target(target.hostId, target.providerId),
    ]);
    const sources = source?.repository?.remotes.map(remote => remote.repository);
    const answer = await this.ports.folder(target.hostId, target.providerId, { path: target.cwd }, { sources: sources ?? [], ...(branch ? { branch } : {}) }).catch(() => undefined);
    return moveReadiness({ target: answer, source: sources, ...(branch ? { branch } : {}), reported, providerPresent: present?.providerPresent ?? false });
  }

  /** The person starts a move, or confirms the bot's proposal: the bot is asked to reach its checkpoint. */
  async start(botId: string, target: MoveTarget, by: 'person' | 'bot'): Promise<MoveStatus> {
    const bot = this.bot(botId) ?? fail404();
    const current = this.moves.get(botId), last = this.recorded(bot).at(-1);
    const facts = await this.ports.target(target.hostId, target.providerId);
    const readiness = facts?.online ? await this.readinessOf(bot, target, undefined, false, facts) : undefined;
    const refusal = moveRefusal({ now: this.now(), active: current?.phase === 'checkpoint' || current?.phase === 'moving', ...(last ? { lastMoveAt: last.at } : {}),
      same: bot.hostId === target.hostId && bot.providerId === target.providerId,
      ...(facts ? { target: { online: facts.online, overloaded: facts.overloaded, providerPresent: facts.providerPresent } } : {}),
      ...(readiness ? { targetReady: readiness.ready } : {}),
      activity: this.ports.activity(bot.hostId, bot.providerId, bot.nativeSessionId),
      sourceJournal: await this.ports.hasJournal(bot.hostId, bot.providerId, bot.nativeSessionId).catch(() => false) });
    if (refusal) throw new BrokerError(409, refusal, refusal === 'target_not_ready' ? `${MOVE_REFUSAL_WORDS[refusal]} ${moveReadinessReason(readiness!)}` : MOVE_REFUSAL_WORDS[refusal]);
    // A start that goes where the bot proposed is the bot's move, which the person confirmed.
    const proposal = this.proposal(botId), who = by === 'bot' || proposal?.hostId === target.hostId ? 'bot' : 'person';
    const now = this.now(), move: Move = { id: randomUUID(), phase: 'checkpoint', target, by: who, startedAt: now, updatedAt: now, deadline: now + MOVE_READINESS_WAIT_MS, ...(readiness ? { readiness } : {}) };
    this.moves.set(botId, move);
    this.proposals.delete(botId);
    move.timer = this.ports.scheduler.setTimeout(() => this.end(botId, move, 'failed', { failure: 'readiness_timeout', reason: 'The bot did not report whether it reached its checkpoint in time.' }), MOVE_READINESS_WAIT_MS);
    try { await this.messages.notice(bot, ['move', move.id], moveCheckpointText({ target: facts!.name, provider: target.providerId, by: who })); }
    catch (error) { this.end(botId, move, 'failed', { failure: 'bot_gone', reason: error instanceof Error ? error.message : 'The bot could not be asked.' }); throw error; }
    return this.status(botId);
  }

  private end(botId: string, move: Move, phase: MovePhase, detail: { failure?: MoveFailure; reason?: string } = {}): void {
    if (this.moves.get(botId) !== move || move.phase === 'moved' || move.phase === 'failed' || move.phase === 'not_ready') return;
    if (move.timer !== undefined) this.ports.scheduler.clearTimeout(move.timer);
    move.timer = undefined; move.phase = phase; move.updatedAt = this.now();
    if (detail.failure) move.failure = detail.failure;
    if (detail.reason) move.reason = clip(detail.reason, MOVE_REASON_LIMIT);
  }

  /** The bot reports its checkpoint: not ready ends the move with its reason; ready checks the target again with the branch and moves it once its turn ends. */
  async readiness(hostId: string, call: Call<'report_move_readiness'>) {
    const bot = this.mainOf(hostId, call.owner), move = this.moves.get(bot.key);
    if (!move || move.phase !== 'checkpoint') fail('No move is waiting for your checkpoint.');
    if (!call.ready) {
      this.end(bot.key, move!, 'not_ready', { reason: call.reason ?? 'The bot did not say why.' });
      return { message: 'Recorded: you stay where you are. The person sees your reason.' };
    }
    // The branch exists only now: the target must reach it with its own credentials, or the move ends here and nothing changes.
    const readiness = await this.readinessOf(bot, move!.target, call.branch, true);
    if (this.moves.get(bot.key) !== move || move!.phase !== 'checkpoint') fail('No move is waiting for your checkpoint.');
    move!.readiness = readiness;
    if (!readiness.ready) {
      const reason = moveReadinessReason(readiness);
      this.end(bot.key, move!, 'failed', { failure: 'target_not_ready', reason });
      return { message: `The move is called off and you stay where you are: ${reason} Tell the person; they can fix the target folder and start the move again.`, readiness };
    }
    if (move!.timer !== undefined) this.ports.scheduler.clearTimeout(move!.timer);
    const now = this.now();
    Object.assign(move!, { phase: 'moving', updatedAt: now, deadline: now + MOVE_IDLE_WAIT_MS, timer: undefined, ...(call.handoff ? { handoff: call.handoff } : {}), ...(call.branch ? { branch: call.branch } : {}) });
    this.waitIdle(bot.key, move!);
    return { message: 'Recorded. Finish this turn briefly: your main session moves when it ends, and your successor starts from your note.' };
  }

  /** Runs the move once the bot's main session is idle; gives up at the move's deadline. */
  private waitIdle(botId: string, move: Move): void {
    const check = () => {
      if (this.moves.get(botId) !== move || move.phase !== 'moving') return;
      const bot = this.bot(botId);
      if (!bot) { this.end(botId, move, 'failed', { failure: 'bot_gone', reason: 'The bot is gone.' }); return; }
      if (this.ports.activity(bot.hostId, bot.providerId, bot.nativeSessionId) === 'idle') {
        void this.run(bot, move).catch(error => this.end(botId, move, 'failed', { failure: 'move_failed', reason: error instanceof Error ? error.message : 'The move did not finish.' }));
        return;
      }
      if (this.now() >= move.deadline!) { this.end(botId, move, 'failed', { failure: 'idle_timeout', reason: 'The bot\'s last turn did not end in time; it stays where it is.' }); return; }
      move.timer = this.ports.scheduler.setTimeout(check, IDLE_POLL_MS);
    };
    move.timer = this.ports.scheduler.setTimeout(check, IDLE_POLL_MS);
  }

  private async run(bot: Assistant, move: Move): Promise<void> {
    move.timer = undefined;
    const from: MovePlace = { hostId: bot.hostId, providerId: bot.providerId, nativeSessionId: bot.nativeSessionId }, target = move.target;
    const gist = turnsOf(await this.ports.readPage(from.hostId, from.providerId, from.nativeSessionId, { limit: MOVE_GIST_TURNS * 4 }).catch(() => undefined)).slice(-MOVE_GIST_TURNS);
    let created: { nativeSessionId: string };
    try { created = await this.ports.createSession(target.hostId, { providerId: target.providerId, cwd: target.cwd, operationId: move.id }); }
    catch (error) { this.end(bot.key, move, 'failed', { failure: 'create_failed', reason: error instanceof Error ? error.message : 'The new session could not be created.' }); return; }
    const to: MovePlace = { hostId: target.hostId, providerId: target.providerId, nativeSessionId: created.nativeSessionId }, at = this.now();
    const record: BotMove = { at, from, to, by: move.by };
    const key = (place: { hostId: string; providerId: string; nativeSessionId?: string }) => { try { return place.nativeSessionId ? nativeSessionRefKey(this.broker.ports.resolveSession(place.hostId, place.providerId, place.nativeSessionId)) : undefined; } catch { return undefined; } };
    const fromKey = key(from);
    // The inbox and the sub-sessions take the new session first: until the view is bound to it, the inbox is still found by the move's origin.
    // The inbox and the sub-sessions take the new session first: until the view is bound to it, the inbox is still found by the move's origin.
    // What was delivered to the old session stays its history: only input that is still queued goes on to the new one.
    const before = await this.broker.change(teams => {
      const inbox = this.inboxes.current(teams, bot) ?? this.inboxes.open(teams, bot, at) ?? fail('Team capacity reached.');
      const saved: SavedTeam[] = [detached(inbox)];
      const seat = inbox.members[0]!;
      inbox.members[0] = { ...seat, role: 'requester', hostId: to.hostId, providerId: to.providerId, nativeSessionId: to.nativeSessionId, cwd: target.cwd, creation: 'reserved', activity: 'unknown', summary: '', updatedAt: at };
      inbox.source = { ...inbox.source, hostId: to.hostId, providerId: to.providerId, nativeSessionId: to.nativeSessionId };
      inbox.messages = inbox.messages.filter(message => message.status === 'queued');
      delete inbox.deliveryReceipts;
      const box = inbox.inbox!;
      delete box.instructions; delete box.told;
      box.moves = [...box.moves ?? [], record].slice(-BOT_MOVES_KEPT);
      inbox.revision++; inbox.updatedAt = at;
      const tasks: Array<{ id: string; ownerId: string }> = [];
      for (const team of teams) {
        if (!team.task || team.status !== 'active' || team.task.state === 'ended' || !fromKey || key(team.members[1]!) !== fromKey) continue;
        saved.push(detached(team));
        const owner = team.members[1]!;
        team.members[1] = { ...owner, hostId: to.hostId, providerId: to.providerId, nativeSessionId: to.nativeSessionId, creation: 'reserved', updatedAt: at };
        team.source = { ...team.source, hostId: to.hostId, providerId: to.providerId, nativeSessionId: to.nativeSessionId };
        team.messages = team.messages.filter(message => message.to !== owner.id || message.status === 'queued');
        if (team.deliveryReceipts) team.deliveryReceipts = team.deliveryReceipts.filter(receipt => receipt.to !== owner.id);
        team.revision++; team.updatedAt = at;
        tasks.push({ id: team.id, ownerId: owner.id });
      }
      return { inboxId: inbox.id, saved, tasks };
    });
    try { await this.ports.rebind({ botId: bot.key, groupId: bot.groupId, viewId: bot.viewId }, { hostId: to.hostId, providerId: to.providerId, nativeSessionId: to.nativeSessionId, title: bot.name }); }
    catch (error) {
      // The bot stays where it was: its inbox and sub-sessions are put back as they were.
      await this.broker.change(teams => {
        for (const team of before.saved) { const index = teams.findIndex(item => item.id === team.id); if (index >= 0) teams[index] = { ...team, revision: teams[index]!.revision + 1, updatedAt: this.now() }; }
      }).catch(() => undefined);
      this.end(bot.key, move, 'failed', { failure: 'rebind_failed', reason: error instanceof Error ? error.message : 'The bot could not be bound to its new session.' });
      return;
    }
    const moved = this.bot(bot.key) ?? { ...bot, hostId: to.hostId, providerId: to.providerId, nativeSessionId: to.nativeSessionId };
    for (const task of before.tasks) await this.broker.provision(task.id, task.ownerId).catch(() => undefined);
    const inbox = this.broker.ports.read().find(team => team.id === before.inboxId), board = (inbox?.inbox?.board?.items ?? []).filter(item => boardItemOpen(item.status));
    const name = (hostId: string) => this.ports.hostName(hostId);
    // The opening note follows the standing instructions, which the inbox queues first because the new session was told nothing yet.
    await this.messages.notice(moved, ['move-opening', move.id], moveOpeningText({ name: bot.name, from: { host: name(from.hostId), provider: from.providerId }, to: { host: name(to.hostId), provider: to.providerId },
      at: new Date(at).toISOString(), ...(move.handoff ? { handoff: move.handoff } : {}), ...(move.branch ? { branch: move.branch } : {}),
      board: board.map(item => ({ key: item.key, title: item.title, status: item.status })), gist })).catch(() => undefined);
    try { this.ports.release(from.hostId, from.providerId, from.nativeSessionId); } catch { /* The old Host may be gone; its runtime ends with it. */ }
    this.end(bot.key, move, 'moved');
  }

  /** The bot proposes to move; the person confirms it in the bot's details. */
  async propose(hostId: string, call: Call<'propose_move'>) {
    const bot = this.mainOf(hostId, call.owner), providerId = call.provider ?? bot.providerId;
    const facts = await this.ports.target(call.host, providerId);
    if (!facts) fail('No computer of this account has that id. list_hosts shows them.');
    const cwd = call.cwd ?? this.inbox(bot)?.members[0]?.cwd;
    const readiness = cwd ? await this.readinessOf(bot, { hostId: call.host, providerId, cwd }, undefined, false, facts) : undefined;
    this.proposals.set(bot.key, { at: this.now(), hostId: call.host, providerId, ...(call.cwd ? { cwd: call.cwd } : {}), reason: call.reason, ...(readiness ? { readiness } : {}) });
    const checked = !readiness ? ' Name the folder there (cwd) so its readiness can be checked.'
      : readiness.ready ? ' The target folder passed its check; the branch you push is checked when you report ready.'
      : ` The target folder is not ready yet: ${moveReadinessReason(readiness)} The person cannot start the move until it is.`;
    return { message: `Proposed. Tell the person in your reply where and why; they confirm the move in your details, and you are then asked to reach a checkpoint.${checked}`, ...(readiness ? { readiness } : {}) };
  }

  /** A page of a predecessor's conversation: `back` moves ago, before a cursor, the turns that contain a query. */
  async predecessor(hostId: string, call: Call<'read_predecessor'>) {
    const bot = this.mainOf(hostId, call.owner), moves = this.recorded(bot), back = call.back ?? 1;
    if (!moves.length) fail('You never moved: you have no predecessor.');
    const move = moves[moves.length - back] ?? fail(`You moved ${moves.length} time${moves.length === 1 ? '' : 's'}; back must be at most ${moves.length}.`);
    const place = move.from;
    const page = await this.ports.readPage(place.hostId, place.providerId, place.nativeSessionId, { limit: PREDECESSOR_PAGE_LIMIT, ...(call.before ? { before: call.before } : {}) });
    if (!page) fail('The Relay keeps no history of that session.');
    const query = call.query?.toLocaleLowerCase('en');
    const turns = turnsOf(page).filter(turn => !query || turn.text.toLocaleLowerCase('en').includes(query)).map(turn => ({ ...turn, text: clip(turn.text, PREDECESSOR_TEXT_LIMIT) }));
    return { back, moves: moves.length, predecessor: { host: this.ports.hostName(place.hostId), provider: place.providerId, session: place.nativeSessionId, movedAt: new Date(move.at).toISOString() },
      turns, ...(page!.hasOlder && page!.startCursor ? { older: page!.startCursor } : {}),
      message: `${turns.length} turn${turns.length === 1 ? '' : 's'}${query ? ` containing "${call.query}"` : ''}${page!.hasOlder ? '; pass older as before to read further back' : '; the start of that conversation'}.` };
  }
}

function fail404(): never { throw new BrokerError(404, 'bot_unknown', 'No such assistant on this account.'); }
