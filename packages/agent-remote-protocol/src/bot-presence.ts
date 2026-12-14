import { Type, type Static } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';
import { BotMove, BOT_MOVES_KEPT } from './bot-migration.js';
import { FirstReplySummary } from './first-reply.js';

/**
 * Bot presence: the one state a bot shows like a contact in a chat list, and the record the Relay keeps of how it changed.
 *
 * - P1 `derivePresence` is the only rule for the state. The Relay (to record transitions) and the page (to draw dots and words) both call it with facts
 *   they read from their own sources, so they agree by construction; `testing` carries the vector table both sides' tests read.
 * - P2 Priority, first match wins: needs you; offline for a reason that is not the session's (uninstalled, reconnecting, Host offline, provider missing);
 *   working; offline because the session cannot be opened; online (the runtime is resident, or the reader's own open wakes it); dormant (it is not). Residency not
 *   yet reported is no presence (`undefined`).
 * - P3 Offline is not dormant: a dormant bot can be woken (opening takes a few seconds of preparing), an offline one cannot be now. `reconnecting` is offline with its own
 *   words while the Host's grace lasts. The Resting mark and a pause are not presence: they sit beside it.
 * - P4 A transition records from, to, the reason code and its words, the Host and provider, the time and how long the bot stayed in the previous state. An abnormal one
 *   (`PRESENCE_ABNORMAL`) also names its cause and the incident it opened; nothing in a record is conversation content. History keeps the last
 *   `PRESENCE_HISTORY_LIMIT` transitions of a bot and nothing older than `PRESENCE_HISTORY_MS`.
 * - P20 An open is a wake, not dormancy: a page that shows a dormant bot's session has the Controller open its runtime (residency R1), so to that page the bot
 *   is online from the moment it shows it until the Host reports the runtime resident (online stays) or failing (offline). A page that already saw it resident
 *   while showing it (the owner let it sleep there) does not count: that bot is dormant again.
 * - P5 Delegated work: a bot whose own turn is not running but whose sub-sessions or native subagents work is online and carries their counts (`delegated`), whatever
 *   its own runtime or Host is doing (dormant, offline, not reported yet), so a bot never looks asleep or gone while work runs for it. Needs you and working (its own
 *   turn) beat it.
 * - P21 Its own background work: a bot whose turn ended while work its CLI started beside the turn still runs (session state `background`, conversation-column V28) is
 *   online and says so (`background`), whatever else works for it; needs you, an offline Host and its own working turn beat it.
 *
 * Routes (owner only, `team-routes.ts`): `GET /v1/remote/bots/<botId>/presence` answers a `PresenceRecord`; `POST /v1/remote/bots/<botId>/presence/actions` takes a
 * `PresenceActionRequest` and answers the record after it.
 */
export const PRESENCE_STATES = ['needs_you', 'working', 'online', 'dormant', 'offline'] as const;
export type PresenceState = typeof PRESENCE_STATES[number];
/** Why a bot is offline; `reconnecting` is the Host's grace, which ends by itself within seconds. */
export const OFFLINE_REASONS = ['host_uninstalled', 'reconnecting', 'host_offline', 'provider_unavailable', 'open_failed'] as const;
export type OfflineReason = typeof OFFLINE_REASONS[number];
/** What makes a presence abnormal, so it is recorded with its cause and opens an incident: any offline other than the Host's grace, working with no progress for long, a request for the person that no longer exists. */
export const PRESENCE_ABNORMAL = ['offline', 'stuck_working', 'stale_needs_you'] as const;
export type PresenceAbnormal = typeof PRESENCE_ABNORMAL[number];
export const PRESENCE_HISTORY_LIMIT = 50;
export const PRESENCE_HISTORY_MS = 7 * 24 * 60 * 60_000;
/** A turn running this long with no native update is working with no progress. */
export const PRESENCE_STUCK_WORKING_MS = 30 * 60_000;
/** A request for the person that is no longer pending at the CLI, still shown this long, is a stale card. */
export const PRESENCE_STALE_WAITING_MS = 2 * 60_000;

export type PresenceHost = 'online' | 'reconnecting' | 'offline' | 'uninstalled';
export interface PresenceFacts {
  /** The bot's main session's activity: a running or starting turn, a pending request (`waiting`), or quiet. */
  readonly activity: 'running' | 'starting' | 'waiting' | 'idle' | 'failed' | 'closed' | 'background' | 'unknown' | 'offline';
  /** The bot's Host as the reader last knew it; absent when it knows nothing of it. */
  readonly host?: PresenceHost;
  /** Whether the Host offers the bot's provider (found and switched on); absent when unknown. */
  readonly providerAvailable?: boolean;
  /**
   * What the Host's Controller reports of the session's runtime; absent until it reports. `waking`: the reader itself opens the runtime by showing
   * the session (P20), which only a page says of its own open; the Relay never does.
   */
  readonly residency?: { readonly resident: boolean; readonly openFailure?: string; readonly waking?: boolean };
  /** The bot needs the person for a reason beyond its own turn: a bot it leads, a side task or a chain waits on them. */
  readonly needsYou?: boolean;
  /** The bot's sub-sessions working now and its native subagents running now, when the reader knows them. */
  readonly delegated?: DelegatedWork;
}
/** Work going on for a bot outside its own turn: sub-sessions it started that are working, and native subagents of its session that are running. */
export interface DelegatedWork { readonly subSessions: number; readonly subagents: number }
export interface DerivedPresence {
  readonly state: PresenceState; readonly reason?: OfflineReason; /** The code of the failure behind `open_failed`. */ readonly failure?: string;
  /** Only on `online`, and only when something works for the bot (P5). */
  readonly delegated?: DelegatedWork;
  /** Only on `online`: its own turn ended while its background work still runs (P21). */
  readonly background?: true;
}
const delegatedOf = (work: DelegatedWork | undefined): { delegated: DelegatedWork } | Record<string, never> => {
  const subSessions = Math.max(0, Math.floor(work?.subSessions ?? 0)), subagents = Math.max(0, Math.floor(work?.subagents ?? 0));
  return subSessions + subagents > 0 ? { delegated: { subSessions, subagents } } : {};
};

export function derivePresence(facts: PresenceFacts): DerivedPresence | undefined {
  const own = ownPresence(facts), work = delegatedOf(facts.delegated);
  if (!('delegated' in work) || own?.state === 'needs_you' || own?.state === 'working') return own;
  return { state: 'online', ...work, ...(own?.background ? { background: true as const } : {}) };
}

/** The presence of the bot's own session, before work going on for it is read. */
function ownPresence(facts: PresenceFacts): DerivedPresence | undefined {
  const { activity, host, providerAvailable, residency } = facts;
  if (activity === 'waiting' || facts.needsYou) return { state: 'needs_you' };
  if (host === 'uninstalled') return { state: 'offline', reason: 'host_uninstalled' };
  if (host === 'reconnecting') return { state: 'offline', reason: 'reconnecting' };
  if (host === 'offline' || activity === 'offline') return { state: 'offline', reason: 'host_offline' };
  if (providerAvailable === false) return { state: 'offline', reason: 'provider_unavailable' };
  if (activity === 'running' || activity === 'starting') return { state: 'working' };
  // A session whose background work runs is open by definition: its runtime holds that work.
  if (activity === 'background') return { state: 'online', background: true };
  if (residency?.openFailure && !residency.resident) return { state: 'offline', reason: 'open_failed', failure: residency.openFailure };
  if (!residency) return undefined;
  return residency.resident || residency.waking ? { state: 'online' } : { state: 'dormant' };
}

const object = { additionalProperties: false } as const;
const code = Type.String({ minLength: 1, maxLength: 64 });
const ms = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const words = Type.String({ minLength: 1, maxLength: 300 });
const state = Type.Union(PRESENCE_STATES.map(value => Type.Literal(value)));
const reason = Type.Union(OFFLINE_REASONS.map(value => Type.Literal(value)));
const abnormal = Type.Union(PRESENCE_ABNORMAL.map(value => Type.Literal(value)));

/** One change of a bot's presence. `reasonWords` is the Relay's English; a page words the codes itself and shows these only for a code it does not know. */
export const PresenceTransition = Type.Object({
  at: ms, from: Type.Optional(state), to: state,
  reason: Type.Optional(reason), failure: Type.Optional(code), reasonWords: Type.Optional(words),
  hostId: Type.Optional(code), providerId: Type.Optional(code),
  /** How long the bot stayed in the state it left. */
  previousMs: Type.Optional(ms),
  abnormal: Type.Optional(abnormal), incidentId: Type.Optional(Type.String({ minLength: 1, maxLength: 80 })),
  /** How many times this abnormal cause entered while its incident was open, the first included. */
  repeats: Type.Optional(Type.Integer({ minimum: 1, maximum: 1_000_000 })),
}, object);
export type PresenceTransition = Static<typeof PresenceTransition>;

export const PRESENCE_ACTIONS = ['prepare', 'retry', 'release'] as const;
export type PresenceAction = typeof PRESENCE_ACTIONS[number];
export const PresenceActionRequest = Type.Object({ action: Type.Union(PRESENCE_ACTIONS.map(value => Type.Literal(value))) }, object);
export type PresenceActionRequest = Static<typeof PresenceActionRequest>;
export const isPresenceActionRequest = (value: unknown): value is PresenceActionRequest => Value.Check(PresenceActionRequest, value);

/** The bot's current presence with its cause and what the owner may do about it now, then its history, newest first. */
export const PresenceRecord = Type.Object({
  botId: Type.String({ minLength: 1, maxLength: 80 }),
  /** Absent while the Relay does not know yet (no state reported). */
  current: Type.Optional(Type.Object({
    state, since: ms, reason: Type.Optional(reason), failure: Type.Optional(code), reasonWords: Type.Optional(words), hostId: Type.Optional(code), providerId: Type.Optional(code),
    abnormal: Type.Optional(abnormal), incidentId: Type.Optional(Type.String({ minLength: 1, maxLength: 80 })),
  }, object)),
  /** `prepare` for a dormant bot, `retry` for an offline one whose open failed, `release` for an online one. */
  actions: Type.Array(Type.Union(PRESENCE_ACTIONS.map(value => Type.Literal(value))), { maxItems: 3 }),
  history: Type.Array(PresenceTransition, { maxItems: PRESENCE_HISTORY_LIMIT }),
  /** The bot's moves between Hosts, newest first (`bot-migration.md`): kept with its board, so they outlive a Relay restart. */
  moves: Type.Optional(Type.Array(BotMove, { maxItems: BOT_MOVES_KEPT })),
  /** How long the person waits for the bot's first word, over the latest turns they started (`first-reply.ts`); absent before the first. */
  firstReply: Type.Optional(FirstReplySummary),
}, object);
export type PresenceRecord = Static<typeof PresenceRecord>;
