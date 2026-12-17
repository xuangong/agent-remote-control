import { ResourceInputCapabilities } from './resource-input.js';
import { BackgroundActivity } from './background-activity.js';
import { TimelineCursor } from './cursor.js';
import { ImageInputCapabilities } from './image-input.js';
import { type Static, Type } from '@sinclair/typebox';

import { AgentInteractionRequest } from './interactions.js';
import { AgentSessionSetting, AgentSessionSettingChange } from './session-settings.js';
import { AgentUsage } from './timeline.js';
import { ProtocolVersionSchema } from './version.js';
import { withFallback, actionSet } from './tolerant-read.js';

const NonEmptyString = Type.String({ minLength: 1 });
const Strict = <T extends Parameters<typeof Type.Object>[0]>(properties: T) => Type.Object(
  properties,
  { additionalProperties: false },
);

/** A page that meets a status it does not know reads it as `idle` (protocol.md, "Enumerated values"). */
export const AgentStatus = withFallback(Type.Union([
  Type.Literal('starting'), Type.Literal('idle'), Type.Literal('running'), Type.Literal('waiting'),
  Type.Literal('failed'), Type.Literal('closed'),
]), 'idle');
export type AgentStatus = Static<typeof AgentStatus>;

export const AgentCapabilities = Strict({
  // Legacy snapshots and recordings may contain either value; live Relay snapshots advertise shared access.
  sessionControl: Type.Optional(withFallback(Type.Union([Type.Literal('shared'), Type.Literal('exclusive')]), 'exclusive')),
  resourceInput: Type.Optional(ResourceInputCapabilities),
  imageInput: Type.Optional(ImageInputCapabilities),
  history: Type.Boolean(),
  sendMessage: Type.Boolean(),
  queueMessage: Type.Optional(Type.Boolean()),
  steer: Type.Boolean(),
  cancel: Type.Boolean(),
  readResource: Type.Boolean(),
  planning: Type.Optional(Type.Boolean()),
  sessionSettings: Type.Optional(Type.Boolean()),
  commands: Type.Optional(Type.Boolean()),
  interactions: Strict({
    question: Type.Boolean(),
    planApproval: Type.Boolean(),
    toolApproval: Type.Boolean(),
    form: Type.Optional(Type.Boolean()),
    permissionApproval: Type.Optional(Type.Boolean()),
    externalAction: Type.Optional(Type.Boolean()),
  }),
});
export type AgentCapabilities = Static<typeof AgentCapabilities>;

export const AgentPersistenceHandle = Strict({
  providerId: NonEmptyString,
  sessionId: NonEmptyString,
  opaque: NonEmptyString,
});
export type AgentPersistenceHandle = Static<typeof AgentPersistenceHandle>;

export const AgentPlanningState = Strict({
  active: Type.Boolean(),
  requested: Type.Optional(Type.Boolean()),
});
export type AgentPlanningState = Static<typeof AgentPlanningState>;

export const AgentRuntimeConnection = Strict({
  state: withFallback(Type.Union([
    Type.Literal('connected'), Type.Literal('reconnecting'),
    Type.Literal('restoring'), Type.Literal('unavailable'),
  ]), 'unavailable'),
  reason: Type.Optional(NonEmptyString),
  attempt: Type.Optional(Type.Integer({ minimum: 0 })),
  nextRetryAt: Type.Optional(Type.Number({ minimum: 0 })),
});
export type AgentRuntimeConnection = Static<typeof AgentRuntimeConnection>;

export const AgentChildSession = Strict({
  nativeSessionId: NonEmptyString,
  title: Type.String(),
  role: Type.Optional(Type.String()),
  description: Type.Optional(Type.String()),
  createdAt: NonEmptyString,
  updatedAt: Type.Optional(NonEmptyString),
  activeRun: Type.Optional(Strict({ id: NonEmptyString, startedAt: NonEmptyString })),
  parentTurnId: Type.Optional(NonEmptyString),
  parentCallId: Type.Optional(NonEmptyString),
  status: AgentStatus,
  observation: withFallback(Type.Union([Type.Literal('live'), Type.Literal('saved_history')]), 'saved_history'),
});
export type AgentChildSession = Static<typeof AgentChildSession>;

/**
 * Work the session's CLI runs beside its turns, as the CLI reports it: a background command, a monitor, a workflow or a scheduled wake-up.
 * Native subagents are `childSessions`, never here. A runtime lists what runs now and what ended since this runtime started, at most 50.
 */
export const AgentBackgroundTask = Strict({
  id: NonEmptyString,
  kind: withFallback(Type.Union([Type.Literal('command'), Type.Literal('monitor'), Type.Literal('workflow'), Type.Literal('scheduled'), Type.Literal('other')]), 'other'),
  /** The command line or the CLI's description of the task, at most 1,000 characters. */
  title: Type.String({ maxLength: 1000 }),
  /** When it started, or when this runtime first saw it. */
  startedAt: NonEmptyString,
  status: withFallback(Type.Union([Type.Literal('running'), Type.Literal('completed'), Type.Literal('failed'), Type.Literal('stopped')]), 'stopped'),
  endedAt: Type.Optional(NonEmptyString),
});
export type AgentBackgroundTask = Static<typeof AgentBackgroundTask>;

export const AgentSessionGoal = Strict({
  objective: Type.String({ minLength: 1, maxLength: 4096 }),
  status: withFallback(Type.Union([Type.Literal('active'), Type.Literal('paused'), Type.Literal('blocked'), Type.Literal('usage_limited'), Type.Literal('budget_limited'), Type.Literal('complete')]), 'paused'),
  iterations: Type.Optional(Type.Integer({ minimum: 0 })),
  tokensUsed: Type.Optional(Type.Integer({ minimum: 0 })),
  tokenBudget: Type.Optional(Type.Integer({ minimum: 0 })),
  timeUsedSeconds: Type.Optional(Type.Integer({ minimum: 0 })),
  lastReason: Type.Optional(Type.String({ maxLength: 1024 })),
  startedAt: Type.Optional(Type.Integer({ minimum: 0 })),
  updatedAt: Type.Optional(Type.Integer({ minimum: 0 })),
  actions: Type.Optional(Type.Array(Strict({ kind: actionSet('clear', 'pause', 'resume'), commandId: NonEmptyString, args: Type.String({ maxLength: 64 }) }), { maxItems: 3 })),
});
export type AgentSessionGoal = Static<typeof AgentSessionGoal>;

export const AgentRuntimeInfo = Strict({
  providerId: NonEmptyString,
  sessionId: Type.Union([NonEmptyString, Type.Null()]),
  status: AgentStatus,
  failure: Type.Optional(Strict({ message: NonEmptyString, turnId: Type.Optional(NonEmptyString) })),
  cwd: Type.Optional(NonEmptyString),
  model: Type.Optional(Type.Union([NonEmptyString, Type.Null()])),
  mode: Type.Optional(Type.Union([NonEmptyString, Type.Null()])),
  planning: Type.Optional(AgentPlanningState),
  connection: Type.Optional(AgentRuntimeConnection),
  settings: Type.Optional(Type.Array(AgentSessionSetting)),
  childSessions: Type.Optional(Type.Array(AgentChildSession)),
  backgroundTasks: Type.Optional(Type.Array(AgentBackgroundTask, { maxItems: 50 })),
  persistence: Type.Optional(AgentPersistenceHandle),
  /** The account's usage or rate limit stops the runtime's turns until `resetsAt` (milliseconds since the epoch), when the CLI says. */
  usageLimit: Type.Optional(Strict({ resetsAt: Type.Optional(Type.Integer({ minimum: 0 })) })),
  /** The completion goal the session works toward, as its CLI keeps it. */
  goal: Type.Optional(AgentSessionGoal),
});
export type AgentRuntimeInfo = Static<typeof AgentRuntimeInfo>;

export const AgentSnapshotPayload = Strict({
  // Application-owned attention excludes acknowledged quiet background work.
  attention: Type.Optional(Strict({ cursor: TimelineCursor, background: Type.Optional(BackgroundActivity) })),
  settingChanges: Type.Optional(Type.Array(AgentSessionSettingChange)),
  id: NonEmptyString,
  providerId: NonEmptyString,
  cwd: Type.Optional(NonEmptyString),
  model: Type.Optional(Type.Union([NonEmptyString, Type.Null()])),
  createdAt: NonEmptyString,
  updatedAt: NonEmptyString,
  status: AgentStatus,
  activeTurn: Type.Union([
    Strict({ turnId: NonEmptyString, startedAt: Type.Optional(Type.Union([NonEmptyString, Type.Null()])) }),
    Type.Null(),
  ]),
  capabilities: AgentCapabilities,
  pendingInteractions: Type.Array(AgentInteractionRequest),
  runtimeInfo: AgentRuntimeInfo,
  persistence: Type.Optional(AgentPersistenceHandle),
  lastUsage: Type.Optional(AgentUsage),
  lastError: Type.Optional(Type.String()),
});
export type AgentSnapshotPayload = Static<typeof AgentSnapshotPayload>;

export const AgentSnapshot = Strict({
  protocolVersion: ProtocolVersionSchema,
  type: Type.Literal('agent_snapshot'),
  payload: AgentSnapshotPayload,
});
export type AgentSnapshot = Static<typeof AgentSnapshot>;
