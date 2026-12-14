import { ResourceUploadBeginRequest, ResourceUploadChunkRequest, ResourceUploadFinishRequest, ResourceUploadResult, ResourceDownloadRequest, ResourceDownloadResult } from './resource-input.js';
import { BackgroundActivity } from './background-activity.js';
import { SessionControlRequest, SessionControlMessage } from './session-control.js';
import { MessagePart, ImageUploadBeginRequest, ImageUploadChunkRequest, ImageUploadFinishRequest, ImageUploadResult } from './image-input.js';
import { type Static, Type } from '@sinclair/typebox';

import { AgentStreamMessage } from './envelope.js';
import { HistoryPage, TimelineDetail, TimelineDetailRequest, TimelineRequest } from './history.js';
import {
  InteractionInvalidatedMessage,
  InteractionRequestedMessage,
  InteractionResolvedMessage,
  InteractionResponseMessage,
} from './interactions.js';
import {
  ResourceRangeRequest,
  ResourceRangeResponse,
  ResourceRequest,
  ResourceResolveRequest,
  ResourceResolveResponse,
  ResourceResponse,
  ResourceUpdate,
  TimelineResourceBindingReplacement,
} from './resources.js';
import { AgentPersistenceHandle, AgentSnapshot, AgentStatus } from './snapshot.js';
import { ProtocolVersionSchema } from './version.js';
import { ListCommandsRequest, ExecuteCommandRequest, CommandListResponse, CommandResultResponse } from './commands.js';
import { OperationId, AgentInputAcceptance } from './operations.js';
import { TimelineCursor } from './cursor.js';
import { withFallback } from './tolerant-read.js';

const NonEmptyString = Type.String({ minLength: 1 });
const Strict = <T extends Parameters<typeof Type.Object>[0]>(properties: T) => Type.Object(
  properties,
  { additionalProperties: false },
);

export const NegotiateRequest = Strict({
  protocolVersion: ProtocolVersionSchema,
  type: Type.Literal('negotiate'),
  observation: Type.Optional(Type.Literal('activity')),
  /** Asks for item keys on timeline entries and live events. A Relay that serves from a journal echoes it; a Controller never sees it. */
  itemKeys: Type.Optional(Type.Literal(true)),
  /** Asks to be told, in the session control state, that the Controller is starting the session's runtime. Only a Relay that serves from a journal answers it; a Controller never sees it. */
  preparing: Type.Optional(Type.Literal(true)),
  /** Asks for entries without their detail to say so (`detail: 'host'`) and offers `timeline_detail_request`. Only a Relay that serves from a journal answers it; a Controller never sees it. */
  itemDetail: Type.Optional(Type.Literal(true)),
  /**
   * An activity observer asks for `backgroundTasks` in `agent_activity` (conversation-column V28). A Relay that serves from a journal answers it, and so does a
   * Controller a page reaches directly; a Relay removes it before a Controller behind it sees it, because Controllers built before it decode `negotiate` closed.
   */
  backgroundTasks: Type.Optional(Type.Literal(true)),
});
export type NegotiateRequest = Static<typeof NegotiateRequest>;

export const NegotiateResponse = Strict({
  protocolVersion: ProtocolVersionSchema,
  type: Type.Literal('negotiated'),
  sessionControl: Type.Optional(Type.Literal(true)),
  itemKeys: Type.Optional(Type.Literal(true)),
  itemDetail: Type.Optional(Type.Literal(true)),
});
export type NegotiateResponse = Static<typeof NegotiateResponse>;

export const AgentProviderDescriptor = Strict({
  providerId: NonEmptyString,
  displayName: NonEmptyString,
});
export type AgentProviderDescriptor = Static<typeof AgentProviderDescriptor>;

export const ProviderListResponse = Strict({
  protocolVersion: ProtocolVersionSchema,
  type: Type.Literal('provider_list'),
  payload: Strict({ providers: Type.Array(AgentProviderDescriptor) }),
});
export type ProviderListResponse = Static<typeof ProviderListResponse>;

export const SendMessageRequest = Strict({
  protocolVersion: ProtocolVersionSchema,
  type: Type.Literal('send_message'), controlToken: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })),
  // `settle`: send nothing; answer whether this operation's input reached the CLI, as native history shows it (gap 5). Acknowledged when it
  // arrived, refused `input_not_delivered` when it never did, `operation_outcome_unknown` otherwise.
  payload: Type.Union([
    Strict({ requestId: NonEmptyString, operationId: OperationId, agentId: NonEmptyString, text: Type.String(), delivery: Type.Optional(withFallback(Type.Union([Type.Literal('immediate'), Type.Literal('next_turn')]), 'next_turn')), settle: Type.Optional(Type.Literal(true)) }),
    Strict({ requestId: NonEmptyString, operationId: OperationId, agentId: NonEmptyString, content: Type.Array(MessagePart, { minItems: 1, maxItems: 1024 }), delivery: Type.Optional(withFallback(Type.Union([Type.Literal('immediate'), Type.Literal('next_turn')]), 'next_turn')), settle: Type.Optional(Type.Literal(true)) }),
  ]),
});
export type SendMessageRequest = Static<typeof SendMessageRequest>;
export type AgentMessageOptions = Pick<SendMessageRequest['payload'], 'delivery'>;

export const SteerRequest = Strict({
  protocolVersion: ProtocolVersionSchema,
  type: Type.Literal('steer'), controlToken: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })),
  payload: Strict({ requestId: NonEmptyString, operationId: OperationId, agentId: NonEmptyString, text: Type.String() }),
});
export type SteerRequest = Static<typeof SteerRequest>;

export const CancelRequest = Strict({
  protocolVersion: ProtocolVersionSchema,
  type: Type.Literal('cancel'), controlToken: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })),
  payload: Strict({ requestId: NonEmptyString, operationId: OperationId, agentId: NonEmptyString }),
});
export type CancelRequest = Static<typeof CancelRequest>;

export const SetPlanningRequest = Strict({
  protocolVersion: ProtocolVersionSchema,
  type: Type.Literal('set_planning'), controlToken: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })),
  payload: Strict({ requestId: NonEmptyString, operationId: OperationId, agentId: NonEmptyString, active: Type.Boolean() }),
});
export type SetPlanningRequest = Static<typeof SetPlanningRequest>;

export const SetSessionSettingRequest = Strict({
  protocolVersion: ProtocolVersionSchema,
  type: Type.Literal('set_session_setting'), controlToken: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })),
  payload: Strict({ requestId: NonEmptyString, operationId: OperationId, agentId: NonEmptyString, settingId: NonEmptyString, value: NonEmptyString }),
});
export type SetSessionSettingRequest = Static<typeof SetSessionSettingRequest>;

export const AgentSessionConfig = Strict({
  sessionId: NonEmptyString,
  cwd: Type.Optional(NonEmptyString),
  model: Type.Optional(NonEmptyString),
  reasoningEffort: Type.Optional(NonEmptyString),
  systemPrompt: Type.Optional(Type.String()),
  planning: Type.Optional(Type.Boolean()),
});
export type AgentSessionConfig = Static<typeof AgentSessionConfig>;

export const CreateAgentRequest = Strict({
  protocolVersion: ProtocolVersionSchema,
  type: Type.Literal('create_agent'),
  payload: Strict({
    requestId: NonEmptyString,
    operationId: OperationId,
    agentId: NonEmptyString,
    providerId: NonEmptyString,
    config: AgentSessionConfig,
  }),
});
export type CreateAgentRequest = Static<typeof CreateAgentRequest>;

export const ResumeAgentRequest = Strict({
  protocolVersion: ProtocolVersionSchema,
  type: Type.Literal('resume_agent'),
  payload: Strict({
    requestId: NonEmptyString,
    operationId: Type.Optional(OperationId),
    agentId: NonEmptyString,
    persistence: AgentPersistenceHandle,
  }),
});
export type ResumeAgentRequest = Static<typeof ResumeAgentRequest>;

export const AgentSessionResponse = Strict({
  protocolVersion: ProtocolVersionSchema,
  type: Type.Literal('agent_session'),
  payload: Strict({
    requestId: NonEmptyString,
    agentId: NonEmptyString,
    providerId: NonEmptyString,
    sessionId: NonEmptyString,
    persistence: Type.Optional(AgentPersistenceHandle),
  }),
});
export type AgentSessionResponse = Static<typeof AgentSessionResponse>;

export const CommandAcknowledgementMessage = Strict({
  protocolVersion: ProtocolVersionSchema,
  type: Type.Literal('command_acknowledged'),
  payload: Strict({
    requestId: NonEmptyString,
    agentId: NonEmptyString,
    inputAcceptance: Type.Optional(AgentInputAcceptance),
    /** Host-prepared exact UTF-8 text. Correlates a complete echo, independently of native disposition. */
    submittedTextSha256: Type.Optional(Type.String({ pattern: '^[a-f0-9]{64}$', minLength: 64, maxLength: 64 })),
    command: withFallback(Type.Union([
      Type.Literal('send_message'), Type.Literal('steer'), Type.Literal('cancel'), Type.Literal('set_planning'), Type.Literal('set_session_setting'),
      Type.Literal('interaction_response'),
    ]), 'send_message'),
  }),
});
export type CommandAcknowledgementMessage = Static<typeof CommandAcknowledgementMessage>;

export const TimelineSubscriptionRequest = Strict({
  protocolVersion: ProtocolVersionSchema,
  type: Type.Literal('timeline_subscription'),
  payload: Strict({ requestId: NonEmptyString, agentIds: Type.Array(NonEmptyString, { uniqueItems: true }) }),
});
export type TimelineSubscriptionRequest = Static<typeof TimelineSubscriptionRequest>;

export const TimelineSubscriptionResponse = Strict({
  protocolVersion: ProtocolVersionSchema,
  type: Type.Literal('timeline_subscribed'),
  payload: Strict({ requestId: NonEmptyString, agentIds: Type.Array(NonEmptyString, { uniqueItems: true }) }),
});
export type TimelineSubscriptionResponse = Static<typeof TimelineSubscriptionResponse>;

export const TimelineReplacementMessage = Strict({
  protocolVersion: ProtocolVersionSchema,
  type: Type.Literal('timeline_replacement'),
  payload: Strict({ agentId: NonEmptyString, epoch: NonEmptyString }),
});
export type TimelineReplacementMessage = Static<typeof TimelineReplacementMessage>;

export const AgentUpdateMessage = Strict({
  protocolVersion: ProtocolVersionSchema,
  type: Type.Literal('agent_update'),
  payload: AgentSnapshot.properties.payload,
});
export type AgentUpdateMessage = Static<typeof AgentUpdateMessage>;

export const AgentActivityMessage = Strict({
  protocolVersion: ProtocolVersionSchema,
  type: Type.Literal('agent_activity'),
  payload: Strict({ agentId: NonEmptyString, status: AgentStatus, cursor: Type.Optional(TimelineCursor), background: Type.Optional(BackgroundActivity),
    /** How many of its CLI's background tasks run now (`runtimeInfo.backgroundTasks`), when any does: an idle session with any is in the background (conversation-column V28). */
    backgroundTasks: Type.Optional(Type.Integer({ minimum: 1, maximum: 1000 })) }),
});
export type AgentActivityMessage = Static<typeof AgentActivityMessage>;

export const ProtocolErrorMessage = Strict({
  protocolVersion: ProtocolVersionSchema,
  type: Type.Literal('protocol_error'),
  payload: Strict({
    requestId: Type.Optional(NonEmptyString),
    code: NonEmptyString,
    message: Type.String(),
    recoverable: Type.Boolean(),
  }),
});
export type ProtocolErrorMessage = Static<typeof ProtocolErrorMessage>;

export const IncompatibleProtocolVersionErrorMessage = Strict({
  protocolVersion: NonEmptyString,
  type: Type.Literal('protocol_error'),
  payload: Strict({
    requestId: Type.Optional(NonEmptyString),
    code: Type.Literal('incompatible_protocol_version'),
    message: Type.String(),
    recoverable: Type.Literal(false),
  }),
});
export type IncompatibleProtocolVersionErrorMessage = Static<typeof IncompatibleProtocolVersionErrorMessage>;

export const ClientMessage = Type.Union([
  SessionControlRequest,
  ResourceUploadBeginRequest, ResourceUploadChunkRequest, ResourceUploadFinishRequest, ResourceDownloadRequest,
  ImageUploadBeginRequest, ImageUploadChunkRequest, ImageUploadFinishRequest,
  ListCommandsRequest,
  ExecuteCommandRequest,
  NegotiateRequest,
  CreateAgentRequest,
  ResumeAgentRequest,
  SendMessageRequest,
  SteerRequest,
  CancelRequest,
  SetPlanningRequest,
  SetSessionSettingRequest,
  TimelineSubscriptionRequest,
  TimelineRequest,
  TimelineDetailRequest,
  InteractionResponseMessage,
  ResourceRequest,
  ResourceResolveRequest,
  ResourceRangeRequest,
]);
export type ClientMessage = Static<typeof ClientMessage>;

export const ServerMessage = Type.Union([
  SessionControlMessage,
  ResourceUploadResult, ResourceDownloadResult,
  ImageUploadResult,
  CommandListResponse,
  CommandResultResponse,
  NegotiateResponse,
  ProviderListResponse,
  AgentSessionResponse,
  CommandAcknowledgementMessage,
  AgentSnapshot,
  AgentUpdateMessage,
  AgentActivityMessage,
  TimelineSubscriptionResponse,
  HistoryPage,
  TimelineDetail,
  TimelineReplacementMessage,
  AgentStreamMessage,
  InteractionRequestedMessage,
  InteractionResolvedMessage,
  InteractionInvalidatedMessage,
  ResourceResponse,
  ResourceResolveResponse,
  ResourceRangeResponse,
  ResourceUpdate,
  TimelineResourceBindingReplacement,
  ProtocolErrorMessage,
]);
export type ServerMessage = Static<typeof ServerMessage>;
