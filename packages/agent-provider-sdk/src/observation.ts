import type { AgentToolResult } from './tool-result.js';
import type { AgentInteractionRequest, AgentInteractionResponse, AgentToolDetail } from './control.js';

export interface AgentTaskItem {
  text: string;
  completed: boolean;
  id?: string;
  status?: 'pending' | 'in_progress' | 'completed';
  activeForm?: string;
}

interface AgentToolCallBase {
  type: 'tool_call';
  callId: string;
  name: string;
  detail: AgentToolDetail;
  result?: AgentToolResult;
}

export type AgentToolCallTimelineItem = AgentToolCallBase & (
  | { status: 'running'; error: null }
  | { status: 'completed'; error: null }
  | { status: 'failed'; error: string }
  | { status: 'canceled'; error: null }
);

export type AgentTimelineItem = (
  /** withdrawn marks input that was accepted into a native queue and removed before it ran. */
  | { type: 'user_message'; text: string; content?: import('./image-input.js').AgentUserMessagePart[]; messageId?: string; clientMessageId?: string; withdrawn?: import('./provider.js').AgentInputWithdrawal }
  | { type: 'assistant_message'; text: string; messageId?: string }
  | { type: 'agent_communication'; messageId: string; sender: string; recipient: string; text: string }
  | { type: 'reasoning'; text: string }
  | AgentToolCallTimelineItem
  | { type: 'todo'; items: AgentTaskItem[] }
  | { type: 'interaction'; request: AgentInteractionRequest; response: AgentInteractionResponse }
  | { type: 'error'; message: string }
  | { type: 'compaction'; status: 'loading' | 'completed' | 'failed' | 'unknown'; trigger?: 'auto' | 'manual'; preTokens?: number }
) & { background?: import('./background-activity.js').BackgroundActivity };

export interface AgentUsage {
  /**
   * Latest normalized token snapshot. Session totals cover the entire native session; runtime totals
   * accumulate across turns since this native runtime/query started or resumed, or its last
   * native clear/reset. Turn and call scopes remain supported for legacy measurements.
   * Omitted for counters with unknown semantics. Consumers replace snapshots, never sum them.
   */
  tokenScope?: 'session' | 'runtime' | 'turn' | 'call';
  /** When tokenScope is present, input excludes cache read and cache creation. */
  inputTokens?: number;
  cachedInputTokens?: number;
  cacheCreationInputTokens?: number;
  outputTokens?: number;
  /** Total from the same normalized snapshot; consumers never sum usage notifications. */
  totalTokens?: number;
  totalCostUsd?: number;
  /** Confirms that context fields measure current occupancy, independently of token consumption. */
  contextScope?: 'current';
  contextWindowMaxTokens?: number;
  contextWindowUsedTokens?: number;
}

export interface AgentPlanningState {
  active: boolean;
  requested?: boolean;
}

export interface AgentRuntimeConnection {
  state: 'connected' | 'reconnecting' | 'restoring' | 'unavailable';
  reason?: string;
  attempt?: number;
  nextRetryAt?: number;
}

/** A direct native child, with stable creation provenance when the runtime provides it. */
export interface AgentChildSession {
  nativeSessionId: string;
  title: string;
  role?: string;
  description?: string;
  createdAt: string;
  /** When the child last did something, as far as the provider knows: its last transcript write or forwarded frame, or when it ended. */
  updatedAt?: string;
  /** The native child turn, stable through a reconnect. */
  activeRun?: { id: string; startedAt: string };
  parentTurnId?: string;
  parentCallId?: string;
  status: 'starting' | 'idle' | 'running' | 'waiting' | 'failed' | 'closed';
  observation: 'live' | 'saved_history';
}

/**
 * Work the session's CLI runs beside its turns, as the CLI reports it (Claude Code's background commands, monitors, workflows and
 * scheduled wake-ups). Native subagents are `childSessions`, never here. The adapter lists what runs now and what ended since its runtime
 * started, at most 50, the running ones first.
 */
export interface AgentBackgroundTask {
  id: string;
  kind: 'command' | 'monitor' | 'workflow' | 'scheduled' | 'other';
  /** The command line or the CLI's description of the task, at most 1,000 characters. */
  title: string;
  /** ISO time it started, or when the runtime first saw it. */
  startedAt: string;
  status: 'running' | 'completed' | 'failed' | 'stopped';
  /** ISO time it ended, when it did. */
  endedAt?: string;
}

/**
 * The completion goal a session works toward until it is met, as the CLI keeps it (Claude Code's `/goal`, Codex's goals). The adapter
 * reads the CLI's own record of it and reports what that record says; every figure the CLI does not keep is absent.
 */
export interface AgentSessionGoal {
  /** The condition or objective the person set, at most 4,096 characters. */
  objective: string;
  /** `blocked`: the CLI cannot reach it; `usage_limited` and `budget_limited`: the account's limit or the goal's own budget stopped it. */
  status: 'active' | 'paused' | 'blocked' | 'usage_limited' | 'budget_limited' | 'complete';
  /** Times the CLI checked the goal and found it not yet met. */
  iterations?: number;
  tokensUsed?: number;
  tokenBudget?: number;
  timeUsedSeconds?: number;
  /** Why the last check found the goal not met, or why the CLI stopped. At most 1,024 characters. */
  lastReason?: string;
  /** Milliseconds since the epoch. */
  startedAt?: number;
  updatedAt?: number;
  /** What the person can do to it now. Each is a command of the session's directory: `commandId` run with `args`. */
  /** `unsupported`: an action a reader did not know (protocol `UNSUPPORTED`); it offers no button for it. */
  actions?: Array<{ kind: 'clear' | 'pause' | 'resume' | 'unsupported'; commandId: string; args: string }>;
}

/**
 * What a bot's goal tool asks of a session's own goal: the native goal of a CLI that keeps one a program may set (Codex's `thread/goal/set`
 * with an automatic origin, never the person's). A CLI that keeps none leaves the goal to the Relay's loop.
 */
export type AgentGoalRequest =
  | { kind: 'set'; objective: string; tokenBudget?: number }
  | { kind: 'pause' } | { kind: 'resume' } | { kind: 'clear' };

/** Current native execution facts. Pending interaction presentation is projected separately. */
export interface AgentRuntimeInfo {
  providerId: string;
  sessionId: string | null;
  status: 'starting' | 'idle' | 'running' | 'waiting' | 'failed' | 'closed';
  /** Native evidence explaining the current failed state; omitted when unknown or no longer failed. */
  failure?: { message: string; turnId?: string };
  cwd?: string;
  model?: string | null;
  mode?: string | null;
  planning?: AgentPlanningState;
  connection?: AgentRuntimeConnection;
  settings?: import('./session-settings.js').AgentSessionSetting[];
  childSessions?: AgentChildSession[];
  /** Background work the CLI runs beside its turns; absent when the provider reports none. */
  backgroundTasks?: AgentBackgroundTask[];
  persistence?: import('./provider.js').AgentPersistenceHandle;
  /**
   * The account reached its usage or rate limit, as the CLI signals it (`behaviour.limits`): its turns fail until `resetsAt`, in
   * milliseconds since the epoch, when the CLI says when. Omitted when the CLI reports no limit; a reset time in the past no longer limits.
   * A turn it stops fails with `code` `native_usage_limited`.
   */
  usageLimit?: { resetsAt?: number };
  /** The session's completion goal; omitted when it has none. */
  goal?: AgentSessionGoal;
}

export type AgentStreamEvent =
  | { type: 'background_activity_updated'; provider: string; background: import('./background-activity.js').BackgroundActivity; turnId?: string }
  | { type: 'thread_started'; sessionId: string; provider: string }
  | { type: 'turn_started'; provider: string; turnId?: string }
  | { type: 'turn_completed'; provider: string; usage?: AgentUsage; turnId?: string }
  | { type: 'turn_failed'; provider: string; error: string; code?: string; diagnostic?: string; turnId?: string }
  | { type: 'turn_canceled'; provider: string; reason: string; turnId?: string }
  | { type: 'timeline'; provider: string; item: AgentTimelineItem; turnId?: string }
  | { type: 'usage_updated'; provider: string; usage: AgentUsage; turnId?: string }
  /** Authoritative execution state; turn events alone never change runtime status.
   * activeTurnId is authoritative when present; null clears it without implying how the turn ended. */
  | { type: 'runtime_updated'; provider: string; runtimeInfo: AgentRuntimeInfo; activeTurnId?: string | null }
  | { type: 'interaction_requested'; provider: string; request: AgentInteractionRequest; turnId?: string }
  | { type: 'interaction_resolved'; provider: string; requestId: string; response: AgentInteractionResponse; turnId?: string }
  | { type: 'interaction_invalidated'; provider: string; requestId: string; reason: string; turnId?: string };

export interface ProviderResourceReference {
  locator: string;
  readLocator: string;
}

/**
 * The native identity of the finalized item a timeline observation belongs to. Live deltas and the rows read again from
 * native history after a reopen carry the same key for the same item, so a journal can recognize it.
 */
export interface ProviderItemIdentity {
  /** At most 4096 characters. Record, message, call or part identities of the native runtime, never a source key of a delta. */
  key: string;
  /**
   * This observation finishes the item. The adapter sets it itself on every history observation whose native record is
   * complete, interaction items included; the Controller never infers completion. A provider whose last live delta of a
   * text item carries no content may finish it with an empty body of the same text item type. That does not apply to
   * `tool_call` and `todo`, whose row replaces the whole item, nor to `compaction`, whose row overwrites its fields: an
   * empty body would wipe their content, so such an adapter repeats the full content with `completes`.
   */
  completes?: true;
  /**
   * A reread of native history cannot reproduce this item, so the journal keeps its only copy. A live-only item is never emitted
   * at open, only live, or a reopen would add it again; its key may name an occurrence (`interaction:<id>`) or a kind (`todo`),
   * and a later observation under the same key updates the item in place.
   */
  liveOnly?: true;
}

export interface ProviderObservation {
  type: 'observation';
  sourceKey: string;
  occurredAt: number;
  /** Monotonic for the same sourceKey within this observation stream; not a cross-process clock. */
  nativeRevision?: number;
  /** History is for presentation, never proof of current execution or a callable interaction. */
  delivery: 'history' | 'live';
  event: AgentStreamEvent;
  /** Required, by an adapter that declares `AgentProviderAdapter.journal`, on every timeline observation and on every `interaction_resolved` observation, from which the agent manager builds an interaction item. */
  itemIdentity?: ProviderItemIdentity;
  resourceReferences?: ProviderResourceReference[];
}

export interface ProviderHistoryBoundary {
  type: 'history_boundary';
  olderCursor?: string;
}

/** Complete, ordered Timeline correction after readiness. Runtime state is unaffected. */
export interface ProviderTimelineReplacement {
  type: 'timeline_replacement';
  olderCursor?: string;
  observations: ProviderObservation[];
}

export type ProviderStreamItem = ProviderObservation | ProviderHistoryBoundary | ProviderTimelineReplacement;
