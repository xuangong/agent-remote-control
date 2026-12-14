import type { DerivedPresence, PresenceFacts } from '../bot-presence.js';

/**
 * The precedence of a bot's presence as named rows: facts in, presence out. The Relay's recorder and the page's display both read this table, each through its own
 * adapter from the facts it holds to `PresenceFacts`, so a disagreement between them fails by the row's name. Every pair of neighbouring states and every offline cause has a row.
 */
export interface BotPresenceVector { readonly name: string; readonly facts: PresenceFacts; readonly presence: DerivedPresence | undefined }

const RESIDENT = { resident: true } as const, DORMANT = { resident: false } as const;

export const BOT_PRESENCE_VECTORS: readonly BotPresenceVector[] = [
  { name: 'a pending approval raises a hand, above everything', facts: { activity: 'waiting', host: 'online', residency: RESIDENT }, presence: { state: 'needs_you' } },
  { name: 'a hand raised beats an offline Host, a missing provider and a failed open', facts: { activity: 'waiting', host: 'offline', providerAvailable: false, residency: { resident: false, openFailure: 'native_exited' } }, presence: { state: 'needs_you' } },
  { name: 'a row that needs the person for a bot it leads raises a hand too', facts: { activity: 'idle', host: 'online', residency: DORMANT, needsYou: true }, presence: { state: 'needs_you' } },
  { name: 'a running turn is working', facts: { activity: 'running', host: 'online', residency: RESIDENT }, presence: { state: 'working' } },
  { name: 'a starting turn is working', facts: { activity: 'starting', host: 'online', residency: RESIDENT }, presence: { state: 'working' } },
  { name: 'working beats a dormant reading', facts: { activity: 'running', host: 'online', residency: DORMANT }, presence: { state: 'working' } },
  { name: 'an idle bot with its runtime resident is online', facts: { activity: 'idle', host: 'online', residency: RESIDENT }, presence: { state: 'online' } },
  { name: 'a failed turn does not change presence: the resident bot is online', facts: { activity: 'failed', host: 'online', residency: RESIDENT }, presence: { state: 'online' } },
  { name: 'an idle bot whose runtime is not resident is dormant', facts: { activity: 'idle', host: 'online', residency: DORMANT }, presence: { state: 'dormant' } },
  { name: 'a closed session is dormant', facts: { activity: 'closed', host: 'online', residency: DORMANT }, presence: { state: 'dormant' } },
  { name: 'P20: a dormant bot the reader\'s own open wakes is online, never dormant while it wakes', facts: { activity: 'idle', host: 'online', residency: { resident: false, waking: true } }, presence: { state: 'online' } },
  { name: 'P20: an open that fails is offline with the failure, not online', facts: { activity: 'idle', host: 'online', residency: { resident: false, waking: true, openFailure: 'native_unresponsive' } }, presence: { state: 'offline', reason: 'open_failed', failure: 'native_unresponsive' } },
  { name: 'P20: a wake on a Host that is away is offline', facts: { activity: 'idle', host: 'offline', residency: { resident: false, waking: true } }, presence: { state: 'offline', reason: 'host_offline' } },
  { name: 'a bot whose Controller has not said whether it is resident has no presence yet', facts: { activity: 'idle', host: 'online' }, presence: undefined },
  { name: 'an unknown activity with residency known is read by residency', facts: { activity: 'unknown', host: 'online', residency: RESIDENT }, presence: { state: 'online' } },
  { name: 'an offline Host is offline, with the Host as the reason', facts: { activity: 'offline', host: 'offline', residency: RESIDENT }, presence: { state: 'offline', reason: 'host_offline' } },
  { name: 'an offline activity alone is an offline Host', facts: { activity: 'offline' }, presence: { state: 'offline', reason: 'host_offline' } },
  { name: 'a Host that lost its connection a moment ago is reconnecting: offline, with the grace as the reason', facts: { activity: 'offline', host: 'reconnecting' }, presence: { state: 'offline', reason: 'reconnecting' } },
  { name: 'a reconnecting Host beats working and online', facts: { activity: 'running', host: 'reconnecting', residency: RESIDENT }, presence: { state: 'offline', reason: 'reconnecting' } },
  { name: 'a Host back from its grace is online again', facts: { activity: 'idle', host: 'online', residency: RESIDENT }, presence: { state: 'online' } },
  { name: 'an uninstalled Host is offline with its own reason, beating reconnecting', facts: { activity: 'offline', host: 'uninstalled' }, presence: { state: 'offline', reason: 'host_uninstalled' } },
  { name: 'a provider the Host does not offer is offline with that reason', facts: { activity: 'idle', host: 'online', providerAvailable: false, residency: DORMANT }, presence: { state: 'offline', reason: 'provider_unavailable' } },
  { name: 'a missing provider beats working', facts: { activity: 'running', host: 'online', providerAvailable: false }, presence: { state: 'offline', reason: 'provider_unavailable' } },
  { name: 'the provider found again leaves the bot dormant: the reason clears with its cause', facts: { activity: 'idle', host: 'online', providerAvailable: true, residency: DORMANT }, presence: { state: 'dormant' } },
  { name: 'a session that cannot be opened is offline with the failure code', facts: { activity: 'idle', host: 'online', residency: { resident: false, openFailure: 'native_unresponsive' } }, presence: { state: 'offline', reason: 'open_failed', failure: 'native_unresponsive' } },
  { name: 'an open that worked clears the failure: the bot is online', facts: { activity: 'idle', host: 'online', residency: RESIDENT }, presence: { state: 'online' } },
  { name: 'a resident runtime is never offline for an old failure', facts: { activity: 'idle', host: 'online', residency: { resident: true, openFailure: 'native_exited' } }, presence: { state: 'online' } },
  { name: 'an online bot whose sub-sessions work carries their count', facts: { activity: 'idle', host: 'online', residency: RESIDENT, delegated: { subSessions: 2, subagents: 0 } }, presence: { state: 'online', delegated: { subSessions: 2, subagents: 0 } } },
  { name: 'an online bot whose native subagents run carries their count', facts: { activity: 'idle', host: 'online', residency: RESIDENT, delegated: { subSessions: 0, subagents: 1 } }, presence: { state: 'online', delegated: { subSessions: 0, subagents: 1 } } },
  { name: 'nothing working for an online bot is plain online', facts: { activity: 'idle', host: 'online', residency: RESIDENT, delegated: { subSessions: 0, subagents: 0 } }, presence: { state: 'online' } },
  { name: "the bot's own turn beats delegated work: it is working", facts: { activity: 'running', host: 'online', residency: RESIDENT, delegated: { subSessions: 1, subagents: 2 } }, presence: { state: 'working' } },
  { name: 'a hand raised beats delegated work', facts: { activity: 'waiting', host: 'online', residency: RESIDENT, delegated: { subSessions: 1, subagents: 0 } }, presence: { state: 'needs_you' } },
  { name: 'a dormant bot whose sub-session works is online with that work', facts: { activity: 'idle', host: 'online', residency: DORMANT, delegated: { subSessions: 3, subagents: 0 } }, presence: { state: 'online', delegated: { subSessions: 3, subagents: 0 } } },
  { name: 'a bot whose Host is offline is online while its sub-session works on another Host', facts: { activity: 'offline', host: 'offline', residency: RESIDENT, delegated: { subSessions: 1, subagents: 0 } }, presence: { state: 'online', delegated: { subSessions: 1, subagents: 0 } } },
  { name: 'a bot that cannot be opened is online while its sub-session works', facts: { activity: 'idle', host: 'online', residency: { resident: false, openFailure: 'native_exited' }, delegated: { subSessions: 1, subagents: 0 } }, presence: { state: 'online', delegated: { subSessions: 1, subagents: 0 } } },
  { name: 'a bot whose residency is not reported yet is online while its sub-session works', facts: { activity: 'idle', host: 'online', delegated: { subSessions: 1, subagents: 0 } }, presence: { state: 'online', delegated: { subSessions: 1, subagents: 0 } } },
  { name: 'a dormant bot is dormant again once nothing works for it', facts: { activity: 'idle', host: 'online', residency: DORMANT, delegated: { subSessions: 0, subagents: 0 } }, presence: { state: 'dormant' } },
  { name: 'P21: a bot whose turn ended while its background work runs is online and says so', facts: { activity: 'background', host: 'online', residency: RESIDENT }, presence: { state: 'online', background: true } },
  { name: 'P21: its background work keeps it online before its Controller reports residency', facts: { activity: 'background', host: 'online' }, presence: { state: 'online', background: true } },
  { name: 'P21: its background work and its working sub-sessions are said together', facts: { activity: 'background', host: 'online', residency: RESIDENT, delegated: { subSessions: 1, subagents: 0 } }, presence: { state: 'online', delegated: { subSessions: 1, subagents: 0 }, background: true } },
  { name: 'P21: an offline Host beats its background work', facts: { activity: 'background', host: 'offline', residency: RESIDENT }, presence: { state: 'offline', reason: 'host_offline' } },
  { name: 'P21: a hand raised beats its background work', facts: { activity: 'background', host: 'online', residency: RESIDENT, needsYou: true }, presence: { state: 'needs_you' } },
  { name: 'a Host problem beats a failed open', facts: { activity: 'idle', host: 'offline', residency: { resident: false, openFailure: 'native_exited' } }, presence: { state: 'offline', reason: 'host_offline' } },
];
