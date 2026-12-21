import type { AgentProviderNativeEvidence, AgentSessionNativeEvidence, AgentPromptEditEvidence } from './native-evidence.js';
import type { AgentInputPart, ImageInputCapabilities, ResourceInputCapabilities } from './image-input.js';
import type { AgentInteractionResponse } from './control.js';
import type { AgentRuntimeInfo, ProviderStreamItem } from './observation.js';

export interface AgentCapabilities {
  /** @deprecated Compatibility-only metadata. Remote clients share the host-owned session; adapters do not choose page authorization.
   * How the CLI treats other clients is `AgentProviderDescriptor.behaviour.concurrency`. */
  sessionControl?: 'shared' | 'exclusive';
  resourceInput?: ResourceInputCapabilities;
  imageInput?: ImageInputCapabilities;
  history: boolean;
  sendMessage: boolean;
  queueMessage?: boolean;
  steer: boolean;
  cancel: boolean;
  readResource: boolean;
  sessionSettings?: boolean;
  commands?: boolean;
  planning?: boolean;
  interactions: {
    question: boolean;
    planApproval: boolean;
    toolApproval: boolean;
    form?: boolean;
    permissionApproval?: boolean;
    externalAction?: boolean;
  };
}

export interface AgentProviderDescriptor {
  providerId: string;
  displayName: string;
  /** Native support for Host-owned extensions on creation and reattachment.
   * toolNamespaces: 'creation' when namespaces are declared when the session starts, deferred ones found by tool search;
   * a reattachment offers namespaces the session did not declare another way where the adapter can (Codex: MCP servers).
   * 'attachment' when namespaces are given at creation and every reattachment, fixed while attached, with no tool search.
   * 'live' when they can change at any time. */
  sessionExtensions?: { instructions: boolean; tools: boolean; toolNamespaces?: 'creation' | 'attachment' | 'live' };
  /** The adapter enforces AgentSessionExtensions.access natively on creation and reattachment. */
  sessionAccess?: { readOnly: true };
  /** The CLI keeps a goal of its own that a program may set: `setGoal` on its sessions, with these origins. 'automatic' is what a bot's goal uses. Without it a bot's goal on a session of this adapter is the Relay's loop. */
  sessionGoals?: { native: true; origins: readonly ('user' | 'automatic')[] };
  /** The adapter gives AgentSessionHostAccess to the shell commands of the sessions it creates and resumes. */
  sessionHostAccess?: true;
  /** How the native CLI behaves (`behaviour.ts`); read it through `resolveAgentProviderBehaviour`, which supplies the undeclared behaviour. */
  behaviour?: import('./behaviour.js').AgentProviderBehaviour;
}

export interface AgentPersistenceHandle {
  providerId: string;
  sessionId: string;
  opaque: string;
}

/** Why a CLI refused a client of a session: another writer holds the session, or a turn of the session runs. */
export const AGENT_SESSION_IN_USE_REASONS = ['writer_elsewhere', 'turn_running'] as const;
export type AgentSessionInUseReason = (typeof AGENT_SESSION_IN_USE_REASONS)[number];

/** An adapter-confirmed ownership conflict, with a message safe for remote clients. */
export class AgentSessionInUseError extends Error {
  /** Why the CLI refused; absent when the adapter cannot tell. */
  readonly reason?: AgentSessionInUseReason;
  /** The earliest time after which a retry may succeed, in milliseconds, when the CLI says so. */
  readonly retryAfterMs?: number;
  constructor(message: string, details: { reason?: AgentSessionInUseReason; retryAfterMs?: number } = {}) {
    super(message);
    this.name = 'AgentSessionInUseError';
    if (details.reason !== undefined && AGENT_SESSION_IN_USE_REASONS.includes(details.reason)) this.reason = details.reason;
    if (Number.isSafeInteger(details.retryAfterMs) && details.retryAfterMs! >= 0) this.retryAfterMs = details.retryAfterMs;
  }
}

/**
 * The typed failures of a native runtime. `native_usage_limited`: the account's usage or rate limit, with `resetsAt` when the CLI
 * says; `native_auth_missing`: the CLI's sign-in is missing or expired; `native_exited`: the CLI process ended during the operation;
 * `native_unresponsive`: the CLI stopped answering during a turn.
 */
export const AGENT_RUNTIME_ERROR_CODES = ['native_file_limit', 'native_runtime_unavailable', 'native_session_unavailable', 'native_resume_timeout',
  'native_history_timeout', 'native_request_timeout', 'native_usage_limited', 'native_auth_missing', 'native_exited', 'native_unresponsive',
  'native_sandbox_unavailable'] as const;
export type AgentRuntimeErrorCode = (typeof AGENT_RUNTIME_ERROR_CODES)[number];

/** Adapter-confirmed runtime failure. Messages must be safe for remote clients. */
export class AgentRuntimeError extends Error {
  /** When a usage limit resets, in milliseconds since the epoch, when the CLI says so. */
  readonly resetsAt?: number;
  constructor(readonly code: AgentRuntimeErrorCode, message: string, details: { resetsAt?: number } = {}) {
    super(message);
    this.name = 'AgentRuntimeError';
    if (Number.isSafeInteger(details.resetsAt) && details.resetsAt! >= 0) this.resetsAt = details.resetsAt;
  }
}

/** Adapter-confirmed operation rejection: native work did not start and produced no side effects. */
export class AgentOperationRejectedError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'AgentOperationRejectedError';
  }
}

/**
 * A rejection whose message was written for the person and holds nothing of the native runtime: the operation cache hands it on as it is
 * (bounded) with its code, where any other rejection reaches the person as a generic refusal.
 */
export class AgentOperationRefusedError extends AgentOperationRejectedError {
  constructor(code: string, message: string) {
    super(code, message);
    this.name = 'AgentOperationRefusedError';
  }
}

/** Run only side-effect-free preparation before native dispatch or callback resolution.
 * Recheck session admission synchronously after awaiting preparation.
 */
export async function prepareAgentOperation<T>(prepare: () => T | Promise<T>): Promise<T> {
  try { return await prepare(); }
  catch (error) {
    if (error instanceof AgentOperationRejectedError) throw error;
    throw new AgentOperationRejectedError('operation_preparation_failed', error instanceof Error ? error.message : 'Operation preparation failed.');
  }
}

/** Host-owned tools are local callbacks, never accepted from public wire input. */
export interface AgentSessionTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  execute(arguments_: unknown): Promise<string>;
}
/** Tools a provider exposes as one group: a Codex dynamic tool namespace, a Claude MCP server. */
export interface AgentSessionToolNamespace {
  name: string;
  description: string;
  tools: readonly AgentSessionTool[];
  /** Registered but offered to the model only through tool search, where the provider supports it. */
  deferred?: boolean;
}
export interface AgentSessionExtensions {
  /** Restrict local execution while retaining the Host's role tools. Applied per attachment by supporting adapters. */
  execution?: 'coordinate' | 'report';
  tools?: readonly AgentSessionTool[];
  /** Additional role instructions. Preserve the provider's native base prompt and policy. */
  instructions?: string;
  /** Existing provider-specific prompt configuration; use instructions for appended roles. */
  systemPrompt?: string;
  toolNamespaces?: readonly AgentSessionToolNamespace[];
  /** The session must not write its working directory, by any tool or command. Adapters without
   * descriptor.sessionAccess.readOnly reject it. Permission settings of such a session cannot change. */
  access?: 'read_only';
}
export interface AgentHistoryQuery {
  cursor?: string;
  turnId?: string;
  query?: string;
  limit?: number;
  textOffset?: number;
}
export interface AgentHistoryPage {
  entries: Array<{ id: string; turnId: string; role: string; text: string; textOffset: number; totalChars: number }>;
  nextCursor?: string;
}

/**
 * What the shell commands of a session may use of its Host: environment variables, and Unix sockets a native sandbox
 * must still let them connect to. The Host decides it at each attachment and it carries a credential, so it is part
 * of neither the session's extensions nor its persisted configuration.
 */
export interface AgentSessionHostAccess {
  environment: Readonly<Record<string, string>>;
  /** Absolute paths with every symbolic link resolved, as native sandboxes match them. */
  unixSockets: readonly string[];
  /** A directory in the Claude Code plugin layout whose skills/ the session may use. Adapters without per-session
   * skills install them where the native agent finds its user's skills. */
  skills?: string;
}

export interface AgentSessionConfig extends AgentSessionExtensions {
  sessionId: string;
  cwd?: string;
  model?: string;
  reasoningEffort?: string;
  planning?: boolean;
  /** A new session starts in the adapter's YOLO mode: every tool runs without asking and without a sandbox. Adapters without
   * one ignore it, and so does a read-only session. A resumed session keeps the mode it has. */
  yolo?: boolean;
  /** Applied by adapters with descriptor.sessionHostAccess; others ignore it. */
  hostAccess?: AgentSessionHostAccess;
}

/** Explicit Host permission to initialize a prepared empty handle with its original identity.
 * Omitted means native resume only. Missing history never grants this permission.
 */
export interface AgentSessionResumeOptions {
  initializeEmpty?: boolean;
  /** Applied by adapters with descriptor.sessionHostAccess when they start the session's native runtime. */
  hostAccess?: AgentSessionHostAccess;
}

/** A provider-native history boundary, independent of Host authority and roles. */
export interface AgentNativePrefixTarget { nativeSessionId: string; turnId: string; messageId: string }

/** Complete native prefix creation support. Attachment validity remains on AgentSession. */
export interface AgentNativePrefixCapability {
  readonly createdSessionIdMaxLength: number;
  validate(target: AgentNativePrefixTarget): Promise<void>;
  /** Await retention of the exact original handle before any candidate bootstrap or readback.
   * A checkpoint failure may follow native creation; callers must retain unknown outcomes. */
  create(target: AgentNativePrefixTarget, extensions: AgentSessionExtensions,
    checkpoint: (handle: AgentPersistenceHandle) => Promise<void>): Promise<AgentSession>;
  verify(target: AgentNativePrefixTarget, handle: AgentPersistenceHandle): Promise<void>;
}

/** JS adapters may omit or misdeclare optional support. Never synthesize a partial capability. */
export function resolveAgentNativePrefixCapability(adapter: { readonly nativePrefix?: AgentNativePrefixCapability }): AgentNativePrefixCapability | undefined {
  const capability = adapter.nativePrefix;
  if (!capability || typeof capability !== 'object' || Array.isArray(capability)
    || !Number.isSafeInteger(capability.createdSessionIdMaxLength) || capability.createdSessionIdMaxLength < 1
    || typeof capability.validate !== 'function' || typeof capability.create !== 'function' || typeof capability.verify !== 'function') return undefined;
  return capability;
}

export interface AgentTurnCounter {
  /** A single unambiguous input and its native final answer. Local recovery only. */
  completion?: { input: string; text: string; model?: string };
  id: string;
  tokens: number;
  parts: { input: number; cachedInput: number; cacheCreation: number; output: number };
}

export interface AgentProviderAdapter {
  /** Ordered native terminal counters without opening the runtime. Omit endingAt for the complete history.
   * With endingAt, return that terminal and its immediate predecessor (only one for the proven first turn). Ambiguity yields undefined. */
  readTurnCounters?(nativeSessionId: string, endingAt?: string): Promise<AgentTurnCounter[] | undefined>;
  readonly nativePrefix?: AgentNativePrefixCapability;
  readonly nativeEvidence?: AgentProviderNativeEvidence;
  /** Present only once continuity fixtures prove that live and reread observations share item identities. */
  readonly journal?: import('./item-identity.js').AgentJournalCapability;
  readonly descriptor: AgentProviderDescriptor;

  createSession(config: AgentSessionConfig): Promise<AgentSession>;
  resumeSession(handle: AgentPersistenceHandle, extensions?: AgentSessionExtensions, options?: AgentSessionResumeOptions): Promise<AgentSession>;
  readSessionHistory?(nativeSessionId: string, query: AgentHistoryQuery): Promise<AgentHistoryPage>;
  /**
   * Follows a native session's transcript as it is written, without its runtime: no agent process is started, no thread is resumed,
   * and old history is never read again. The first call (no cursor) starts at the transcript's current end and returns nothing; each
   * later call returns the complete items written since its cursor (`fromStart` without a cursor: since the transcript began, for a session
   * created after the watcher began), in transcript order, with the item identities, source keys, turn
   * ids and content a reread of the resumed session gives for them, and a new cursor. Work and memory are proportional to the bytes
   * written since the cursor, at most `maxBytes` a call (`more` when bytes are left). A transcript that changed in a way an append
   * cannot follow (rewritten, truncated, a branch switch, a compaction) answers `reset` with no observations and a cursor at its end.
   * The Controller's transcript watcher calls it (history-backfill.md); the cursor is opaque, bounded and safe to persist.
   */
  followNativeTimeline?(nativeSessionId: string, options?: { cursor?: string; maxBytes?: number; fromStart?: true }): Promise<AgentNativeTimelineFollow>;
}

/** What `followNativeTimeline` read since its cursor. */
export interface AgentNativeTimelineFollow {
  observations: import('./observation.js').ProviderObservation[];
  cursor: string;
  /** More was written than one call reads: call again at once. */
  more?: true;
  /** The transcript cannot be followed from the cursor; the follow starts again at its current end. */
  reset?: true;
}

export interface AgentMessageOptions {
  /** Immediate input joins active work; next_turn uses the native follow-up queue. */
  delivery?: 'immediate' | 'next_turn';
  /**
   * The client's id of this input, a UUID (its operation id). An adapter whose CLI keeps client ids (`behaviour.input.identity`
   * `echoes_client_id`) sends it as the input's native id and reports it as the user row's `clientMessageId`, so a reread of native history
   * proves whether the input arrived.
   */
  inputId?: string;
  /** Process-local evidence for this invocation, possibly after its receipt was lost.
   * Never serialized or used as operation identity. A queued disposition is not settlement. */
  onAcceptance?: (acceptance: AgentInputAcceptance) => void;
  /** Process-local evidence that queued input was removed before it ran, so it had no effect.
   * Reported only with native proof and never after started or handled acceptance. */
  onWithdrawn?: (withdrawal: AgentInputWithdrawal) => void;
}

export interface AgentInputWithdrawal {
  reason: 'stopped';
}

/** Evidence about this input at acceptance time, never the current session execution state.
 * started: accepted to start a run; queued: accepted into a native queue (not guaranteed to remain there);
 * handled: consumed without starting a run for this input. Independent work may still be active.
 */
export interface AgentInputAcceptance {
  disposition: 'started' | 'queued' | 'handled' | 'unknown';
}

export interface AgentSession {
  readonly nativeEvidence?: AgentSessionNativeEvidence;
  readonly promptEditEvidence?: AgentPromptEditEvidence;
  readonly capabilities: AgentCapabilities;

  /** One ordered stream for this native session attachment. Publish runtime_updated whenever
   * native execution changes, independently of turn results. Recovered callable interactions
   * must be confirmed by the native runtime and emitted live, including during bootstrap.
   * Fence asynchronous native reads and obsolete callbacks before publishing newer state.
   */
  observe(): AsyncIterable<ProviderStreamItem>;
  /** Reads an older, chronological Timeline page without changing live runtime state. */
  readTimelineHistory?(cursor: string): Promise<{ observations: import('./observation.js').ProviderObservation[]; nextCursor?: string }>;
  /** Resolves when input is accepted by the adapter-owned delivery channel, not when a turn completes.
   * RPC providers require a native receipt; streaming providers may accept into their owned input queue.
   * Subsequent normalized observations report execution; resolution alone does not guarantee durable persistence.
   * Return acceptance details only from native evidence. A void result leaves disposition unknown.
   * A rejected operation must throw AgentOperationRejectedError only with proof of no requested effect.
   */
  sendMessage(text: string, options?: AgentMessageOptions): Promise<AgentInputAcceptance | void>;
  sendMessageContent?(parts: readonly AgentInputPart[], options?: AgentMessageOptions): Promise<AgentInputAcceptance | void>;
  respondToInteraction(requestId: string, response: AgentInteractionResponse): Promise<void>;
  steer?(text: string, options?: AgentMessageOptions): Promise<AgentInputAcceptance | void>;
  cancel?(): Promise<void>;
  /**
   * Stops the work the session runs in the background apart from its turn: background commands and tasks, backgrounded subagents (coordination gaps
   * design 1). Answers how many it asked the CLI to stop; an adapter whose CLI has no such work leaves it out.
   */
  stopBackground?(): Promise<{ tasks: number }>;
  setPlanning?(active: boolean): Promise<void>;
  /** Replaces the session's tool namespaces. 'live' adapters may add and remove namespaces; 'creation' adapters
   * may only rebind the executors of namespaces declared when the session started and reject anything else. */
  updateToolNamespaces?(namespaces: readonly AgentSessionToolNamespace[]): Promise<void>;
  /** Deferred has not been submitted and may be retried after native state changes.
   * Pending has been accepted by native code and must not be submitted again.
   * Runtime settings report confirmed native selections in every case. */
  setSessionSetting?(id: string, value: string): Promise<void | { status: 'pending' | 'deferred' }>;
  listCommands?(): Promise<import('./commands.js').AgentCommand[]>;
  executeCommand?(id: string, args: string): Promise<import('./commands.js').AgentCommandResult>;
  /** Sets, pauses, resumes or clears the CLI's own goal on behalf of a program (a bot), not the person; present only where the CLI keeps such a goal. */
  setGoal?(request: import('./observation.js').AgentGoalRequest): Promise<void>;
  readResource?(locator: string): Promise<AgentResourceReadResult>;
  /** Current native execution facts, consistent with live runtime_updated observations.
   * Request a fresh native settings read when supported; unsupported fields retain their last confirmation. */
  runtimeInfo(options?: { refreshSettings?: boolean }): Promise<AgentRuntimeInfo>;
  dispose(): Promise<void>;
}

export type AgentResourceReadResult =
  | { status: 'available'; bytes: Uint8Array; mediaType: string }
  /** `outside_conversation`: a Host file outside every folder of the conversation; `never_shared`: a place never served; `missing`: no file at that path inside a folder of the conversation (`ResourceUnavailableCode`). */
  | { status: 'unavailable'; reason: string; code?: 'outside_conversation' | 'never_shared' | 'missing' };
