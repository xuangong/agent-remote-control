/**
 * Bot presence on the page: the shared rule (`derivePresence`, agent-remote-protocol; the Relay records transitions with the same one) over the facts the page
 * holds, then the words. Read by the roster's avatar dot, the conversation's second line and the details panel; nothing else decides what a bot's presence is.
 *
 * - The page maps what it knows of the Host (`hostCondition`), the provider and the Controller's residency report to `PresenceFacts`; the rule's priority is
 *   documented there.
 * - `asleep` (the person's Resting mark) does not change presence: it is its own mark beside it, and the runtime it released is dormant by itself.
 * - The offline reason clears by itself with its cause: the Host returns, the provider is found, or an open works (the facts change).
 */
import { derivePresence, type OfflineReason, type PresenceFacts, type PresenceHost, type PresenceState } from '@orchardworks/agent-remote-protocol';
import { hostCondition, type HostFacts } from './host-condition.js';
import { translator, type MessageKey, type Translate } from './messages.js';

export type { OfflineReason, PresenceState };

export interface BotPresenceFacts {
  /** The bot's main session's activity, as the shared session states give it. */
  readonly activity: PresenceFacts['activity'] | 'closed' | 'unknown' | 'offline';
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

/** The facts as the shared rule reads them. */
export function presenceFactsOf(facts: Omit<BotPresenceFacts, 'asleep'>): PresenceFacts {
  const host: PresenceHost | undefined = facts.host ? hostCondition(facts.host).state : undefined;
  return { activity: facts.activity, ...(host ? { host } : {}), ...(facts.provider ? { providerAvailable: facts.provider.available } : {}),
    ...(facts.residency ? { residency: facts.residency } : {}), ...(facts.needsYou ? { needsYou: true } : {}) };
}

export function botPresence(facts: BotPresenceFacts): BotPresence | undefined {
  const derived = derivePresence(presenceFactsOf(facts));
  return derived && { ...derived, asleep: facts.asleep };
}

const STATE_WORDS: Readonly<Record<PresenceState, MessageKey>> = {
  needs_you: 'presence.needsYou', working: 'presence.working', online: 'presence.online', dormant: 'presence.dormant', offline: 'presence.offline',
};
const REASON_WORDS: Readonly<Record<Exclude<OfflineReason, 'open_failed'>, MessageKey>> = {
  host_offline: 'presence.reason.hostOffline', host_uninstalled: 'presence.reason.hostUninstalled', provider_unavailable: 'presence.reason.providerUnavailable', reconnecting: 'presence.reason.reconnecting',
};
/** The failure codes with their own short words; any other code says the session could not be opened. */
const FAILURE_CODES: ReadonlySet<string> = new Set(['native_unresponsive', 'native_exited', 'native_resume_timeout', 'native_session_unavailable', 'native_auth_missing', 'native_runtime_unavailable', 'process_spawn_failed', 'resume_rejected',
  'session_attach_failed', 'release_timeout', 'close_timeout', 'relay_register_failed', 'open_hung', 'workspace_unavailable', 'workspace_missing', 'local_execution_policy', 'invalid_provider', 'provider_unavailable']);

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
