import { derivePresence, PRESENCE_STALE_WAITING_MS, PRESENCE_STUCK_WORKING_MS, sessionErrorWords, type DelegatedWork, type PresenceFacts, type PresenceHost, type PresenceAbnormal, type SessionActivityState } from '@orchardworks/agent-remote-protocol';
import type { PresenceObservation } from './presence-ledger.js';

/**
 * Presence facts: what the Relay reads of a bot's Host and session, as the shared presence rule's `PresenceFacts` (`presenceFactsOf`) and as one observation for the ledger (`observationOf`).
 * The page reads the same rule through its own facts (`agent-client` `botPresence`), and both tables of vectors are the one `BOT_PRESENCE_VECTORS`, so the two cannot disagree.
 *
 * Contract.
 * - F1 The Host is `uninstalled` when its Controller said so, `online` when it is connected, `reconnecting` inside its grace, else `offline`; an unknown Host is no fact.
 * - F2 Residency is known once the Host has reported its states at all: a session it does not list is not resident. Before that there is no residency, and so no presence.
 * - F3 A turn running with no change for `PRESENCE_STUCK_WORKING_MS` is working with no progress; a request for the person that the Controller says is no longer pending, shown for
 *   `PRESENCE_STALE_WAITING_MS`, is a stale card; an offline bot is abnormal unless it is only inside the Host's grace.
 * - F4 The words of a reason are the Relay's English and carry codes and the provider's id only; a page words the codes itself.
 * - F5 Delegated work is the count of the bot's sub-sessions that work now, each read with what its own Host reports, so a bot whose sub-session works on any Host is online.
 *
 * Pure: the world is the caller's.
 */
export interface PresenceWorld {
  now: number;
  bot: { hostId: string; providerId: string };
  host: { online: boolean; reconnecting?: boolean; uninstalled?: boolean } | undefined;
  /** Whether the Host offers the bot's provider; undefined when unknown. */
  providerAvailable: boolean | undefined;
  /** What the Host's Controller reported of its sessions; undefined until it reports any. `session` is the bot's main session's entry, absent when the Host does not list it. */
  reports: { session?: { state: SessionActivityState; changedAt: number; resident?: boolean; openFailure?: string; staleWaiting?: boolean } } | undefined;
  /** Since when the session has been seen with a stale request, when it has. */
  staleSince?: number;
  /** The bot's sub-sessions working now, read with what their own Hosts report (`liveSubSessionActivity`); the Relay knows no native subagents. */
  delegated?: DelegatedWork;
}

const hostOf = (host: PresenceWorld['host']): PresenceHost | undefined => !host ? undefined : host.uninstalled ? 'uninstalled' : host.online ? 'online' : host.reconnecting ? 'reconnecting' : 'offline';

export function presenceFactsOf(world: PresenceWorld): PresenceFacts {
  const host = hostOf(world.host), session = world.reports?.session;
  const activity: PresenceFacts['activity'] = host && host !== 'online' ? 'offline' : session ? session.state : 'unknown';
  return { activity, ...(host ? { host } : {}), ...(world.providerAvailable === undefined ? {} : { providerAvailable: world.providerAvailable }),
    ...(world.reports ? { residency: { resident: session?.resident === true, ...(session?.openFailure ? { openFailure: session.openFailure } : {}) } } : {}),
    ...(world.delegated ? { delegated: world.delegated } : {}) };
}

const minutes = (ms: number) => Math.max(1, Math.round(ms / 60_000));
export function reasonWords(observation: Pick<PresenceObservation, 'reason' | 'failure' | 'abnormal' | 'providerId'>, ms?: number): string | undefined {
  switch (observation.abnormal) {
    case 'stuck_working': return `A turn has made no progress for ${minutes(ms ?? PRESENCE_STUCK_WORKING_MS)} minutes.`;
    case 'stale_needs_you': return 'A request for the person is shown but is no longer pending at the CLI.';
    default: break;
  }
  switch (observation.reason) {
    case 'host_offline': return 'The Host is offline.';
    case 'host_uninstalled': return "The Host's Controller was uninstalled.";
    case 'reconnecting': return 'The Host is reconnecting.';
    case 'provider_unavailable': return `${observation.providerId ?? 'The provider'} is not available on the Host.`;
    case 'open_failed': return (observation.failure && sessionErrorWords(observation.failure)?.en) || 'The session could not be opened.';
    default: return undefined;
  }
}

export function observationOf(world: PresenceWorld): PresenceObservation | undefined {
  const derived = derivePresence(presenceFactsOf(world));
  if (!derived) return undefined;
  const session = world.reports?.session;
  let abnormal: PresenceAbnormal | undefined;
  if (derived.state === 'offline' && derived.reason !== 'reconnecting') abnormal = 'offline';
  else if (derived.state === 'working' && session && world.now - session.changedAt >= PRESENCE_STUCK_WORKING_MS) abnormal = 'stuck_working';
  else if (derived.state === 'needs_you' && session?.staleWaiting && world.staleSince !== undefined && world.now - world.staleSince >= PRESENCE_STALE_WAITING_MS) abnormal = 'stale_needs_you';
  const words = reasonWords({ ...(derived.reason ? { reason: derived.reason } : {}), ...(derived.failure ? { failure: derived.failure } : {}), ...(abnormal ? { abnormal } : {}), providerId: world.bot.providerId },
    abnormal === 'stuck_working' && session ? world.now - session.changedAt : undefined);
  return { state: derived.state, ...(derived.reason ? { reason: derived.reason } : {}), ...(derived.failure ? { failure: derived.failure } : {}), ...(abnormal ? { abnormal } : {}),
    hostId: world.bot.hostId, providerId: world.bot.providerId, ...(words ? { reasonWords: words } : {}), reachable: world.host?.online === true && !world.host.uninstalled };
}
