/**
 * Bot presence: the one state a bot shows like a contact in a chat list, from the facts the page already holds. One pure rule, read by the
 * roster's avatar dot, the conversation's second line and the details panel; nothing else decides what a bot's presence is.
 *
 * Priority, first match wins:
 *   needs you, offline for a reason that is not the session's (uninstalled, reconnecting, Host offline, provider missing),
 *   working, offline because the session cannot be opened, online (the runtime is resident), dormant (it is not).
 * `reconnecting` is offline with its own words while the Host's grace lasts. A bot whose Controller has not said whether its runtime is
 * resident has no presence yet (`undefined`): the page shows nothing rather than a guess that would flip.
 *
 * - Offline is not dormant: a dormant bot can be woken (opening it prepares for a few seconds), an offline one cannot be now.
 * - `asleep` (the person's Resting mark) does not change presence: it is its own mark beside it, and the runtime it released is dormant by itself.
 * - The offline reason clears by itself with its cause: the Host returns, the provider is found, or an open works (the facts change).
 */
import type { AgentStatus } from '@orchardworks/agent-remote-protocol';
import { hostCondition, type HostFacts } from './host-condition.js';
import { translator, type MessageKey, type Translate } from './messages.js';

export type PresenceState = 'needs_you' | 'working' | 'online' | 'dormant' | 'offline';
/** Why a bot is offline; `reconnecting` is the Host's grace, which comes back by itself within seconds. */
export type OfflineReason = 'host_uninstalled' | 'reconnecting' | 'host_offline' | 'provider_unavailable' | 'open_failed';

export interface BotPresenceFacts {
  /** The bot's main session's activity, as the shared session states give it. */
  readonly activity: AgentStatus | 'unknown' | 'offline';
  readonly host?: HostFacts & { readonly name?: string };
  /** The Host's provider for the bot: whether the Host offers it (found and switched on), and its name. */
  readonly provider?: { readonly name: string; readonly available: boolean };
  /** What the Host's Controller reports of the session's runtime; absent until it reports. */
  readonly residency?: { readonly resident: boolean; readonly openFailure?: string };
  /** The person's Resting mark. */
  readonly asleep: boolean;
  /** The row needs the person for a reason beyond its own turn: a bot it leads, a side task or a chain waits on them. */
  readonly needsYou?: boolean;
}

export interface BotPresence {
  readonly state: PresenceState;
  readonly reason?: OfflineReason;
  /** The code of the failure behind `open_failed`. */
  readonly failure?: string;
  /** The Resting mark, beside the presence. */
  readonly asleep: boolean;
}

export function botPresence(facts: BotPresenceFacts): BotPresence | undefined {
  const { activity, host, provider, residency, asleep } = facts;
  const mark = (state: PresenceState, extra: Pick<BotPresence, 'reason' | 'failure'> = {}): BotPresence => ({ state, ...extra, asleep });
  if (activity === 'waiting' || facts.needsYou) return mark('needs_you');
  const condition = host ? hostCondition(host) : undefined;
  if (condition?.state === 'uninstalled') return mark('offline', { reason: 'host_uninstalled' });
  if (condition?.state === 'reconnecting') return mark('offline', { reason: 'reconnecting' });
  if (condition?.state === 'offline' || activity === 'offline') return mark('offline', { reason: 'host_offline' });
  if (provider && !provider.available) return mark('offline', { reason: 'provider_unavailable' });
  if (activity === 'running' || activity === 'starting') return mark('working');
  if (residency?.openFailure && !residency.resident) return mark('offline', { reason: 'open_failed', failure: residency.openFailure });
  if (!residency) return undefined;
  return mark(residency.resident ? 'online' : 'dormant');
}

const STATE_WORDS: Readonly<Record<PresenceState, MessageKey>> = {
  needs_you: 'presence.needsYou', working: 'presence.working', online: 'presence.online', dormant: 'presence.dormant', offline: 'presence.offline',
};
const REASON_WORDS: Readonly<Record<Exclude<OfflineReason, 'open_failed'>, MessageKey>> = {
  host_offline: 'presence.reason.hostOffline', host_uninstalled: 'presence.reason.hostUninstalled', provider_unavailable: 'presence.reason.providerUnavailable', reconnecting: 'presence.reason.reconnecting',
};
/** The failure codes with their own short words; any other code says the session could not be opened. */
const FAILURE_CODES: ReadonlySet<string> = new Set(['native_unresponsive', 'native_exited', 'native_resume_timeout', 'native_session_unavailable', 'native_auth_missing', 'native_runtime_unavailable', 'process_spawn_failed', 'resume_rejected',
  'session_attach_failed', 'release_timeout', 'close_timeout', 'relay_register_failed', 'open_hung', 'workspace_unavailable', 'local_execution_policy', 'invalid_provider', 'provider_unavailable']);

export interface PresenceNames { readonly host?: string; readonly provider?: string }
export interface PresenceWords {
  /** One word: "Online", "Working", "Needs you", "Dormant", "Offline", or "Reconnecting" for the Host's grace. */
  readonly label: string;
  /** Why, for an offline bot ("Mac mini is offline", "Claude not found on Mac mini", "Could not open: the CLI stopped answering"). */
  readonly detail?: string;
}

export function presenceWords(presence: BotPresence, t: Translate = translator('en'), names: PresenceNames = {}): PresenceWords {
  const params = { host: names.host ?? t('presence.thisComputer'), provider: names.provider ?? t('presence.theAgent') };
  if (presence.state !== 'offline' || !presence.reason) return { label: t(STATE_WORDS[presence.state]) };
  if (presence.reason === 'reconnecting') return { label: t('presence.reconnecting'), detail: t(REASON_WORDS.reconnecting, params) };
  if (presence.reason !== 'open_failed') return { label: t('presence.offline'), detail: t(REASON_WORDS[presence.reason], params) };
  const why = presence.failure && FAILURE_CODES.has(presence.failure) ? t(`presence.failure.${presence.failure}` as MessageKey, params) : t('presence.failure.generic', params);
  return { label: t('presence.offline'), detail: t('presence.reason.openFailed', { ...params, why }) };
}

/** The text a screen reader and a tooltip give for the presence dot: the label, then the reason; the Resting mark is its own word. */
export function presenceTitle(presence: BotPresence, t: Translate = translator('en'), names: PresenceNames = {}): string {
  const { label, detail } = presenceWords(presence, t, names);
  return [label, detail, presence.asleep ? t('navigation.resting') : undefined].filter(Boolean).join(' · ');
}
