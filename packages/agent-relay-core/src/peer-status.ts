/**
 * What a bot sees of another bot before it writes to it: whether the other one can answer now. One pure rule over the facts the
 * Relay holds (its Host, its inbox, the person's pause), so `list_bots` and `read_bot` say the same thing. The first matching state wins:
 * uninstalled, reconnecting, offline, paused, waiting on the person, not responding, working, available.
 */
export type PeerState = 'available' | 'working' | 'waiting on the person' | 'paused' | 'reconnecting' | 'offline' | 'uninstalled' | 'not responding';

export interface PeerFacts {
  now: number;
  hostOnline: boolean;
  /** The Host lost its connection a moment ago and is expected back: the bot is briefly unavailable, not gone. */
  hostReconnecting?: boolean;
  /** When the Host's Controller said it was uninstalled: the bot cannot come back until the person reinstalls it or removes the computer. */
  hostUninstalledAt?: number;
  /** When the Host went offline, if the Relay saw it. */
  offlineSince?: number;
  /** The person paused the bot, or paused its unattended work. */
  paused: boolean;
  /** The bot's session shows a pending approval or question that only the person answers. */
  waitingOnPerson: boolean;
  activity: 'idle' | 'busy' | 'unknown';
  /** When the activity last changed. */
  activitySince?: number;
  /** Input that reached the Relay for the bot and is not picked up yet, and the age of the oldest. */
  queued: number;
  oldestQueuedAt?: number;
}
export interface PeerStatus { state: PeerState; /** How long the bot has been in this state, when known. */ forMs?: number; queued: number }

/** Input that stays unpicked this long while the bot is not in a turn means the bot does not answer. */
export const NOT_RESPONDING_AFTER_MS = 5 * 60_000;

const since = (facts: PeerFacts, at: number | undefined) => at === undefined ? {} : { forMs: Math.max(0, facts.now - at) };

export function peerStatus(facts: PeerFacts): PeerStatus {
  const { queued } = facts;
  if (facts.hostUninstalledAt !== undefined) return { state: 'uninstalled', ...since(facts, facts.hostUninstalledAt), queued };
  if (!facts.hostOnline && facts.hostReconnecting) return { state: 'reconnecting', ...since(facts, facts.offlineSince), queued };
  if (!facts.hostOnline) return { state: 'offline', ...since(facts, facts.offlineSince), queued };
  if (facts.paused) return { state: 'paused', queued };
  if (facts.waitingOnPerson) return { state: 'waiting on the person', ...since(facts, facts.activitySince), queued };
  if (queued > 0 && facts.activity !== 'busy' && facts.oldestQueuedAt !== undefined && facts.now - facts.oldestQueuedAt >= NOT_RESPONDING_AFTER_MS) return { state: 'not responding', forMs: facts.now - facts.oldestQueuedAt, queued };
  if (facts.activity === 'busy') return { state: 'working', ...since(facts, facts.activitySince), queued };
  return { state: 'available', queued };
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
export const peerStatusOut = (status: PeerStatus) => ({ status: status.state, ...(status.forMs !== undefined ? { for: spanText(status.forMs) } : {}), queued_input: status.queued });
