import { Type, type Static } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';

/**
 * Session incidents: what a Controller records when an open or a send fails or hangs, the one line it keeps of every open or send, the numbers
 * computed from those lines, and the Relay's own leg of a request. Everything here is metadata: no conversation content, prompt, tool input or
 * output, credential or environment value (O15). Unknown fields are refused, so a reader never meets a field it was not written for.
 */
const object = { additionalProperties: false } as const;
const short = Type.String({ minLength: 1, maxLength: 200 });
const ms = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const label = Type.String({ minLength: 1, maxLength: 64, pattern: '^[a-z][a-z0-9_]*$' });
const digest = Type.String({ minLength: 1, maxLength: 64, pattern: '^[a-f0-9]+$' });

/** One request id: the same characters the Controller has always accepted. */
export const SESSION_REQUEST_ID_PATTERN = '^[a-zA-Z0-9-]{1,80}$';
export const SessionRequestId = Type.String({ pattern: SESSION_REQUEST_ID_PATTERN });
export function isSessionRequestId(value: unknown): value is string { return typeof value === 'string' && new RegExp(SESSION_REQUEST_ID_PATTERN).test(value); }
/** The header a page sends with a request that opens, creates or takes over a session; a send carries its id in the message. */
export const SESSION_REQUEST_ID_HEADER = 'x-arc-request-id';

export const SESSION_OPEN_STAGES = ['release_wait', 'close', 'owner', 'start', 'register', 'ready'] as const;
export const SESSION_REQUEST_KINDS = ['session_attach', 'session_create', 'send', 'takeover'] as const;
export const SESSION_INCIDENT_TRIGGERS = ['open_failed', 'send_failed', 'hang', 'native_exit', 'manual', 'stale_interaction', 'approval_refused', 'dispose_forced', 'host_flapping', 'warm_failed', 'sync_slow', 'presence_abnormal'] as const;
/**
 * What a page waited on while its conversation was behind the Relay: the first journal page, the Controller's attach, the connection itself, or its
 * Host, which was offline.
 */
export const SYNC_SLOW_STAGES = ['first_page', 'attach', 'connection', 'host'] as const;
/** A page whose "Syncing…" lasted longer than this reports it when it ends (`sync_slow`). */
export const SYNC_SLOW_MS = 3_000;
/** A page still on "Syncing…" after this long reports it at once, marked `open`, and not again when it ends. */
export const SYNC_OPEN_REPORT_MS = 15_000;

export const SessionStageRecord = Type.Object({
  name: label, startedAtMs: ms, durationMs: ms, outcome: Type.Union([Type.Literal('ok'), Type.Literal('failed'), Type.Literal('timeout'), Type.Literal('pending')]),
}, object);
export type SessionStageRecord = Static<typeof SessionStageRecord>;

export const PendingWaitRecord = Type.Object({ label, sessionRef: Type.Optional(digest), startedAtMs: ms, ageMs: ms, deadlineMs: Type.Optional(ms), overdue: Type.Optional(Type.Literal(true)) }, object);
export type PendingWaitRecord = Static<typeof PendingWaitRecord>;

/** The line the Controller keeps of every finished open or send, and the event it logs (`session_open_completed`). */
export const SessionRequestSummary = Type.Object({
  event: Type.Union([Type.Literal('session_open_completed'), Type.Literal('session_send_completed')]),
  requestId: SessionRequestId, operation: Type.Union(SESSION_REQUEST_KINDS.map(kind => Type.Literal(kind))),
  outcome: Type.Union([Type.Literal('ok'), Type.Literal('failed')]), code: Type.Optional(label), totalMs: ms,
  stages: Type.Array(SessionStageRecord, { maxItems: 24 }), sessionRef: Type.Optional(digest), providerId: Type.Optional(short), hang: Type.Optional(Type.Literal(true)),
  at: ms,
}, object);
export type SessionRequestSummary = Static<typeof SessionRequestSummary>;

/**
 * An answer to a request that waits for the person, refused as stale: who refused it, and which request ids the page still held when it did. The ids are the
 * provider's own request ids, never their content.
 */
export const StaleInteraction = Type.Object({
  interactionId: short, refusedBy: Type.Union([Type.Literal('page'), Type.Literal('controller')]),
  /** The requests the page's replica held as pending, and whether the card that was clicked was still shown from them. */
  pageHeld: Type.Array(short, { maxItems: 20 }), shown: Type.Boolean(),
}, object);
export type StaleInteraction = Static<typeof StaleInteraction>;

/** The person's choice for a chain that was refused: what started the turn, and whether the Relay found its chain. Never the request, its command or its folder. */
export const ApprovalRefusal = Type.Object({ cause: Type.Union([Type.Literal('person'), Type.Literal('framed'), Type.Literal('none')]), chainFound: Type.Boolean() }, object);
export type ApprovalRefusal = Static<typeof ApprovalRefusal>;

/**
 * The uplink dropped again and again: how many times in the window, by reason, and how the machine was doing at the last drop.
 * Event-loop lag is the longest stall of the Controller's own process since the previous drop.
 */
export const HostFlapping = Type.Object({
  windowMs: ms, drops: ms, byReason: Type.Array(Type.Object({ reason: short, count: ms }, object), { maxItems: 20 }),
  eventLoopLagMs: Type.Optional(ms), previousConnectionMs: Type.Optional(ms),
}, object);
export type HostFlapping = Static<typeof HostFlapping>;

/**
 * How long a page's "Syncing…" lasted, the stage it waited on longest, and the time it spent in each stage (`spent`); `open` when it was still syncing
 * as it reported. Durations and stage names, never content.
 */
export const SyncSlow = Type.Object({ ms, stage: Type.Union(SYNC_SLOW_STAGES.map(stage => Type.Literal(stage))),
  spent: Type.Optional(Type.Object({ first_page: Type.Optional(ms), attach: Type.Optional(ms), connection: Type.Optional(ms), host: Type.Optional(ms) }, object)),
  open: Type.Optional(Type.Literal(true)) }, object);
export type SyncSlow = Static<typeof SyncSlow>;

/**
 * A bot's presence that stayed abnormal, as the Relay saw it: the cause, the reason code and failure code behind it, and how long it lasted when the Relay learned of it
 * (an offline Host can only be reported when it is back). Codes and durations only, never content.
 */
export const PresenceAbnormalReport = Type.Object({
  cause: Type.Union([Type.Literal('offline'), Type.Literal('stuck_working'), Type.Literal('stale_needs_you')]),
  reason: Type.Optional(label), failure: Type.Optional(label), providerId: Type.Optional(short), durationMs: Type.Optional(ms),
}, object);
export type PresenceAbnormalReport = Static<typeof PresenceAbnormalReport>;

export const SessionIncident = Type.Object({
  version: Type.Literal(1), id: Type.String({ pattern: '^inc-[a-z0-9-]{8,60}$' }),
  trigger: Type.Union(SESSION_INCIDENT_TRIGGERS.map(trigger => Type.Literal(trigger))),
  capturedAt: ms, requestId: Type.Optional(SessionRequestId), operation: Type.Optional(Type.Union(SESSION_REQUEST_KINDS.map(kind => Type.Literal(kind)))),
  code: label, sessionRef: Type.Optional(digest), providerId: Type.Optional(short), repeats: ms, lastRepeatAt: Type.Optional(ms),
  /** The stage that was running or failed: where the request stopped. */
  stoppedAt: Type.Optional(label), totalMs: Type.Optional(ms),
  stages: Type.Array(SessionStageRecord, { maxItems: 24 }),
  timeline: Type.Array(Type.Object({ atMs: ms, event: short }, object), { maxItems: 40 }),
  pendingWaits: Type.Array(PendingWaitRecord, { maxItems: 20 }),
  session: Type.Optional(Type.Object({
    ownership: Type.Optional(Type.Object({ kind: Type.Union([Type.Literal('controller'), Type.Literal('native_cli')]), generation: digest }, object)),
    handoff: Type.Optional(label), releasing: Type.Optional(Type.Boolean()), startBackoff: Type.Optional(Type.Boolean()), uncertain: Type.Optional(Type.Boolean()),
    pendingInteractionIds: Type.Array(short, { maxItems: 20 }),
    /** The requests the session already took an answer for and has not seen resolved: a further answer to one of them is refused. */
    claimedInteractionIds: Type.Optional(Type.Array(short, { maxItems: 20 })),
  }, object)),
  interaction: Type.Optional(StaleInteraction),
  approval: Type.Optional(ApprovalRefusal),
  flapping: Type.Optional(HostFlapping),
  syncSlow: Type.Optional(SyncSlow),
  presence: Type.Optional(PresenceAbnormalReport),
  nativeProcess: Type.Optional(Type.Object({
    alive: Type.Boolean(), pid: Type.Optional(Type.Integer({ minimum: 1 })), ageMs: Type.Optional(ms),
    exitCode: Type.Optional(Type.Integer()), signal: Type.Optional(short),
    children: Type.Array(Type.Object({ pid: Type.Integer({ minimum: 1 }), command: short }, object), { maxItems: 20 }),
  }, object)),
  otherWriters: Type.Optional(Type.Array(Type.Object({ pid: Type.Integer({ minimum: 1 }), ageMs: Type.Optional(ms), command: short }, object), { maxItems: 20 })),
  uplinkDisconnects: Type.Array(Type.Object({ at: ms, reason: short }, object), { maxItems: 20 }),
  extensions: Type.Optional(Type.Object({ added: Type.Array(short, { maxItems: 20 }), removed: Type.Array(short, { maxItems: 20 }), changed: Type.Array(short, { maxItems: 20 }) }, object)),
  controller: Type.Object({ version: short }, object),
  provider: Type.Optional(Type.Object({ path: Type.Optional(Type.String({ maxLength: 400 })), version: Type.Optional(short) }, object)),
  machine: Type.Object({ loadAverage: Type.Array(Type.Number({ minimum: 0 }), { maxItems: 3 }), freeMemoryRatio: Type.Number({ minimum: 0, maximum: 1 }), controllerRssBytes: ms }, object),
}, object);
export type SessionIncident = Static<typeof SessionIncident>;
export const SESSION_INCIDENT_MAX_BYTES = 32 * 1024;
export function isSessionIncident(value: unknown): value is SessionIncident { return Value.Check(SessionIncident, value); }
/** A copy of `value` holding only the fields of a record, however deep; it is not checked, see `isSessionIncident`. */
export function cleanSessionIncident(value: unknown): unknown { return Value.Clean(SessionIncident, structuredClone(value)); }

/** What the list shows of an incident: when, which session, the code, where it stopped. */
export const SessionIncidentSummary = Type.Object({
  id: SessionIncident.properties.id, trigger: SessionIncident.properties.trigger, capturedAt: ms, code: label, requestId: Type.Optional(SessionRequestId),
  sessionRef: Type.Optional(digest), providerId: Type.Optional(short), stoppedAt: Type.Optional(label), repeats: ms,
}, object);
export type SessionIncidentSummary = Static<typeof SessionIncidentSummary>;
export function isSessionIncidentSummary(value: unknown): value is SessionIncidentSummary { return Value.Check(SessionIncidentSummary, value); }
export const SessionIncidentList = Type.Object({ incidents: Type.Array(SessionIncidentSummary, { maxItems: 50 }) }, object);
export type SessionIncidentList = Static<typeof SessionIncidentList>;
export function isSessionIncidentList(value: unknown): value is SessionIncidentList { return Value.Check(SessionIncidentList, value); }
export function summarizeIncident(incident: SessionIncident): SessionIncidentSummary {
  return { id: incident.id, trigger: incident.trigger, capturedAt: incident.capturedAt, code: incident.code, ...(incident.requestId ? { requestId: incident.requestId } : {}),
    ...(incident.sessionRef ? { sessionRef: incident.sessionRef } : {}), ...(incident.providerId ? { providerId: incident.providerId } : {}),
    ...(incident.stoppedAt ? { stoppedAt: incident.stoppedAt } : {}), repeats: incident.repeats };
}

/**
 * The manual report a page sends: the request id it was shown, and nothing typed by the person. A refused answer to a request that waits for the person adds
 * the session's stream id and what the page held (`interaction`), so the Controller can set it beside what the session holds.
 */
export const SessionIncidentReport = Type.Object({ requestId: SessionRequestId, sessionRef: Type.Optional(digest), agentId: Type.Optional(short), interaction: Type.Optional(StaleInteraction), syncSlow: Type.Optional(SyncSlow), presence: Type.Optional(PresenceAbnormalReport) }, object);
export type SessionIncidentReport = Static<typeof SessionIncidentReport>;
export function isSessionIncidentReport(value: unknown): value is SessionIncidentReport { return Value.Check(SessionIncidentReport, value); }

/** The numbers of the last window of real use. `successRate` and `p95Ms` are absent when nothing was recorded. */
export const SessionIncidentStats = Type.Object({
  windowMs: ms, opens: ms, succeeded: ms, successRate: Type.Optional(Type.Number({ minimum: 0, maximum: 1 })), p95Ms: Type.Optional(ms), hangs: ms,
  /** Opens that found the session's runtime already resident, and their share of all opens: the keep-warm goal is that after a release an active session opens warm. */
  warmHits: Type.Optional(ms), warmHitRate: Type.Optional(Type.Number({ minimum: 0, maximum: 1 })),
  topCodes: Type.Array(Type.Object({ code: label, count: ms }, object), { maxItems: 5 }),
}, object);
export type SessionIncidentStats = Static<typeof SessionIncidentStats>;
export function isSessionIncidentStats(value: unknown): value is SessionIncidentStats { return Value.Check(SessionIncidentStats, value); }

/** The Relay's leg of one request: what it forwarded to the Host and how that ended. */
export const RelayRequestLeg = Type.Object({
  requestId: SessionRequestId, hostId: short, kind: label, startedAt: ms,
  outcome: Type.Union([Type.Literal('pending'), Type.Literal('answered'), Type.Literal('timeout'), Type.Literal('failed'), Type.Literal('host_disconnected')]),
  events: Type.Array(Type.Object({ atMs: ms, event: label, status: Type.Optional(Type.Integer({ minimum: 100, maximum: 599 })), code: Type.Optional(label) }, object), { maxItems: 16 }),
}, object);
export type RelayRequestLeg = Static<typeof RelayRequestLeg>;
export function isRelayRequestLeg(value: unknown): value is RelayRequestLeg { return Value.Check(RelayRequestLeg, value); }
