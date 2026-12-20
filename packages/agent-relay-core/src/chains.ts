/**
 * The account's chains (bots design 7), kept beside its Teams. A chain is named by its cause: the person's input to a session, a
 * timer of a bot, or a bot's turn whose cause the Relay cannot tell. A call finds its chain from the turn it is made in; what the call
 * did is added to the chain's counts. The account keeps at most `CHAIN_LIMIT` chains and none past `CHAIN_RETENTION_MS`: the oldest
 * go first.
 */
import { createHash, randomUUID } from 'node:crypto';
import { CHAIN_APPROVAL_LIMIT, CHAIN_BOT_LIMIT, CHAIN_LIMIT, CHAIN_RETENTION_MS, type BotChain, type ChainThresholds, type TurnCause } from '@orchardworks/agent-remote-protocol';
import type { SavedTeam } from './team-delivery.js';
import type { ChainScope } from './chain-scope.js';
import { folderCovers } from './sub-session-approvals.js';

export interface ChainStore { publishMemory?(next: BotChain[]): void; read(): readonly BotChain[]; change<T>(update: (chains: BotChain[]) => T): Promise<T>;
  thresholds(): ChainThresholds; setThresholds(thresholds: ChainThresholds): Promise<void> }
export type Passed = NonNullable<BotChain['passed']>[number];
type Session = { providerId: string; nativeSessionId: string };
const fail = (message: string): never => { throw new Error(message); };
/** The chain already holds the most standing approvals. */
export class ChainApprovalLimitError extends Error { constructor() { super('This chain already holds the most standing approvals; revoke one first.'); } }
const chainId = (parts: unknown[]) => 'c_' + createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 16);
/** The chain of the person's input to a session, named by its message. */
export const personChainId = (session: Session, messageId: string) => chainId(['person', session.providerId, session.nativeSessionId, messageId]);
/** The chain the person's edit of a bot's board starts at that bot. */
export const editChainId = (botId: string, at: number) => chainId(['edit', botId, at]);
/** The chain of one goal of a sub-session: its turns are unattended work of the bot that set it. */
export const goalChainId = (teamId: string, startedAt: number) => chainId(['goal', teamId, startedAt]);
/** The chain of one run of a routine: named by the bot's inbox, the routine and the run. */
export const routineChainId = (inboxId: string, routine: string, at: number, run: number) => chainId(['routine', inboxId, routine, at, run]);

/** An in-memory store, for a broker without saved state. */
export function memoryChains(): ChainStore {
  let chains: BotChain[] = [], thresholds: ChainThresholds = {};
  return { publishMemory: next => { chains = next; }, read: () => chains, change: async update => { const draft = structuredClone(chains); const value = update(draft); chains = draft; return value; },
    thresholds: () => thresholds, setThresholds: async next => { thresholds = structuredClone(next); } };
}

export class BotChains {
  constructor(private readonly store: ChainStore, private readonly now: () => number, private readonly sameSession: (a: Session & { hostId: string }, b: Session & { hostId: string }) => boolean,
    /** A chain passed one of the person's thresholds: told once for each. */
    private readonly passed: (chain: BotChain, passed: Passed[]) => void = () => {}) {}
  /**
   * The chain of a bot's turn. The person's input names one by its message; input the Relay framed belongs to the chain of the latest
   * message the Relay handed to that session; a turn with neither starts a chain of its own.
   */
  find(teams: readonly SavedTeam[], session: Session & { hostId: string }, cause: TurnCause | undefined): { id: string; cause: BotChain['cause'] } {
    return this.known(teams, session, cause) ?? { id: chainId(['bot', randomUUID()]), cause: 'bot' };
  }
  /** The chain of a bot's turn when the turn has one: the person's input names it, or the Relay framed the input of a message in it (see `enters`). */
  known(teams: readonly SavedTeam[], session: Session & { hostId: string }, cause: TurnCause | undefined): { id: string; cause: BotChain['cause'] } | undefined {
    if (cause?.kind === 'person') return { id: personChainId(session, cause.messageId), cause: 'person' };
    let latest: { id: string; at: number } | undefined;
    for (const team of teams) for (const member of team.members) {
      if (!member.chain || !member.nativeSessionId || latest && member.chain.at <= latest.at) continue;
      if (this.sameSession({ hostId: member.hostId, providerId: member.providerId, nativeSessionId: member.nativeSessionId }, session)) latest = member.chain;
    }
    return latest ? { id: latest.id, cause: 'bot' } : undefined;
  }
  /**
   * Whether a session that takes a message of a chain works in that chain. A routine run's bot takes one turn in the run's chain in its main
   * session, the turn the run woke; once that turn has ended, a later message of the chain (a reply to what the turn asked) starts the bot's
   * own work, not the run's.
   */
  enters(teams: readonly SavedTeam[], chainId: string, session: Session & { hostId: string }): boolean {
    return !teams.some(team => {
      const seat = team.inbox ? team.members[0] : undefined;
      return !!seat?.nativeSessionId && team.inbox!.routines?.some(routine => routine.runs.some(run => run.chain === chainId && run.wokenTurnEndedAt !== undefined))
        && this.sameSession({ hostId: seat.hostId, providerId: seat.providerId, nativeSessionId: seat.nativeSessionId }, session);
    });
  }
  /**
   * A session's turn ended: it leaves the chain an unattended cause started (a routine's run, an event), which held only that turn. Its next turn
   * belongs to the chain of the message that starts it, or to a chain of its own; a person's chain and a bot's chain stay with the session.
   */
  leave(teams: SavedTeam[], session: Session & { hostId: string }, originalChain?: string): void {
    for (const member of this.held(teams, session)) if (!originalChain || member.chain?.id === originalChain) delete member.chain;
  }
  /** Whether the session works in a chain an unattended cause started, which it leaves when its turn ends. */
  holds(teams: readonly SavedTeam[], session: Session & { hostId: string }): boolean { return this.held(teams, session).length > 0; }
  private held<T extends SavedTeam>(teams: readonly T[], session: Session & { hostId: string }): T['members'] {
    return teams.flatMap(team => team.members.filter(member => !!member.chain && !!member.nativeSessionId && this.unattended(member.chain.id)
      && this.sameSession({ hostId: member.hostId, providerId: member.providerId, nativeSessionId: member.nativeSessionId }, session)));
  }
  /** Apply turn usage and thresholds inside the caller's transaction. Notify only after the commit. */
  countIn(chain: BotChain, now: number, turn?: { tokens: number; costUsd?: number; estimatedUsd?: number }, limits = this.store.thresholds()): Passed[] {
    if (turn) {
      chain.turns++; chain.usage.tokens += turn.tokens;
      if (turn.costUsd !== undefined) chain.usage.costUsd = (chain.usage.costUsd ?? 0) + turn.costUsd;
      if (turn.estimatedUsd !== undefined) chain.usage.estimatedUsd = (chain.usage.estimatedUsd ?? 0) + turn.estimatedUsd;
    }
    chain.updatedAt = now;
    // What the chain passed for the first time, measured against the person's thresholds as they are now.
    const over = { tokens: limits.tokens !== undefined && chain.usage.tokens >= limits.tokens, depth: limits.depth !== undefined && chain.depth >= limits.depth,
      minutes: limits.minutes !== undefined && now - chain.startedAt >= limits.minutes * 60_000 };
    const passed = (Object.keys(over) as Passed[]).filter(key => over[key] && !chain.passed?.includes(key));
    if (passed.length) chain.passed = [...chain.passed ?? [], ...passed];
    return passed;
  }
  /** Adds what a call in a chain did, starting the chain at this bot if it is new. */
  async record(scope: ChainScope, start: { cause: BotChain['cause']; bot: string }, turn?: { tokens: number; costUsd?: number; estimatedUsd?: number }): Promise<void> {
    if (!turn && !scope.messages && !scope.created && !scope.subSessions && !scope.bots.size) return;
    const crossed = await this.store.change(chains => this.stage(chains, scope, start, turn));
    if (crossed) this.notify(crossed);
  }
  notify(crossed: { chain: BotChain; passed: Passed[] }): void { this.passed(crossed.chain, crossed.passed); }
  stage(chains: BotChain[], scope: ChainScope, start: { cause: BotChain['cause']; bot: string }, turn?: { tokens: number; costUsd?: number; estimatedUsd?: number }) {
    const limits = this.store.thresholds();
    const now = this.now();
    const chain = chains.find(item => item.id === scope.id) ?? began(chains, scope.id, start, now);
    for (const bot of scope.bots) if (!chain.bots.includes(bot) && chain.bots.length < CHAIN_BOT_LIMIT) chain.bots.push(bot);
    chain.messages += scope.messages; chain.created += scope.created; if (scope.subSessions) chain.subSessions = (chain.subSessions ?? 0) + scope.subSessions; chain.depth = Math.max(chain.depth, scope.depth);
    const passed = this.countIn(chain, now, turn, limits);
    const found = structuredClone(chain);
    prune(chains, now);
    return passed.length ? { chain: found, passed } : undefined;
  }
  /** The person allowed tool use in a folder for the rest of a chain, which starts at this bot if it is new; the same choice twice is one. */
  async approve(id: string, start: { cause: BotChain['cause']; bot: string }, cwd: string): Promise<void> {
    await this.store.change(chains => {
      const now = this.now(), chain = chains.find(item => item.id === id) ?? began(chains, id, start, now);
      if (chain.approvals?.some(item => folderCovers(item.cwd, cwd))) return;
      if ((chain.approvals?.length ?? 0) >= CHAIN_APPROVAL_LIMIT) throw new ChainApprovalLimitError();
      (chain.approvals ??= []).push({ cwd, at: now, applied: 0 });
      chain.updatedAt = now;
    });
  }
  /**
   * Whether a standing approval of this chain covers tool use in this folder or a folder under it, counting the use. A chain the
   * person stopped, or stopped for this bot, answers nothing; a chain past its retention is gone, and so are its approvals.
   */
  async covers(id: string, bot: string, cwd: string): Promise<boolean> {
    if (this.stopped(id, bot) || !this.store.read().some(chain => chain.id === id && chain.approvals?.some(item => folderCovers(item.cwd, cwd)))) return false;
    await this.store.change(chains => { chains.find(item => item.id === id)!.approvals!.find(item => folderCovers(item.cwd, cwd))!.applied++; });
    return true;
  }
  /** The person ends a standing approval: tool use in that folder asks again. */
  async revoke(id: string, cwd: string): Promise<void> {
    await this.store.change(chains => {
      const chain = chains.find(item => item.id === id) ?? fail('No chain of this account has that id.');
      const kept = (chain.approvals ?? []).filter(item => item.cwd !== cwd);
      if (kept.length === (chain.approvals?.length ?? 0)) fail('That approval is not standing in this chain.');
      if (kept.length) chain.approvals = kept; else delete chain.approvals;
    });
  }
  thresholds(): ChainThresholds { return this.store.thresholds(); }
  setThresholds(thresholds: ChainThresholds): Promise<void> { return this.store.setThresholds(thresholds); }
  /** Marks a chain, or one bot's part of it, as stopped by the person. */
  async stop(id: string, botId?: string): Promise<void> {
    await this.store.change(chains => {
      const chain = chains.find(item => item.id === id) ?? fail('No chain of this account has that id.');
      if (botId) { if (!(chain.stoppedBots ??= []).includes(botId)) chain.stoppedBots.push(botId); } else chain.stopped = this.now();
      chain.updatedAt = this.now();
    });
  }
  /** Whether the person stopped this chain, or this bot's part of it. */
  stopped(id: string, botId: string): boolean {
    const chain = this.store.read().find(item => item.id === id);
    return !!chain && (chain.stopped !== undefined || !!chain.stoppedBots?.includes(botId));
  }
  /** Whether the chain began without the person: a routine, an event or a goal's turns started it. Its bots may pause or delete routines and set none. */
  unattended(id: string): boolean {
    const cause = this.store.read().find(item => item.id === id)?.cause;
    return cause === 'routine' || cause === 'event' || cause === 'timer' || cause === 'goal';
  }
  list(): BotChain[] { return [...this.store.read()].sort((a, b) => b.updatedAt - a.updatedAt); }
}
/** Starts a chain. An account that keeps the most chains loses its oldest first, so the new one always fits. */
function began(chains: BotChain[], id: string, start: { cause: BotChain['cause']; bot: string }, now: number): BotChain {
  prune(chains, now);
  if (chains.length >= CHAIN_LIMIT) chains.splice(CHAIN_LIMIT - 1);
  const chain: BotChain = { id, cause: start.cause, bot: start.bot, bots: [start.bot], messages: 0, turns: 0, created: 0, depth: 0, usage: { tokens: 0 }, startedAt: now, updatedAt: now };
  chains.push(chain);
  return chain;
}
function prune(chains: BotChain[], now: number): void {
  const kept = chains.filter(chain => now - chain.updatedAt <= CHAIN_RETENTION_MS).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, CHAIN_LIMIT);
  chains.splice(0, chains.length, ...kept);
}
