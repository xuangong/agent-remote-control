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
