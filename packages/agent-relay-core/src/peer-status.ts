/**
 * What a bot sees of another bot before it writes to it: whether the other one can answer now. One pure rule over the facts the
 * Relay holds (its Host, its inbox, the person's pause), so `list_bots` and `read_bot` say the same thing. The first matching state wins:
 * uninstalled, reconnecting, offline (its Host, its provider or its session cannot be reached), paused, waiting on the person, not responding, working, held (normal priority), dormant, available.
 *
 * `dormant` is a bot that can be woken but whose runtime is not open on its Host: it answers after a few seconds of preparing. It is told apart from `offline`,
 * which cannot be woken now. `reason` names the cause of `offline` by the same codes the page words (`host_offline`, `host_uninstalled`, `provider_unavailable`, or the code of
 * the failure that stopped the session opening).
 */
export type PeerState = 'available' | 'working' | 'waiting on the person' | 'paused' | 'reconnecting' | 'offline' | 'uninstalled' | 'not responding' | 'held (normal priority)' | 'dormant';

export interface PeerFacts {
  now: number;
  hostOnline: boolean;
  /** The Host lost its connection a moment ago and is expected back: the bot is briefly unavailable, not gone. */
  hostReconnecting?: boolean;
  /** When the Host's Controller said it was uninstalled: the bot cannot come back until the person reinstalls it or removes the computer. */
  hostUninstalledAt?: number;
  /** When the Host went offline, if the Relay saw it. */
  offlineSince?: number;
  /** The Host's provider for the bot's session is not available there (not found or switched off). */
  providerUnavailable?: boolean;
  /** The code of the failure that stopped the bot's main session opening, while no open has worked since. */
  openFailure?: string;
  /** Whether the bot's runtime is open on its Host: known only when its Controller reports residency, otherwise absent. */
  resident?: boolean;
  /** The person paused the bot, or paused its unattended work. */
  paused: boolean;
  /** The bot's session shows a pending approval or question that only the person answers. */
  waitingOnPerson: boolean;
  activity: 'idle' | 'busy' | 'unknown';
  /** When the activity last changed. */
  activitySince?: number;
  /** Input that reached the Relay for the bot and is not picked up yet, held or not; and when the oldest of the input given to its Host now arrived. */
  queued: number;
  oldestQueuedAt?: number;
  /** When the first normal message held for the bot's next turn goes by itself, while one is held (coordination gaps design 4). */
  heldUntil?: number;
}
export interface PeerStatus { state: PeerState; /** Why the bot is offline. */ reason?: string; /** How long the bot has been in this state, when known. */ forMs?: number; /** How long until held input goes by itself. */ leftMs?: number; queued: number }

/** Input that stays unpicked this long while the bot is not in a turn means the bot does not answer. */
export const NOT_RESPONDING_AFTER_MS = 5 * 60_000;

const since = (facts: PeerFacts, at: number | undefined) => at === undefined ? {} : { forMs: Math.max(0, facts.now - at) };

export function peerStatus(facts: PeerFacts): PeerStatus {
  const { queued } = facts;
  if (facts.hostUninstalledAt !== undefined) return { state: 'uninstalled', reason: 'host_uninstalled', ...since(facts, facts.hostUninstalledAt), queued };
  if (!facts.hostOnline && facts.hostReconnecting) return { state: 'reconnecting', ...since(facts, facts.offlineSince), queued };
  if (!facts.hostOnline) return { state: 'offline', reason: 'host_offline', ...since(facts, facts.offlineSince), queued };
  if (facts.providerUnavailable) return { state: 'offline', reason: 'provider_unavailable', queued };
  if (facts.openFailure && facts.resident !== true) return { state: 'offline', reason: facts.openFailure, queued };
  if (facts.paused) return { state: 'paused', queued };
  if (facts.waitingOnPerson) return { state: 'waiting on the person', ...since(facts, facts.activitySince), queued };
  if (queued > 0 && facts.activity !== 'busy' && facts.oldestQueuedAt !== undefined && facts.now - facts.oldestQueuedAt >= NOT_RESPONDING_AFTER_MS) return { state: 'not responding', forMs: facts.now - facts.oldestQueuedAt, queued };
  if (facts.activity === 'busy') return { state: 'working', ...since(facts, facts.activitySince), queued };
  if (facts.heldUntil !== undefined) return { state: 'held (normal priority)', leftMs: Math.max(0, facts.heldUntil - facts.now), queued };
  return { state: facts.resident === false ? 'dormant' : 'available', queued };
}

/** A span as a bot reads it: "45 s", "12 min", "3 h", "2 days". */
export function spanText(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours} h` : `${Math.floor(hours / 24)} days`;
}

/** The status as `list_bots` and `read_bot` give it: the state, how long, and the input waiting. */
export const peerStatusOut = (status: PeerStatus) => ({ status: status.state, ...(status.reason ? { reason: status.reason } : {}), ...(status.forMs !== undefined ? { for: spanText(status.forMs) } : {}), ...(status.leftMs !== undefined ? { left: spanText(status.leftMs) } : {}), queued_input: status.queued });
