import { Type } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';

/**
 * Readers frozen as released pages read the Relay, for contract tests that a Relay change never breaks a page still open on an older
 * build. Each is a copy of the schema that build checked a frame with, never imported from the current one, so it does not move with it.
 */

/** A `session_reads` frame as a page built at Controller 0.3.56 decodes it: closed objects, positions without marks. */
const closed = { additionalProperties: false } as const;
const position = Type.Object({ hostId: Type.String({ minLength: 1, maxLength: 512 }), providerId: Type.String({ minLength: 1, maxLength: 512 }),
  nativeSessionId: Type.String({ minLength: 1, maxLength: 4096 }), readAt: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }) }, closed);
const sessionReadsFrame0356 = Type.Object({ protocolVersion: Type.Literal('1.8.0'), type: Type.Literal('session_reads'), snapshot: Type.Optional(Type.Literal(true)),
  since: Type.Optional(Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })), reads: Type.Optional(Type.Array(position, { maxItems: 1024 })) }, closed);

/** Whether a page built at 0.3.56 accepts this `session_reads` frame; one it rejects fails its whole session channel. */
export const readsFrameAcceptedAt0356 = (frame: unknown): boolean => Value.Check(sessionReadsFrame0356, frame);

/**
 * A `session_states` frame as a page built at Controller 0.3.58 decodes it: it reads past fields it does not name (item 98), but its states are a closed
 * set of four, so a state it does not know fails its whole session channel, and the page opens it again (item 110).
 */
const id = Type.String({ minLength: 1, maxLength: 512 }), native = Type.String({ minLength: 1, maxLength: 4096 }), ms = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const state0358 = Type.Union([Type.Literal('running'), Type.Literal('waiting'), Type.Literal('idle'), Type.Literal('failed')]);
const sessionStatesFrame0358 = Type.Object({ protocolVersion: Type.Literal('1.8.0'), type: Type.Literal('session_states'), snapshot: Type.Optional(Type.Literal(true)),
  states: Type.Optional(Type.Array(Type.Object({ hostId: id, providerId: id, nativeSessionId: native, state: state0358, ageMs: ms }), { maxItems: 65536 })) });
/** Whether a page built at 0.3.58 accepts this `session_states` frame. */
export const statesFrameAcceptedAt0358 = (frame: unknown): boolean => Value.Check(sessionStatesFrame0358, frame);

/** An `agent_activity` message as a page built at 0.3.56 decodes it inside its channel frame: a closed payload. */
const activity0356 = Type.Object({ protocolVersion: Type.Literal('1.8.0'), type: Type.Literal('agent_activity'), payload: Type.Object({ agentId: Type.String({ minLength: 1 }),
  status: Type.Union(['starting', 'idle', 'running', 'waiting', 'failed', 'closed'].map(value => Type.Literal(value))),
  cursor: Type.Optional(Type.Object({ epoch: Type.String({ minLength: 1 }), seq: Type.Integer({ minimum: 0 }) }, closed)),
  background: Type.Optional(Type.Object({ id: Type.String(), kind: Type.String(), status: Type.String() }, closed)) }, closed) }, closed);
/** Whether a page built at 0.3.56 accepts this `agent_activity` message. */
export const activityAcceptedAt0356 = (message: unknown): boolean => Value.Check(activity0356, message);
