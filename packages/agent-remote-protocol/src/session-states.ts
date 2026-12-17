import { Type, type Static } from '@sinclair/typebox';
import type { AgentBackgroundTask, AgentChildSession } from './snapshot.js';
import { withFallback } from './tolerant-read.js';

/**
 * Session states a Controller reports to its Relay, which shares them with every page of the account without
 * opening session streams. Identities, the state and the native update time travel, and, between parties that
 * agreed to them, two facts about the session's latest reply; no titles and no other content.
 * A session without a reported state is unknown.
 */
/**
 * `background`: the session's turn ended while work its CLI started beside the turn still runs (`runtimeInfo.backgroundTasks`, conversation-column V22);
 * it is not done until the last of that work ends, and then it reads `idle` (conversation-column V28).
 */
export const SessionActivityState = withFallback(Type.Union([Type.Literal('running'), Type.Literal('waiting'), Type.Literal('idle'), Type.Literal('failed'), Type.Literal('background')]), 'idle');
/**
 * What a reader that does not know a state shows in its place (protocol.md, "Enumerated values"): the state the value meant before it was added.
 * A page's channel that did not ask for `states=3` gets `background` as `idle`, as a Controller that did not hear `sessionStates: 3` reports it.
 */
export const SESSION_STATE_FALLBACK: Readonly<Record<'background', Exclude<SessionActivityState, 'background'>>> = { background: 'idle' };
/** A state as a reader that knows only the states before `background` reads it. */
export const stateWithoutBackground = (state: SessionActivityState): Exclude<SessionActivityState, 'background'> => state === 'background' ? SESSION_STATE_FALLBACK.background : state;
export type SessionActivityState = Static<typeof SessionActivityState>;
/**
 * The reminder a change of a session's state is worth, on every page and at the Relay: it starts waiting for its owner (`waiting`), or
 * it finishes working (`idle`, from `running`, or from `background` when its last background work ends; a turn that ends with background work
 * still running is not finished). Only a change between two known states counts: the first state seen is no news.
 */
export function sessionReminder(before: SessionActivityState | undefined, state: SessionActivityState | undefined): 'waiting' | 'idle' | undefined {
  if (!before || !state || before === state) return undefined;
  if (state === 'waiting') return 'waiting';
  return (before === 'running' || before === 'background') && state === 'idle' ? 'idle' : undefined;
}

/**
 * The state a session shows from its own state and its runtime's background tasks and live children: a session whose
 * turn ended while a background task still runs is `background`, never `idle` (conversation-column V28). Every other state stands as it is.
 */
export function sessionStateWithBackground<State extends string>(state: State, backgroundTasks: readonly Pick<AgentBackgroundTask, 'status'>[] | number | undefined, children?: readonly AgentChildSession[]): State | 'background' {
  return state === 'idle' && runningBackgroundTasks(backgroundTasks, children) > 0 ? 'background' : state;
}
/** How many of a runtime's background tasks run now; a count already taken (an activity frame's `backgroundTasks`) is read as it is. */
export function runningBackgroundTasks(backgroundTasks: readonly Pick<AgentBackgroundTask, 'status'>[] | number | undefined, children?: readonly AgentChildSession[]): number {
  const native = runningNativeChildren(children).length;
  return Math.min(1000, native + (typeof backgroundTasks === 'number' ? backgroundTasks : backgroundTasks?.filter(task => task.status === 'running').length ?? 0));
}

export function runningNativeChildren(children: readonly AgentChildSession[] | undefined) {
  return children?.filter(child => child.observation === 'live' && child.status === 'running') ?? [];
}

/** A Controller confirms every state it knows at least this often. */
export const SESSION_STATE_CONFIRMATION_MS = 60_000;
/** A state not confirmed for this long is no longer trusted and reads as unknown. */
export const SESSION_STATE_STALE_MS = 3 * SESSION_STATE_CONFIRMATION_MS;
/** The most states one Host reports. */
export const SESSION_STATE_LIMIT = 4096;
/** The length of the reply previews Controllers produce, and the most a preview may hold. */
export const SESSION_PREVIEW_LENGTH = 160;
export const SESSION_PREVIEW_MAX_LENGTH = 200;

const object = { additionalProperties: false } as const;
const identity = Type.String({ minLength: 1, maxLength: 512 });
const nativeId = Type.String({ minLength: 1, maxLength: 4096 });
const milliseconds = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });

/**
 * Reply facts are derived from the session and never authored: `replyAt` is when its latest reply was produced and
 * `preview` a short plain-text excerpt of that reply; `resident` and `openFailure` are presence facts of the same kind. A Controller sends them only after the Relay acknowledged
 * `sessionStates: 2`; a page receives them only on a channel opened with `states=2`.
 */
export const HostSessionState = Type.Object({ providerId: identity, nativeSessionId: nativeId, state: SessionActivityState, updatedAt: Type.Optional(milliseconds),
  replyAt: Type.Optional(milliseconds), preview: Type.Optional(Type.String({ minLength: 1, maxLength: SESSION_PREVIEW_MAX_LENGTH })),
  /** The Controller holds this session's native runtime open now (warm or in use). Derived, never authored; travels with the reply facts. */
  resident: Type.Optional(Type.Literal(true)),
  /** The code of the failure that stopped the session from opening and has not been followed by an open that worked (`sessionErrorWords` knows the codes); no text. Travels with the reply facts. */
  openFailure: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
  /** The session shows a request waiting for the person that no longer exists at the CLI (`waiting` with nothing pending). The Relay records it when it lasts. Travels with the reply facts; never sent to pages. */
  staleWaiting: Type.Optional(Type.Literal(true)) }, object);
export type HostSessionState = Static<typeof HostSessionState>;
export const HostSessionRef = Type.Object({ providerId: identity, nativeSessionId: nativeId }, object);
export type HostSessionRef = Static<typeof HostSessionRef>;

/** A complete report replaces the Host's states and confirms them; otherwise it changes and removes the listed ones. */
export const HostSessionStates = Type.Object({
  full: Type.Boolean(),
  states: Type.Array(HostSessionState, { maxItems: SESSION_STATE_LIMIT }),
  removed: Type.Optional(Type.Array(HostSessionRef, { maxItems: SESSION_STATE_LIMIT })),
}, object);
export type HostSessionStates = Static<typeof HostSessionStates>;

/** ageMs: how long before sending the Relay last had the state confirmed. */
export const SessionStateUpdate = Type.Object({ hostId: identity, ...HostSessionState.properties, ageMs: milliseconds }, object);
export type SessionStateUpdate = Static<typeof SessionStateUpdate>;
export const SessionStateRef = Type.Object({ hostId: identity, ...HostSessionRef.properties }, object);
export type SessionStateRef = Static<typeof SessionStateRef>;
/**
 * confirmedAgeMs: how long before sending the Host last confirmed all its states; absent until it reports any.
 * reconnectingMs: the Host lost its connection a moment ago and the Relay still expects it back for this long; absent otherwise.
 */
export const SessionStateHost = Type.Object({ hostId: identity, online: Type.Boolean(), confirmedAgeMs: Type.Optional(milliseconds), reconnectingMs: Type.Optional(milliseconds) }, object);
export type SessionStateHost = Static<typeof SessionStateHost>;
