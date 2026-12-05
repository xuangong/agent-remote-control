/**
 * Warm set: the sessions of one Host the Relay asks its Controller to keep resident ahead of the person, best first. Pure: the facts and the time are the caller's.
 *
 * Contract.
 * - R1 A candidate is a session of the Host's owner that has a binding here. The ranking derives everything from state the Relay already holds (session states, the bot roster,
 *   routines, pending questions and what pages show); it keeps none of its own.
 * - R2 The kinds, in order: `busy` a turn runs or an approval or question waits for the person; `bot` a standing bot's main session; `routine` a session whose routine is due within
 *   `WARM_ROUTINE_LEAD_MS` (or overdue); `recent` a session a page shows, or with activity inside its window (`WARM_BOT_WINDOW_MS` for a bot's session, `WARM_PLAIN_WINDOW_MS` for
 *   a plain one); `sub` a sub-session whose bot is in one of the kinds before it. A running sub-session is `busy` whoever its bot is. Anything else is left out.
 * - R3 Within a kind: for `bot`, the bot whose routine is due first, then the primary bot; then the more recently active session; then the session key, so the order never depends on the
 *   order the candidates came in. `sub` follows the order of its bots.
 * - R4 At most `JOURNAL_WARM_MAX_SESSIONS` members are named.
 */
import { JOURNAL_WARM_MAX_SESSIONS } from '@orchardworks/agent-remote-protocol';

export const WARM_BOT_WINDOW_MS = 24 * 3_600_000;
export const WARM_PLAIN_WINDOW_MS = 2 * 3_600_000;
export const WARM_ROUTINE_LEAD_MS = 15 * 60_000;
/** Sessions a Controller keeps warm by default, when the owner chose nothing for the Host. */
export const WARM_DEFAULT_LIMIT = 8;

export type WarmTier = 'busy' | 'bot' | 'routine' | 'recent' | 'sub';
export interface WarmCandidate {
  sessionKey: string;
  agentId: string;
  /** A turn runs, or an approval or question waits for the person. */
  busy?: boolean;
  /** A standing bot's main session. */
  bot?: { primary?: boolean };
  /** A session of a bot (its main session or a sub-session), which keeps the longer window. */
  botSession?: boolean;
  /** When the next routine of the session is due. */
  routineDueAt?: number;
  /** The last activity the Relay knows of: a state change, a reply, a journal publication. */
  activeAt?: number;
  /** A page shows the session now. */
  shown?: boolean;
  /** The main session of the bot this sub-session belongs to. */
  subOf?: string;
}
export interface WarmRankOptions { now: number; botWindowMs?: number; plainWindowMs?: number; routineLeadMs?: number }
export interface WarmRanked { sessionKey: string; agentId: string; tier: WarmTier }

const ORDER: Record<WarmTier, number> = { busy: 0, bot: 1, routine: 2, recent: 3, sub: 4 };

export function rankWarmSet(candidates: readonly WarmCandidate[], options: WarmRankOptions): WarmRanked[] {
  const { now } = options, botWindow = options.botWindowMs ?? WARM_BOT_WINDOW_MS, plainWindow = options.plainWindowMs ?? WARM_PLAIN_WINDOW_MS, lead = options.routineLeadMs ?? WARM_ROUTINE_LEAD_MS;
  const activity = (candidate: WarmCandidate) => candidate.shown ? Number.POSITIVE_INFINITY : candidate.activeAt ?? Number.NEGATIVE_INFINITY;
  const standing = (candidate: WarmCandidate): WarmTier | undefined => {
    if (candidate.busy) return 'busy';
    if (candidate.bot) return 'bot';
    if (candidate.routineDueAt !== undefined && candidate.routineDueAt <= now + lead) return 'routine';
    if (candidate.shown || (candidate.activeAt !== undefined && now - candidate.activeAt <= (candidate.botSession ? botWindow : plainWindow))) return 'recent';
    return undefined;
  };
  const compare = (a: WarmCandidate, b: WarmCandidate): number => {
    const due = (x: WarmCandidate) => x.routineDueAt !== undefined && x.routineDueAt <= now + lead ? x.routineDueAt : Number.POSITIVE_INFINITY;
    return (due(a) - due(b) || 0) || Number(b.bot?.primary === true) - Number(a.bot?.primary === true) || (activity(b) - activity(a) || 0) || a.sessionKey.localeCompare(b.sessionKey);
  };
  const leading = candidates.flatMap(candidate => { const tier = standing(candidate); return tier && (candidate.subOf === undefined || tier === 'busy') ? [{ candidate, tier }] : []; })
    .sort((a, b) => ORDER[a.tier] - ORDER[b.tier] || compare(a.candidate, b.candidate));
  const position = new Map(leading.map((row, at) => [row.candidate.sessionKey, at] as const));
  const subs = candidates.filter(candidate => candidate.subOf !== undefined && !candidate.busy && position.has(candidate.subOf))
    .sort((a, b) => position.get(a.subOf!)! - position.get(b.subOf!)! || (activity(b) - activity(a) || 0) || a.sessionKey.localeCompare(b.sessionKey));
  return [...leading.map(({ candidate, tier }) => ({ sessionKey: candidate.sessionKey, agentId: candidate.agentId, tier })),
    ...subs.map(candidate => ({ sessionKey: candidate.sessionKey, agentId: candidate.agentId, tier: 'sub' as const }))].slice(0, JOURNAL_WARM_MAX_SESSIONS);
}
