import { type Static, Type } from '@sinclair/typebox';

import { SafeNonNegativeInteger, SafeTimelinePosition, TimelineHistoryCursor } from './cursor.js';
import { ProjectedTimelineEntry } from './timeline.js';
import { ProtocolVersionSchema } from './version.js';
import { withFallback } from './tolerant-read.js';

const NonEmptyString = Type.String({ minLength: 1 });
const Strict = <T extends Parameters<typeof Type.Object>[0]>(properties: T) => Type.Object(
  properties,
  { additionalProperties: false },
);

export const TimelineDirection = withFallback(Type.Union([
  Type.Literal('tail'), Type.Literal('before'), Type.Literal('after'),
]), 'tail');
export type TimelineDirection = Static<typeof TimelineDirection>;

export const TimelineRequest = Strict({
  protocolVersion: ProtocolVersionSchema,
  type: Type.Literal('timeline_request'),
  payload: Strict({
    requestId: NonEmptyString,
    agentId: NonEmptyString,
    direction: TimelineDirection,
    cursor: Type.Optional(TimelineHistoryCursor),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER })),
  }),
});
export type TimelineRequest = Static<typeof TimelineRequest>;

export const HistoryPage = Strict({
  protocolVersion: ProtocolVersionSchema,
  type: Type.Literal('timeline_page'),
  payload: Strict({
    requestId: NonEmptyString,
    agentId: NonEmptyString,
    direction: TimelineDirection,
    epoch: NonEmptyString,
    reset: Type.Boolean(),
    staleCursor: Type.Boolean(),
    gap: Type.Boolean(),
    window: Strict({ minSeq: SafeTimelinePosition, maxSeq: SafeNonNegativeInteger, nextSeq: SafeNonNegativeInteger }),
    startCursor: Type.Union([TimelineHistoryCursor, Type.Null()]),
    endCursor: Type.Union([TimelineHistoryCursor, Type.Null()]),
    hasOlder: Type.Boolean(),
    hasNewer: Type.Boolean(),
    entries: Type.Array(ProjectedTimelineEntry),
    error: Type.Union([Type.String(), Type.Null()]),
  }),
});
export type HistoryPage = Static<typeof HistoryPage>;

/** The most items one detail request reads whole. */
export const TIMELINE_DETAIL_MAX_ITEMS = 64;

/** Reads entries whose detail stays on the computer (`detail: 'host'`) whole, by item key. */
export const TimelineDetailRequest = Strict({
  protocolVersion: ProtocolVersionSchema,
  type: Type.Literal('timeline_detail_request'),
  payload: Strict({
    requestId: NonEmptyString,
    agentId: NonEmptyString,
    itemKeys: Type.Array(Type.String({ minLength: 1, maxLength: 4096 }), { minItems: 1, maxItems: TIMELINE_DETAIL_MAX_ITEMS }),
  }),
});
export type TimelineDetailRequest = Static<typeof TimelineDetailRequest>;

/**
 * The answer: `entries` read whole, in the order asked; `onHost` the keys whose detail could not be read because the computer
 * cannot be reached ("Details are on the computer"); a key the session does not hold is in neither.
 */
export const TimelineDetail = Strict({
  protocolVersion: ProtocolVersionSchema,
  type: Type.Literal('timeline_detail'),
  payload: Strict({
    requestId: NonEmptyString,
    agentId: NonEmptyString,
    entries: Type.Array(ProjectedTimelineEntry),
    onHost: Type.Array(Type.String({ minLength: 1, maxLength: 4096 })),
  }),
});
export type TimelineDetail = Static<typeof TimelineDetail>;
