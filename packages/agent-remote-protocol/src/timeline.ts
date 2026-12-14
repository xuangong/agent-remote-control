import { UserMessagePart } from './image-input.js';
import { AgentToolResult } from './tool-result.js';
import { type Static, Type } from '@sinclair/typebox';

import { SafeNonNegativeInteger, SafeTimelinePosition } from './cursor.js';
import { AgentInteractionRequest, AgentInteractionResponse, AgentToolDetail } from './interactions.js';
import { ResourceBinding } from './resources.js';
import { BackgroundActivity } from './background-activity.js';
import { withFallback } from './tolerant-read.js';

const NonEmptyString = Type.String({ minLength: 1 });
const Strict = <T extends Parameters<typeof Type.Object>[0]>(properties: T) => Type.Object(
  properties,
  { additionalProperties: false },
);
const Item = <T extends Parameters<typeof Type.Object>[0]>(properties: T) => Strict({ ...properties, background: Type.Optional(BackgroundActivity) });

export const AgentTaskItem = Strict({
  text: Type.String(),
  completed: Type.Boolean(),
  id: Type.Optional(NonEmptyString),
  status: Type.Optional(withFallback(Type.Union([
    Type.Literal('pending'), Type.Literal('in_progress'), Type.Literal('completed'),
  ]), 'pending')),
  activeForm: Type.Optional(Type.String()),
});
export type AgentTaskItem = Static<typeof AgentTaskItem>;

const ToolCallBase = {
  type: Type.Literal('tool_call'),
  callId: NonEmptyString,
  name: NonEmptyString,
  detail: AgentToolDetail,
  result: Type.Optional(AgentToolResult),
};

export const AgentToolCallTimelineItem = Type.Union([
  Item({ ...ToolCallBase, status: Type.Literal('running'), error: Type.Null() }),
  Item({ ...ToolCallBase, status: Type.Literal('completed'), error: Type.Null() }),
  Item({ ...ToolCallBase, status: Type.Literal('failed'), error: NonEmptyString }),
  Item({ ...ToolCallBase, status: Type.Literal('canceled'), error: Type.Null() }),
]);
export type AgentToolCallTimelineItem = Static<typeof AgentToolCallTimelineItem>;

export const AgentTimelineItem = Type.Union([
  Item({
    type: Type.Literal('user_message'),
    content: Type.Optional(Type.Array(UserMessagePart)),
    text: Type.String(),
    messageId: Type.Optional(NonEmptyString),
    clientMessageId: Type.Optional(NonEmptyString),
    /** Input accepted into a native queue and removed before it ran. */
    withdrawn: Type.Optional(Strict({ reason: Type.Literal('stopped') })),
  }),
  Item({
    type: Type.Literal('assistant_message'),
    text: Type.String(),
    messageId: Type.Optional(NonEmptyString),
  }),
  Item({ type: Type.Literal('agent_communication'), messageId: NonEmptyString, sender: NonEmptyString, recipient: NonEmptyString, text: Type.String() }),
  Item({ type: Type.Literal('reasoning'), text: Type.String() }),
  AgentToolCallTimelineItem,
  Item({ type: Type.Literal('todo'), items: Type.Array(AgentTaskItem) }),
  Item({ type: Type.Literal('interaction'), request: AgentInteractionRequest, response: AgentInteractionResponse }),
  Item({ type: Type.Literal('error'), message: Type.String() }),
  Item({
    type: Type.Literal('compaction'),
    // A status a reader does not know reads as `unknown`, never as a claim that the compaction finished.
    status: withFallback(Type.Union([Type.Literal('loading'), Type.Literal('completed'), Type.Literal('failed'), Type.Literal('unknown')]), 'unknown'),
    trigger: Type.Optional(withFallback(Type.Union([Type.Literal('auto'), Type.Literal('manual')]), 'auto')),
    preTokens: Type.Optional(SafeNonNegativeInteger),
  }),
]);
export type AgentTimelineItem = Static<typeof AgentTimelineItem>;

export const AgentUsage = Strict({
  tokenScope: Type.Optional(withFallback(Type.Union([Type.Literal('session'), Type.Literal('runtime'), Type.Literal('turn'), Type.Literal('call')]), 'turn')),
  inputTokens: Type.Optional(SafeNonNegativeInteger),
  cachedInputTokens: Type.Optional(SafeNonNegativeInteger),
  cacheCreationInputTokens: Type.Optional(SafeNonNegativeInteger),
  outputTokens: Type.Optional(SafeNonNegativeInteger),
  totalTokens: Type.Optional(SafeNonNegativeInteger),
  totalCostUsd: Type.Optional(Type.Number({ minimum: 0 })),
  contextScope: Type.Optional(Type.Literal('current')),
  contextWindowMaxTokens: Type.Optional(SafeNonNegativeInteger),
  contextWindowUsedTokens: Type.Optional(SafeNonNegativeInteger),
});
export type AgentUsage = Static<typeof AgentUsage>;

export const TimelineSeqRange = Strict({
  startSeq: SafeTimelinePosition,
  endSeq: SafeTimelinePosition,
});
export type TimelineSeqRange = Static<typeof TimelineSeqRange>;

export const TimelineCollapse = withFallback(Type.Union([
  Type.Literal('assistant_merge'),
  Type.Literal('reasoning_merge'),
  Type.Literal('tool_lifecycle'),
]), 'assistant_merge');
export type TimelineCollapse = Static<typeof TimelineCollapse>;

/** The key an item keeps for the life of its session: a client that negotiated `itemKeys` identifies a row by it across epochs. */
export const ItemKey = Type.String({ minLength: 1, maxLength: 4096 });

export const ProjectedTimelineEntry = Strict({
  providerId: NonEmptyString,
  itemKey: Type.Optional(ItemKey),
  item: AgentTimelineItem,
  turnId: Type.Optional(NonEmptyString),
  timestamp: NonEmptyString,
  seqStart: SafeTimelinePosition,
  seqEnd: SafeTimelinePosition,
  sourceSeqRanges: Type.Array(TimelineSeqRange),
  collapsed: Type.Array(TimelineCollapse),
  resources: Type.Array(ResourceBinding),
  /** The item is without its detail (`withoutDetail`), which stays on the computer: a `timeline_detail_request` reads it whole. Sent only to a client that negotiated `itemDetail`. */
  detail: Type.Optional(Type.Literal('host')),
});
export type ProjectedTimelineEntry = Static<typeof ProjectedTimelineEntry>;
