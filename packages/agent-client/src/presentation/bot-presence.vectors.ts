import type { BotPresence, BotPresenceFacts } from './bot-presence.js';

/**
 * The precedence of a bot's presence as named rows: facts in, presence out. Read by `bot-presence.test.ts`. Every pair of neighbouring states
 * and every offline cause has a row, so a reorder or a lost cause fails by name.
 */
export interface BotPresenceVector { readonly name: string; readonly facts: Partial<BotPresenceFacts>; readonly presence: Partial<BotPresence> | undefined }

const HOST = { online: true, name: 'Mac mini' } as const;
const RESIDENT = { resident: true } as const, DORMANT = { resident: false } as const;
const CLAUDE_MISSING = { name: 'Claude', available: false } as const;

export const BOT_PRESENCE_VECTORS: readonly BotPresenceVector[] = [
  { name: 'a pending approval raises a hand, above everything', facts: { activity: 'waiting', host: HOST, residency: RESIDENT }, presence: { state: 'needs_you' } },
  { name: 'a hand raised beats an offline Host, a missing provider and a failed open', facts: { activity: 'waiting', host: { online: false }, provider: CLAUDE_MISSING, residency: { resident: false, openFailure: 'native_exited' } }, presence: { state: 'needs_you' } },
  { name: 'a row that needs the person for a bot it leads raises a hand too', facts: { activity: 'idle', host: HOST, residency: DORMANT, needsYou: true }, presence: { state: 'needs_you' } },
  { name: 'a running turn is working', facts: { activity: 'running', host: HOST, residency: RESIDENT }, presence: { state: 'working' } },
  { name: 'a starting turn is working', facts: { activity: 'starting', host: HOST, residency: RESIDENT }, presence: { state: 'working' } },
  { name: 'working beats a dormant reading', facts: { activity: 'running', host: HOST, residency: DORMANT }, presence: { state: 'working' } },
  { name: 'an idle bot with its runtime resident is online', facts: { activity: 'idle', host: HOST, residency: RESIDENT }, presence: { state: 'online' } },
  { name: 'a failed turn does not change presence: the resident bot is online', facts: { activity: 'failed', host: HOST, residency: RESIDENT }, presence: { state: 'online' } },
  { name: 'an idle bot whose runtime is not resident is dormant', facts: { activity: 'idle', host: HOST, residency: DORMANT }, presence: { state: 'dormant' } },
  { name: 'a closed session is dormant', facts: { activity: 'closed', host: HOST, residency: DORMANT }, presence: { state: 'dormant' } },
  { name: 'a bot whose Controller has not said whether it is resident has no presence yet', facts: { activity: 'idle', host: HOST }, presence: undefined },
  { name: 'an unknown activity with residency known is read by residency', facts: { activity: 'unknown', host: HOST, residency: RESIDENT }, presence: { state: 'online' } },
  { name: 'an offline Host is offline, with the Host as the reason', facts: { activity: 'offline', host: { online: false, name: 'Mac mini' }, residency: RESIDENT }, presence: { state: 'offline', reason: 'host_offline' } },
  { name: 'an offline activity alone is an offline Host', facts: { activity: 'offline' }, presence: { state: 'offline', reason: 'host_offline' } },
  { name: 'a Host that lost its connection a moment ago is reconnecting: offline, with the grace as the reason', facts: { activity: 'offline', host: { online: false, reconnecting: true } }, presence: { state: 'offline', reason: 'reconnecting' } },
  { name: 'a reconnecting Host beats working and online', facts: { activity: 'running', host: { online: false, reconnecting: true }, residency: RESIDENT }, presence: { state: 'offline', reason: 'reconnecting' } },
  { name: 'a Host back from its grace is online again', facts: { activity: 'idle', host: { online: true, reconnecting: true }, residency: RESIDENT }, presence: { state: 'online' } },
  { name: 'an uninstalled Host is offline with its own reason, beating reconnecting', facts: { activity: 'offline', host: { online: false, reconnecting: true, uninstalled: true } }, presence: { state: 'offline', reason: 'host_uninstalled' } },
  { name: 'a provider the Host does not offer is offline with that reason', facts: { activity: 'idle', host: HOST, provider: CLAUDE_MISSING, residency: DORMANT }, presence: { state: 'offline', reason: 'provider_unavailable' } },
  { name: 'a missing provider beats working', facts: { activity: 'running', host: HOST, provider: CLAUDE_MISSING }, presence: { state: 'offline', reason: 'provider_unavailable' } },
  { name: 'the provider found again leaves the bot dormant: the reason clears with its cause', facts: { activity: 'idle', host: HOST, provider: { name: 'Claude', available: true }, residency: DORMANT }, presence: { state: 'dormant' } },
  { name: 'a session that cannot be opened is offline with the failure code', facts: { activity: 'idle', host: HOST, residency: { resident: false, openFailure: 'native_unresponsive' } }, presence: { state: 'offline', reason: 'open_failed', failure: 'native_unresponsive' } },
  { name: 'an open that worked clears the failure: the bot is online', facts: { activity: 'idle', host: HOST, residency: RESIDENT }, presence: { state: 'online' } },
  { name: 'a resident runtime is never offline for an old failure', facts: { activity: 'idle', host: HOST, residency: { resident: true, openFailure: 'native_exited' } }, presence: { state: 'online' } },
  { name: 'a Host problem beats a failed open', facts: { activity: 'idle', host: { online: false }, residency: { resident: false, openFailure: 'native_exited' } }, presence: { state: 'offline', reason: 'host_offline' } },
  { name: 'a resting bot keeps its presence and the mark beside it: dormant and resting', facts: { activity: 'idle', host: HOST, residency: DORMANT, asleep: true }, presence: { state: 'dormant', asleep: true } },
  { name: 'a resting bot that is woken is online and still marked resting', facts: { activity: 'idle', host: HOST, residency: RESIDENT, asleep: true }, presence: { state: 'online', asleep: true } },
  { name: 'a resting bot that needs the person raises its hand', facts: { activity: 'waiting', host: HOST, asleep: true }, presence: { state: 'needs_you', asleep: true } },
  { name: 'a resting bot on an offline Host is offline', facts: { activity: 'offline', host: { online: false }, asleep: true }, presence: { state: 'offline', reason: 'host_offline', asleep: true } },
];
