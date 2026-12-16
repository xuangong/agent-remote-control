/**
 * Warm facts: the candidates for the Host's warm set (`warm-set.ts`), read from state the Relay already holds.
 *
 * Contract.
 * - F1 A candidate is a binding of the Host that is the owner's own main session: not a native child, and not a session another user created.
 * - F2 `busy` is a running, waiting or background state, or a pending inbox question unless the owner released the session. `activeAt` is the latest of the state's change, update and reply times, the last
 *   time a page showed the session and the time of its journal head (which the Relay keeps across its own restarts, when no page is listening for states).
 * - F3 A standing bot is `bot` with its primary mark and `botSession`; its earliest routine still to run (not paused, not finished) is `routineDueAt`.
 * - F4 A live sub-session (a task whose requester seat is the bot's main session) is `botSession` and `subOf` its bot's session key; an ended one is a plain session.
 * - F5 Nothing but identity and these figures leaves this module: no title, preview, path or text.
 *
 * Pure: the state is the caller's.
 */
import type { SessionActivityState } from '@orchardworks/agent-remote-protocol';
import type { SavedTeam } from './team-delivery.js';
import type { WarmCandidate } from './warm-set.js';

export interface WarmBinding { hostId: string; providerId: string; nativeSessionId: string; agentId: string; creatorSubject?: string; parentNativeSessionId?: string }
export interface WarmState { providerId: string; nativeSessionId: string; state: SessionActivityState; changedAt: number; updatedAt?: number; replyAt?: number }
export interface WarmBot { key: string; hostId: string; providerId: string; nativeSessionId: string; primary?: boolean }
export interface WarmFacts {
  hostId: string;
  ownerSubject?: string;
  bindings: Iterable<WarmBinding>;
  states: Iterable<WarmState>;
  bots: readonly WarmBot[];
  teams: ReadonlyArray<Pick<SavedTeam, 'inbox' | 'task' | 'members' | 'status'>>;
  /** The keys the owner explicitly put to sleep. */
  released?: ReadonlySet<string>;
  /** The session keys pages show now. */
  shown: ReadonlySet<string>;
  /** When each session key was last seen shown. */
  lastShownAt: ReadonlyMap<string, number>;
  /** The time of each session's journal head (the Relay's own store), by session key. */
  headActivity?: ReadonlyMap<string, number>;
}

const keyOf = (providerId: string, nativeSessionId: string) => `${providerId}:${nativeSessionId}`;

export function collectWarmCandidates(facts: WarmFacts): WarmCandidate[] {
  const states = new Map<string, WarmState>();
  for (const state of facts.states) states.set(keyOf(state.providerId, state.nativeSessionId), state);
  const bots = new Map(facts.bots.filter(bot => bot.hostId === facts.hostId).map(bot => [keyOf(bot.providerId, bot.nativeSessionId), bot] as const));
  const inbox = (botId: string) => facts.teams.find(team => team.status === 'active' && team.inbox?.botId === botId)?.inbox;
  const subOf = new Map<string, string>();
  for (const team of facts.teams) {
    if (!team.task || team.task.state === 'ended') continue;
    const requester = team.members.find(member => member.role === 'requester' && member.hostId === facts.hostId && member.nativeSessionId !== undefined);
    const worker = team.members.find(member => member.role !== 'requester' && member.hostId === facts.hostId && member.nativeSessionId !== undefined);
    if (!requester || !worker) continue;
    const botKey = keyOf(requester.providerId, requester.nativeSessionId!);
    if (bots.has(botKey)) subOf.set(keyOf(worker.providerId, worker.nativeSessionId!), botKey);
  }
  const candidates: WarmCandidate[] = [];
  for (const binding of facts.bindings) {
    if (binding.hostId !== facts.hostId || binding.parentNativeSessionId !== undefined) continue;
    if (binding.creatorSubject !== undefined && binding.creatorSubject !== facts.ownerSubject) continue;
    const sessionKey = keyOf(binding.providerId, binding.nativeSessionId);
    const state = states.get(sessionKey), bot = bots.get(sessionKey), parent = subOf.get(sessionKey);
    const box = bot ? inbox(bot.key) : undefined;
    const routines = (box?.routines ?? []).filter(routine => !routine.paused && !routine.finished && routine.dueAt !== undefined);
    const due = routines.length ? Math.min(...routines.map(routine => routine.dueAt!)) : undefined;
    const times = [state?.changedAt, state?.updatedAt, state?.replyAt, facts.lastShownAt.get(sessionKey), facts.headActivity?.get(sessionKey)].filter((time): time is number => time !== undefined);
    // Background work still running after a turn keeps its runtime as busy as the turn did: releasing it would end that work.
    const hostBusy = state?.state === 'running' || state?.state === 'waiting' || state?.state === 'background';
    // The inbox poll can still show a question the Host already answered. Only live work can undo a release.
    const busy = hostBusy || (box?.waiting === true && !facts.released?.has(sessionKey));
    candidates.push({ sessionKey, agentId: binding.agentId, ...(busy ? { busy: true } : {}), ...(bot ? { bot: bot.primary ? { primary: true } : {} } : {}),
      ...(bot || parent ? { botSession: true } : {}), ...(due !== undefined ? { routineDueAt: due } : {}), ...(times.length ? { activeAt: Math.max(...times) } : {}),
      ...(facts.shown.has(sessionKey) ? { shown: true } : {}), ...(parent ? { subOf: parent } : {}) });
  }
  return candidates;
}
