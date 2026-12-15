import { RESOURCE_INPUT_CAPABILITIES } from '@orchardworks/agent-provider-sdk';
import { AgentOperationRejectedError, bindAgentSessionToolNamespaces, prepareAgentOperation } from '@orchardworks/agent-provider-sdk';
import {ClaudeNativeProcess, closeWithin} from './native-process.js';
import { claudeMessageContent } from './message-content.js';
import { randomUUID } from 'node:crypto';
import { query, type Options, type ModelInfo, type PermissionMode, type Query, type SDKMessage, type SDKUserMessage, type SessionMessage } from '@anthropic-ai/claude-agent-sdk';
import type { AgentCapabilities, AgentInputAcceptance, AgentInputPart, AgentInteractionResponse, AgentMessageOptions, AgentRuntimeInfo, AgentSession, AgentSessionConfig,
  AgentSessionHostAccess, AgentSessionToolNamespace, AgentStreamEvent, AgentNativeValidityToken, AgentPromptEditEvidence, ProviderItemIdentity, ProviderStreamItem } from '@orchardworks/agent-provider-sdk';
import { IMAGE_INPUT_CAPABILITIES, validateSessionSetting, type AgentSessionSetting } from '@orchardworks/agent-provider-sdk';
import { Channel, deadline, DeadlineError } from './channel.js';
import { ClaudeInteractions } from './interactions.js';
import { ClaudeUsage } from './usage.js';
import { ClaudeImageRegistry } from './images.js';
import { ClaudeEventProjector } from './projector.js';
import { claudeNativeKnown, projectClaudeHistory } from './history-timeline.js';
import { discoverClaudeCommands } from './commands.js';
import { ClaudeGoalTracker, CLAUDE_GOAL_COMMAND } from './goal.js';
import { ClaudeChildren } from './children.js';
import { ClaudeBackgroundTasks } from './background-tasks.js';
import { createClaudeCatalog, type ClaudeCatalog, type ClaudeTimelineMessage } from './catalog.js';
import { claudeToolDeclaration, createClaudeSessionTools, type ClaudeSessionTools } from './session-tools.js';
import { ClaudeNativeEvidence, claudeEmptyHandle } from './native-evidence.js';
import { ClaudeSandboxRefusal } from './sandbox-refusal.js';
import { CLAUDE_ALLOWS_BYPASS_PERMISSIONS, claudeHostSandbox, claudePermissionModeOptions, claudeReadOnlyOptions, claudeSandbox, isResumableClaudePermissionMode, type ResumableClaudePermissionMode } from './permission-modes.js';

/**
 * The Controller's commands a session with Host access runs without asking: those that only read, and its role's commands,
 * which are the tools it runs without asking too.
 */
const SESSION_READ_COMMANDS = ['Bash(agent-remote-controller session read:*)', 'Bash(agent-remote-controller session list:*)', 'Bash(agent-remote-controller session find:*)', 'Bash(agent-remote-controller session ref list)',
  'Bash(agent-remote-controller session inspect:*)', 'Bash(agent-remote-controller host read:*)', 'Bash(agent-remote-controller host list)', 'Bash(agent-remote-controller role:*)'];
export type ClaudeQuery = AsyncIterable<SDKMessage> & Pick<Query, 'initializationResult' | 'setPermissionMode' | 'close' | 'supportedCommands' | 'reloadSkills' | 'supportedModels' | 'setModel'> & Partial<Pick<Query, 'applyFlagSettings' | 'getContextUsage' | 'setMcpServers'>> & {
  /** The pinned SDK implements this control without declaring it on public Query. */
  getSettings?: () => Promise<unknown>;
  /** The pinned SDK forwards cancelQueued without declaring it on public Query; the response lists cancelled input. */
  interrupt(options?: { cancelQueued?: boolean }): Promise<unknown>;
};
/** Native capabilities that make input during a turn observable and stoppable. */
const STEER_CAPABILITIES = ['msg_lifecycle_v1', 'interrupt_cancel_queued_v1'] as const;
/** How many answered inputs a session remembers, so a repeated result for one ends no later turn. */
const OWN_INPUTS_KEPT = 64;
const READ_ONLY_PERMISSIONS = 'This session is read-only; its permissions cannot change.';
export interface ClaudeSessionOptions {
  executable?: string;
  /** Adapter-owned descriptor, only supplied after provider validation. */
  emptyDescriptor?: boolean;
  /** Native history is authoritative for the model after materialization. */
  restoreNativeModel?: boolean;
  restrictedNative?: boolean;
  /** Remembers each session's confirmed permission mode, so a reopened session keeps it. */
  permissionModes?: ClaudePermissionModeStore;
  env?: NodeJS.ProcessEnv;
  requestTimeoutMs?: number;
  onDiagnostic?: (line: string) => void;
  catalog?: ClaudeCatalog;
  onDispose?: () => void;
  query?: (input: { prompt: AsyncIterable<SDKUserMessage>; options: Options }) => ClaudeQuery;
}

export interface ClaudeSessionConfig extends AgentSessionConfig { permissionMode?: PermissionMode }

/** Host-owned storage of the permission mode a session's owner last confirmed. */
export interface ClaudePermissionModeStore {
  read(sessionId: string): Promise<ResumableClaudePermissionMode | undefined>;
  write(sessionId: string, mode: ResumableClaudePermissionMode): Promise<void>;
}

/** Retains the owned runtime when failed startup could not confirm native shutdown. */
export class ClaudeShutdownError extends Error {
  constructor(readonly session: ClaudeAgentSession, cause: unknown) {
    super('Claude native shutdown is unconfirmed.', {cause});
  }
}

/** Each part of a shutdown, the wait for the process to exit by itself, and the time SIGTERM gets before SIGKILL. */
const SHUTDOWN_STEP_MS = 5000, PROCESS_EXIT_MS = 10000, PROCESS_GRACE_MS = 3000;

export class ClaudeAgentSession implements AgentSession {
  readonly nativeEvidence: ClaudeNativeEvidence;
  /** Prompt edits branch from the native transcript, so readiness is the session's own quiescence. */
  readonly promptEditEvidence: AgentPromptEditEvidence = Object.freeze({
    version: 1 as const,
    inspectReadiness: () => this.nativeEvidence.inspectReadiness(),
    captureValidity: () => this.nativeEvidence.captureValidity(),
    isCurrent: (token: AgentNativeValidityToken) => this.nativeEvidence.isCurrent(token),
  });
  private acceptance?: AgentMessageOptions['onAcceptance'];
  readonly capabilities: AgentCapabilities = { resourceInput: RESOURCE_INPUT_CAPABILITIES, imageInput: IMAGE_INPUT_CAPABILITIES, history: true, sendMessage: true, steer: true, cancel: true, readResource: true,
    planning: true, commands: true, sessionSettings: true, interactions: { question: true, toolApproval: true, planApproval: true } };
  private readonly input = new Channel<SDKUserMessage>();
  /** Input submitted during an active turn. The native runtime folds it into that turn or runs it next, as its command lifecycle reports. */
  private readonly steering = new Map<string, { message: SDKUserMessage & { uuid: ReturnType<typeof randomUUID> }; started: boolean;
    onAcceptance?: AgentMessageOptions['onAcceptance']; onWithdrawn?: AgentMessageOptions['onWithdrawn'] }>();
  /** Reported by native initialization with the first turn; unknown until then. */
  private nativeCapabilities?: ReadonlySet<string>;
  private readonly output = new Channel<ProviderStreamItem>();
  private readonly projector: ClaudeEventProjector;
  private readonly images: ClaudeImageRegistry;
  private readonly history: ProviderStreamItem[];
  private readonly children: ClaudeChildren;
  /** What Claude Code runs beside its turns: background commands, monitors, workflows and scheduled wake-ups. */
  private readonly background = new ClaudeBackgroundTasks(() => this.runtimeUpdated());
  private readonly interactions: ClaudeInteractions;
  private readonly sourceId = randomUUID();
  private readonly usage = new ClaudeUsage();
  private readonly resultIds = new Set<string>();
  /**
   * The inputs of ours whose turn a result already ended (newest last, at most `OWN_INPUTS_KEPT`). Claude Code ends each turn with one result naming the
   * input that started it: ours, input steered into it, or input it queued itself (the notification of a background command the earlier process left,
   * which a resumed process runs before or with ours). A result for an input of ours ends the running turn once; a second one for it ends none.
   */
  private readonly answered: string[] = [];
  /** The running turn began with the word that a background task finished, and Claude Code has not answered in it yet: its `idle` ends it (`adoptNativeTurn`). */
  private wakeUnanswered = false;
  /** The input that started the running turn is still in Claude Code's queue behind input it runs first: a result now ends that input's turn, not ours. */
  private turnQueued = false;
  /** Told when our turn's input is removed from the native queue before it ran. */
  private turnWithdrawn: AgentMessageOptions['onWithdrawn'];
  private readonly timeout: number;
  private sequence = 0;
  /** When this process last wrote to the native session. */
  private lastWriteAt = Date.now();
  /**
   * The conversation records of the transcript this process holds, newest last: those it read when it loaded and those it wrote since.
   * A reread that holds another record, or ends elsewhere, shows that something else wrote to the transcript (`nativeState`).
   */
  private readonly records: string[];
  private readonly recordSet: Set<string>;
  /** The ids of the background tasks Claude Code runs now, not counting its own housekeeping (ambient) ones: its level `background_tasks_changed`. */
  private backgroundIds: string[] = [];
  /**
   * The plan's usage limit as Claude Code reports it: a `rate_limit_event` whose status is `rejected` stops turns until `resetsAt`, which
   * Claude Code gives in seconds since the epoch (Agent SDK 0.3.247 `SDKRateLimitInfo`; the CLI compares `resetsAt*1000` with its clock).
   */
  private usageLimit: { resetsAt?: number } | undefined;
  /** The session's `/goal`, read from the transcript Claude Code keeps. */
  private readonly goals: ClaudeGoalTracker;
  /** The session has a goal or the person has sent a `/goal` command, so the transcript is worth reading again as the turn goes. */
  private goalInPlay = false;
  private status: AgentRuntimeInfo['status'] = 'starting';
  private turnId: ReturnType<typeof randomUUID> | undefined;
  private cancelRequested = false;
  private planning = false;
  private permissionMode: PermissionMode = 'default';
  private resumePermissionMode: ResumableClaudePermissionMode = 'default';
  /** The mode the permission store holds for this session, and its pending writes in order. */
  /** The mode last written to the Host's store by this session; none until the opened session records its starting mode. */
  private storedPermissionMode?: ResumableClaudePermissionMode;
  private permissionModeWrites = Promise.resolve();
  /** The sandbox flag setting the native process applies, as JSON; YOLO lifts it. */
  private sandbox = 'null';
  /** Kept apart from the configuration, which persists in handles, because it carries a credential. */
  private hostAccess?: AgentSessionHostAccess;
  private models: ModelInfo[] = [];
  private appliedEffort: string | null | undefined;
  private settingsRevision = 0;
  private nativeModelConfirmed: boolean;
  private inputDispatched: boolean;
  private changingSetting = false;
  private preparingMessage = false;
  private observing = false;
  private disposed = false;
  private failure: Error | undefined;
  private native!: ClaudeQuery;
  private hostTools?: ClaudeSessionTools;
  /** One MCP server per tool namespace, named after it; Claude names their tools mcp__<namespace>__<tool>. */
  private namespaceServers = new Map<string, ClaudeSessionTools>();
  private namespaceUpdates = Promise.resolve();
  private get readOnly(): boolean { return this.config.access === 'read_only'; }
  private readonly process: ClaudeNativeProcess;
  private closing?: Promise<void>;
  private readonly sandboxRefusal = new ClaudeSandboxRefusal();
  private pump!: Promise<void>;

  private constructor(private readonly config: ClaudeSessionConfig, private readonly options: ClaudeSessionOptions,
    messages: ClaudeTimelineMessage[]) {
    this.inputDispatched = messages.some(message => message.type === 'user');
    this.records = messages.map(message => message.uuid);
    this.recordSet = new Set(this.records);
    this.nativeModelConfirmed = !options.restoreNativeModel;
    // The Agent SDK reads the standard error only of a process it spawns itself; this one is read here.
    this.process = new ClaudeNativeProcess(line => { this.sandboxRefusal.note(line); options.onDiagnostic?.(line); });
    this.goals = new ClaudeGoalTracker(config.sessionId, { ...process.env, ...options.env });
    this.timeout = options.requestTimeoutMs ?? 15_000;
    if (!Number.isFinite(this.timeout) || this.timeout <= 0) throw new Error('Claude request timeout must be positive.');
    // A read-only session never plans and keeps the mode its read-only options set.
    if (this.readOnly) this.capabilities = { ...this.capabilities, planning: false, interactions: { ...this.capabilities.interactions, planApproval: false } };
    this.planning = !this.readOnly && (config.planning ?? false);
    // The owner's last confirmed mode is kept on restricted Hosts too; YOLO there also lifts the sandbox.
    this.resumePermissionMode = this.readOnly ? 'dontAsk' : isResumableClaudePermissionMode(config.permissionMode) ? config.permissionMode : config.yolo ? 'bypassPermissions' : 'default';
    this.permissionMode = this.planning ? 'plan' : this.resumePermissionMode;
    this.images = new ClaudeImageRegistry(config.sessionId);
    this.projector = new ClaudeEventProjector(config.sessionId, 'live', this.images);
    this.history = projectClaudeHistory(config.sessionId, messages, this.images, options.onDiagnostic);
    this.children = new ClaudeChildren(config.sessionId, config.cwd,
      options.catalog ?? createClaudeCatalog(options.env ?? {}, this.timeout), () => this.runtimeUpdated(),
      ended => this.interactions.withdraw(request => request.agentId === ended.agentId || ended.toolCalls.has(request.toolCallId), 'The subagent that asked has ended.'));
    this.nativeEvidence = new ClaudeNativeEvidence({ id: config.sessionId, cwd: config.cwd ?? process.cwd(), options,
      open: () => !this.disposed && !this.failure, mutable: () => this.nativeModelConfirmed && !this.changingSetting && !this.preparingMessage,
      counts: () => ({ pendingInteractions: this.interactions?.size ?? 0, activeChildren: this.children.descriptors().filter(child => child.status === 'running' || child.status === 'waiting').length, pendingInput: this.inputPending() }),
      selections: () => ({ model: this.config.model ?? 'default', reasoningEffort: this.appliedEffort === undefined ? this.config.reasoningEffort ?? 'default' : this.appliedEffort ?? 'default',
        ...(this.config.systemPrompt !== undefined ? { system: this.config.systemPrompt } : {}),
        providerOptions: JSON.stringify({ permissionMode: this.permissionMode, planning: this.planning, ...(this.config.instructions ? { instructions: this.config.instructions } : {}) }) }),
      messages: () => (options.catalog ?? createClaudeCatalog(options.env ?? {}, this.timeout)).messages(config.sessionId),
      dispatch: (text, inputId) => {
        this.assertMessageReady({});
        if (this.turnId || this.steering.size) throw new AgentOperationRejectedError('operation_rejected', 'Claude already has an active turn.');
        this.dispatchMessage(text, inputId);
      },
    });
    this.interactions = new ClaudeInteractions((event, itemIdentity) => {
      this.emit(event, itemIdentity);
      this.status = this.interactions.size ? 'waiting' : this.turnId ? 'running' : 'idle';
      this.runtimeUpdated();
    }, async () => {
      if (this.changingSetting) throw new AgentOperationRejectedError('operation_rejected', 'Claude already has a setting change in progress.');
      this.changingSetting = true;
      try {
        await this.updatePermissionMode(this.resumePermissionMode);
        this.runtimeUpdated();
      } finally { this.changingSetting = false; if (!this.disposed && !this.failure) this.runtimeUpdated(); }
    });
  }

  static async open({ hostAccess, ...config }: ClaudeSessionConfig, options: ClaudeSessionOptions = {}, messages: ClaudeTimelineMessage[] = [], resume = false): Promise<ClaudeAgentSession> {
    if (config.reasoningEffort && !['low', 'medium', 'high', 'xhigh', 'max'].includes(config.reasoningEffort)) throw new Error('Unsupported Claude reasoning effort.');
    const session = new ClaudeAgentSession(config, options, messages);
    session.hostAccess = hostAccess;
    try {
      if (config.tools?.length) session.hostTools = createClaudeSessionTools(config.tools, () => session.requireOpen());
      for (const namespace of bindAgentSessionToolNamespaces(config.toolNamespaces, () => session.requireOpen())) {
        session.namespaceServers.set(namespace.name, createClaudeSessionTools(namespace.tools, () => session.requireOpen(), namespace.name));
      }
      const servers = session.mcpServers(), allow = session.hostToolRules(session.namespaceServers.keys());
      if (resume) await session.children.restore();
      const readOnly = session.readOnly ? claudeReadOnlyOptions(config.cwd ?? process.cwd()) : undefined;
      const sandbox = claudeHostSandbox(readOnly?.sandbox ?? claudeSandbox(session.permissionMode, !!options.restrictedNative), hostAccess?.unixSockets ?? []);
      session.sandbox = JSON.stringify(sandbox);
      session.native = (options.query ?? query)({ prompt: session.input, options: {
        ...(resume ? { resume: config.sessionId } : { sessionId: config.sessionId }), cwd: config.cwd,
        model: config.model, ...(config.reasoningEffort ? { effort: config.reasoningEffort as Options['effort'] } : {}),
        // Stop hooks run only after a turn that ended normally; the session state event also ends a failed or interrupted one.
        pathToClaudeCodeExecutable: options.executable ?? 'claude', env: { ...process.env, ...options.env, ...hostAccess?.environment, CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1' },
        includePartialMessages: true, forwardSubagentText: true, persistSession: true, settingSources: ['user', 'project', 'local'],
        systemPrompt: config.systemPrompt !== undefined ? [config.systemPrompt, config.instructions].filter(value => value !== undefined && value !== '').join('\n\n')
          : { type: 'preset', preset: 'claude_code', ...(config.instructions ? { append: config.instructions } : {}) },
        ...(Object.keys(servers).length ? { mcpServers: servers } : {}),
        ...(allow.length ? { settings: { permissions: { allow } } } : {}),
        ...(hostAccess?.skills ? { plugins: [{ type: 'local' as const, path: hostAccess.skills, skipMcpDiscovery: true }] } : {}),
        permissionMode: session.permissionMode, allowDangerouslySkipPermissions: CLAUDE_ALLOWS_BYPASS_PERMISSIONS, canUseTool: session.interactions.request,
        hooks: { Stop: [{ hooks: [async input => { if (input.hook_event_name === 'Stop') { session.nativeEvidence.noteStop(input); if (!input.agent_id && input.session_id === config.sessionId && Array.isArray(input.session_crons)) session.background.noteCrons(input.session_crons); } return {}; }] }] },
        spawnClaudeCodeProcess: session.process.spawn,
        ...readOnly,
        ...(sandbox ? { sandbox } : {}),
      } });
      session.pump = session.consume();
      const initialized = await deadline(session.native.initializationResult(), session.timeout, 'Claude initialization');
      session.models = initialized.models ?? [];
      if (session.native.applyFlagSettings && session.native.getSettings) {
        try { await session.readNativeSettings(false, options.restoreNativeModel); }
        catch { session.appliedEffort = undefined; }
      }
      if (session.failure) throw session.failure;
      session.status = 'idle';
      session.nativeEvidence.initialize();
      // The starting mode may come from a new session's YOLO request or a handle; the store keeps it for a cold resume.
      session.rememberPermissionMode();
      session.goalInPlay = await session.goals.refresh();
      session.runtimeUpdated();
      if (resume) void session.reportContext();
      return session;
    } catch (error) {
      try { await session.dispose(); } catch (shutdownError) { throw new ClaudeShutdownError(session, shutdownError); }
      throw session.sandboxRefusal.error() ?? error;
    }
  }

  /**
   * A reopened conversation reports how full its context is before the next turn, so the owner can tell whether
   * to compact here or edit an earlier prompt first. Best effort: an older runtime or a slow count leaves it unreported.
   */
  private async reportContext(): Promise<void> {
    if (!this.native.getContextUsage) return;
    try {
      const usage = await deadline(this.native.getContextUsage(), this.timeout, 'Claude context usage');
      if (this.disposed || this.failure || this.turnId || !Number.isSafeInteger(usage.totalTokens) || !Number.isSafeInteger(usage.rawMaxTokens)
        || usage.totalTokens < 0 || usage.rawMaxTokens <= 0) return;
      this.emit({ type: 'usage_updated', provider: 'claude', usage: { contextScope: 'current', contextWindowUsedTokens: usage.totalTokens, contextWindowMaxTokens: usage.rawMaxTokens } });
    } catch { /* Context usage is informational. */ }
  }

  async *observe(): AsyncIterable<ProviderStreamItem> {
    if (this.observing) throw new Error('Claude session already has an observer.');
    this.observing = true;
    yield* this.history;
    yield { type: 'history_boundary' };
    yield* this.output;
  }

  async sendMessage(text: string, options: AgentMessageOptions = {}): Promise<void> {
    this.assertMessageReady(options);
    if (!text.trim()) throw new AgentOperationRejectedError('operation_rejected', 'Claude message cannot be empty.');
    if (/^\s*\/goal(\s|$)/.test(text)) this.goalInPlay = true;
    if (this.inputPending()) this.steerMessage(text, options);
    else this.dispatchMessage(text, inputUuid(options), options);
  }

  async steer(text: string, options: AgentMessageOptions = {}): Promise<void> {
    this.assertMessageReady(options);
    if (!this.turnId) throw new AgentOperationRejectedError('operation_rejected', 'Claude has no active turn.');
    if (!text.trim()) throw new AgentOperationRejectedError('operation_rejected', 'Claude message cannot be empty.');
    this.steerMessage(text, options);
  }

  async sendMessageContent(parts: readonly AgentInputPart[], options: AgentMessageOptions = {}): Promise<void> {
    this.assertMessageReady(options);
    if (!parts.some(part => part.type !== 'text' || part.text.trim())) throw new AgentOperationRejectedError('operation_rejected', 'Claude message cannot be empty.');
    const snapshot = parts.map(part => ({ ...part }));
    this.preparingMessage = true;
    try {
      const content = await prepareAgentOperation(() => claudeMessageContent(snapshot));
      this.requireOpen();
      if (this.inputPending()) this.steerMessage(content, options);
      else this.dispatchMessage(content, inputUuid(options), options);
    } finally { this.preparingMessage = false; if (!this.disposed && !this.failure) this.runtimeUpdated(); }
  }

  private assertMessageReady(options: AgentMessageOptions): void {
    this.requireOpen();
    if (options.delivery === 'next_turn') throw new AgentOperationRejectedError('operation_rejected', 'Claude queued delivery is not supported.');
    if (this.changingSetting || this.preparingMessage) throw new AgentOperationRejectedError('operation_rejected', 'Claude already has a setting change or message submission in progress.');
  }

  private dispatchMessage(content: SDKUserMessage['message']['content'], turnId = randomUUID(), options: AgentMessageOptions = {}): void {
    this.lastWriteAt = Date.now();
    this.noteRecord(turnId);
    const message = { type: 'user' as const, uuid: turnId, session_id: this.config.sessionId,
      parent_tool_use_id: null, message: { role: 'user' as const, content } };
    this.input.push(message);
    this.acceptance = options.onAcceptance;
    this.turnWithdrawn = options.onWithdrawn;
    this.beginTurn(message);
  }

  /**
   * Our turn's input was removed from Claude Code's queue before it ran (a stop while the CLI still ran a turn of its own, as just after a
   * resume): no result will ever name it, so the turn ends canceled here and the input is reported withdrawn. A later result for it ends nothing.
   */
  private cancelQueuedTurn(): void {
    const turnId = this.turnId!, withdrawn = this.turnWithdrawn;
    this.noteAnswered(turnId);
    // Input removed from the native queue is never written to the transcript.
    if (this.recordSet.delete(turnId)) this.records.splice(this.records.lastIndexOf(turnId), 1);
    this.children.finishTurn();
    this.interactions.cancelAll();
    this.finishOpenItems();
    this.emit({ type: 'turn_canceled', provider: 'claude', reason: 'Interrupted by the user.' });
    this.turnId = undefined;
    this.turnQueued = false;
    this.turnWithdrawn = undefined;
    this.cancelRequested = false;
    this.status = 'idle';
    this.runtimeUpdated();
    try { withdrawn?.({ reason: 'stopped' }); } catch { /* Observers cannot fail the native runtime. */ }
  }

  /** Whether a result ends no turn here: it repeats the end of an input of ours already answered, or ends a turn Claude Code ran before ours started. */
  private endsNoTurn(userMessageUuid: string | undefined): boolean {
    if (userMessageUuid && this.answered.includes(userMessageUuid)) return true;
    return this.turnQueued && userMessageUuid !== this.turnId;
  }
  private noteAnswered(userMessageUuid: string | undefined): void {
    if (!userMessageUuid) return;
    this.answered.push(userMessageUuid);
    if (this.answered.length > OWN_INPUTS_KEPT) this.answered.splice(0, this.answered.length - OWN_INPUTS_KEPT);
  }

  private beginTurn(message: SDKUserMessage & { uuid: ReturnType<typeof randomUUID> }): void {
    this.turnId = message.uuid;
    this.turnQueued = false;
    // A new turn asks the model again; the limit stands only if Claude Code reports it again.
    this.usageLimit = undefined;
    this.inputDispatched = true;
    this.nativeEvidence.noteDispatch(message.uuid);
    this.usage.startTurn();
    this.status = 'running';
    this.cancelRequested = false;
    this.emit({ type: 'turn_started', provider: 'claude', turnId: message.uuid });
    for (const observation of this.projector.project(message)) this.output.push({ ...observation, event: this.withTurn(observation.event) });
    this.runtimeUpdated();
  }

  /**
   * A turn Claude Code starts itself while none of ours runs: it wakes the session when a background command or task finishes (a user row the stream never
   * shows) or a session cron fires. Its first main-thread reply (or its result, when it gives nothing else) opens a turn here, which its result closes, so
   * it is reported like any other turn and a sub-session's answer written after its background work reaches its bot (coordination gaps design 5).
   */
  private adoptNativeTurn(message: SDKMessage): void {
    if ('parent_tool_use_id' in message && message.parent_tool_use_id) return;
    const replies = message.type === 'assistant' && message.message.model !== '<synthetic>' || message.type === 'stream_event' && (message.event.type as string) !== 'ping';
    const resultOnly = message.type === 'result' && !message.user_message_uuid && !this.resultIds.has(message.uuid);
    if (replies || message.type === 'result') this.wakeUnanswered = false;
    if (this.turnId || this.steering.size || this.disposed || this.failure) return;
    // The word that a background task finished is where Claude Code's turn reporting it begins: from it to the report's result the session works,
    // so one job reads finished once, after its report (N24), never between its end and the report.
    const woken = this.background.reportsEnd(message as Record<string, any>);
    if (!replies && !resultOnly && !woken) return;
    this.wakeUnanswered = woken;
    this.turnId = randomUUID();
    this.turnQueued = false;
    this.usageLimit = undefined;
    this.usage.startTurn();
    this.status = 'running';
    this.cancelRequested = false;
    this.emit({ type: 'turn_started', provider: 'claude', turnId: this.turnId });
    this.runtimeUpdated();
  }

  /** A turn is running or steered input has not yet started, so new input must follow it through the native queue. */
  private inputPending(): boolean {
    return Boolean(this.turnId) || [...this.steering.values()].some(steered => !steered.started);
  }

  /** Native streaming input accepts a message mid-turn; acceptance follows its command lifecycle. */
  private steerMessage(content: SDKUserMessage['message']['content'], options: AgentMessageOptions): void {
    if (this.nativeCapabilities && STEER_CAPABILITIES.some(capability => !this.nativeCapabilities!.has(capability))) {
      throw new AgentOperationRejectedError('operation_rejected', 'This Claude Code version cannot accept input while a turn is running. Wait for the turn to finish or update Claude Code.');
    }
    const message = { type: 'user' as const, uuid: inputUuid(options), session_id: this.config.sessionId,
      parent_tool_use_id: null, message: { role: 'user' as const, content } };
    this.steering.set(message.uuid, { message, started: false, onAcceptance: options.onAcceptance, onWithdrawn: options.onWithdrawn });
    this.noteRecord(message.uuid);
    this.input.push(message);
  }

  /** A record this process wrote to the transcript, or will: its uuid is the transcript's. */
  private noteRecord(uuid: string): void {
    if (this.recordSet.has(uuid)) return;
    this.recordSet.add(uuid);
    this.records.push(uuid);
  }

  private noteCommandLifecycle(commandUuid: string, state: string): void {
    // The input that started our turn waits in Claude Code's queue behind input it queued itself, until it starts.
    if (commandUuid === this.turnId && !this.steering.has(commandUuid)) {
      if (state === 'queued') this.turnQueued = true;
      else if (state === 'started') { this.turnQueued = false; this.turnWithdrawn = undefined; }
      else if (state === 'cancelled' && this.turnQueued) { this.cancelQueuedTurn(); return; }
    }
    const steered = this.steering.get(commandUuid);
    if (!steered) return;
    if (state === 'queued') this.acceptSteered(steered, 'queued');
    else if (state === 'started' && !steered.started) {
      // A command that starts while the turn is still active was folded into it; otherwise it runs as the next turn.
      if (this.turnId) {
        steered.started = true;
        for (const observation of this.projector.project(steered.message)) this.output.push({ ...observation, event: this.withTurn(observation.event) });
        this.acceptSteered(steered, 'handled');
      } else this.startSteeredTurn(steered);
    } else if (state === 'cancelled') this.withdrawSteered(commandUuid);
    else if (state === 'completed') this.steering.delete(commandUuid);
  }

  /** Input removed from the native queue before it ran keeps its text visible, marked as never sent. */
  private withdrawSteered(commandUuid: string): void {
    const steered = this.steering.get(commandUuid);
    if (!steered) return;
    this.steering.delete(commandUuid);
    if (steered.started) return;
    // Input removed from the native queue is never written to the transcript.
    if (this.recordSet.delete(commandUuid)) this.records.splice(this.records.lastIndexOf(commandUuid), 1);
    for (const observation of this.projector.project(steered.message)) {
      const event = observation.event.type === 'timeline' && observation.event.item.type === 'user_message'
        ? { ...observation.event, item: { ...observation.event.item, withdrawn: { reason: 'stopped' as const } } } : observation.event;
      this.output.push({ ...observation, event: this.withTurn(event) });
    }
    try { steered.onWithdrawn?.({ reason: 'stopped' }); } catch { /* Observers cannot fail the native runtime. */ }
  }

  private startSteeredTurn(steered: NonNullable<ReturnType<typeof this.steering.get>>): void {
    steered.started = true;
    this.beginTurn(steered.message);
    this.acceptSteered(steered, 'started');
  }

  private acceptSteered(steered: NonNullable<ReturnType<typeof this.steering.get>>, disposition: AgentInputAcceptance['disposition']): void {
    try { steered.onAcceptance?.({ disposition }); } catch { /* Observers cannot fail the native runtime. */ }
  }

  async respondToInteraction(requestId: string, response: AgentInteractionResponse): Promise<void> {
    this.requireOpen(); await this.interactions.respond(requestId, response);
  }

  async listCommands() {
    this.requireOpen();
    const commands = await deadline(discoverClaudeCommands(this.native), this.timeout, 'Claude command discovery');
    this.requireOpen();
    return commands;
  }

  async executeCommand(id: string, args: string) {
    this.requireOpen();
    // A goal's own commands act on the goal a running turn works toward, so they go to the native queue while it runs.
    if ((this.turnId && id !== CLAUDE_GOAL_COMMAND) || this.changingSetting || this.preparingMessage) throw new AgentOperationRejectedError('operation_rejected', 'Claude commands require an idle session.');
    this.changingSetting = true;
    try {
      const command = (await prepareAgentOperation(() => this.listCommands())).find((entry) => entry.id === id);
      if (!command) throw new AgentOperationRejectedError('operation_rejected', 'Claude command is unavailable in this session.');
      this.changingSetting = false;
      // Typed in the composer, `/goal <condition>` arrives with the space after the command in its argument.
      const text = id === CLAUDE_GOAL_COMMAND ? args.trim() : args;
      await this.sendMessage(`/${command.name}${text ? ` ${text}` : ''}`);
      return {};
    } finally { this.changingSetting = false; if (!this.disposed && !this.failure) this.runtimeUpdated(); }
  }

  /** Stops every background task Claude Code runs for this session (a background command, a backgrounded subagent, a monitor), by its id. */
  async stopBackground(): Promise<{ tasks: number }> {
    this.requireOpen();
    const ids = [...this.backgroundIds];
    const stop = (this.native as { stopTask?: (id: string) => Promise<void> }).stopTask;
    if (!stop) return { tasks: 0 };
    let stopped = 0;
    for (const id of ids) { try { await deadline(stop.call(this.native, id), this.timeout, 'Claude stop task'); stopped++; } catch { /* A task that ended meanwhile is not stopped again. */ } }
    return { tasks: stopped };
  }

  /** Stop ends the running turn and removes input still waiting in the native queue. */
  async cancel(): Promise<void> {
    this.requireOpen();
    if (!this.inputPending()) return;
    if (this.turnId) this.cancelRequested = true;
    this.interactions.cancelAll();
    let response: unknown;
    try { response = await deadline(this.native.interrupt({ cancelQueued: true }), this.timeout, 'Claude interrupt'); }
    catch (error) { this.fail(error); this.native.close(); throw error; }
    // The receipt lists cancelled input even when its lifecycle notification has not arrived yet.
    const cancelled = response && typeof response === 'object' && 'cancelled' in response && Array.isArray(response.cancelled) ? response.cancelled : [];
    for (const uuid of cancelled) if (typeof uuid === 'string') { if (uuid === this.turnId && this.turnQueued) this.cancelQueuedTurn(); else this.withdrawSteered(uuid); }
  }

  async setSessionSetting(id: string, value: string): Promise<void | { status: 'deferred' }> {
    this.requireOpen();
    if (this.readOnly && id === 'permissions') throw new AgentOperationRejectedError('operation_rejected', READ_ONLY_PERMISSIONS);
    if (this.changingSetting || this.preparingMessage) return { status: 'deferred' };
    this.changingSetting = true;
    try {
      if (id === 'model' || id === 'reasoning_effort') this.models = await prepareAgentOperation(() => deadline(this.native.supportedModels(), this.timeout, 'Claude model discovery'));
      this.requireOpen();
      validateSessionSetting(this.settings(), id, value);
      if (id === 'model') {
        await this.updateNative(this.native.setModel(value), 'Claude model update');
        if (this.disposed) throw new Error('Claude closed before model confirmation.');
        this.settingsRevision++;
        this.config.model = value;
        if (this.appliedEffort !== undefined) {
          try { await this.readNativeSettings(); }
          catch { this.appliedEffort = undefined; }
        }
      } else if (id === 'reasoning_effort') {
        await this.updateNative(this.native.applyFlagSettings!({ effortLevel: value === 'default' ? null : value as Options['effort'] }), 'Claude effort update');
        if (this.disposed) throw new Error('Claude closed before effort confirmation.');
        this.settingsRevision++;
        await this.readNativeSettings();
        if (value === 'default' || this.appliedEffort === null) delete this.config.reasoningEffort;
        else this.config.reasoningEffort = this.appliedEffort;
        this.runtimeUpdated();
        if (value !== 'default' && value !== this.appliedEffort) throw new AgentOperationRejectedError('operation_rejected', `Claude applied ${this.appliedEffort ?? 'no effort parameter'} instead of requested effort ${value}.`);
      } else await this.updatePermissionMode(value as PermissionMode);
      this.runtimeUpdated();
    } finally { this.changingSetting = false; if (!this.disposed && !this.failure) this.runtimeUpdated(); }
  }

  async setPlanning(active: boolean): Promise<void> {
    this.requireOpen();
    if (this.readOnly) throw new AgentOperationRejectedError('operation_rejected', READ_ONLY_PERMISSIONS);
    if (this.inputPending() || this.changingSetting || this.preparingMessage) throw new AgentOperationRejectedError('operation_rejected', 'Claude planning can only change while idle.');
    this.changingSetting = true;
    try {
      await this.updatePermissionMode(active ? 'plan' : this.resumePermissionMode);
      this.runtimeUpdated();
    } finally { this.changingSetting = false; if (!this.disposed && !this.failure) this.runtimeUpdated(); }
  }

  /** The sandbox is lifted only after YOLO is confirmed and restored before any other mode applies. */
  private async updatePermissionMode(mode: PermissionMode): Promise<void> {
    if (this.readOnly) throw new AgentOperationRejectedError('operation_rejected', READ_ONLY_PERMISSIONS);
    if (mode !== 'bypassPermissions') await this.applySandbox(mode);
    await this.updateNative(this.native.setPermissionMode(mode), 'Claude permission update');
    if (this.disposed) throw new Error('Claude closed before permission confirmation.');
    this.confirmPermissionMode(mode);
    if (mode === 'bypassPermissions') await this.applySandbox(mode);
  }
  private async applySandbox(mode: PermissionMode): Promise<void> {
    const sandbox = claudeHostSandbox(claudeSandbox(mode, !!this.options.restrictedNative), this.hostAccess?.unixSockets ?? []), applied = JSON.stringify(sandbox);
    if (applied === this.sandbox) return;
    if (!this.native.applyFlagSettings) {
      // Without a Host sandbox, the user's own settings keep governing a native process that cannot change it.
      if (!this.options.restrictedNative) return;
      throw new AgentOperationRejectedError('operation_rejected', 'This Claude Code version cannot change its sandbox during a session. Update Claude Code.');
    }
    await this.updateNative(this.native.applyFlagSettings({ sandbox }), 'Claude sandbox update');
    if (this.disposed) throw new Error('Claude closed before sandbox confirmation.');
    this.sandbox = applied;
  }
  private async updateNative<T>(operation: Promise<T>, label: string): Promise<T> {
    try { return await deadline(operation, this.timeout, label); }
    catch (error) { if (error instanceof DeadlineError) this.fail(error); throw error; }
  }

  /** Tool namespaces change on the running native process; updates apply in order. */
  updateToolNamespaces(namespaces: readonly AgentSessionToolNamespace[]): Promise<void> {
    const update = this.namespaceUpdates.then(() => this.applyToolNamespaces(namespaces));
    this.namespaceUpdates = update.catch(() => {});
    return update;
  }
  private async applyToolNamespaces(namespaces: readonly AgentSessionToolNamespace[]): Promise<void> {
    this.requireOpen();
    const bound = bindAgentSessionToolNamespaces(namespaces, () => this.requireOpen());
    if (!this.native.setMcpServers || !this.native.applyFlagSettings) {
      throw new AgentOperationRejectedError('operation_rejected', 'This Claude Code version cannot change tools during a session. Update Claude Code.');
    }
    const current = this.namespaceServers, next = new Map<string, ClaudeSessionTools>();
    for (const namespace of bound) {
      const existing = current.get(namespace.name);
      if (existing?.declaration === claudeToolDeclaration(namespace.tools)) { existing.rebind(namespace.tools); next.set(namespace.name, existing); }
      else next.set(namespace.name, createClaudeSessionTools(namespace.tools, () => this.requireOpen(), namespace.name));
    }
    // Host tools run without asking, so their rules are in place before Claude can offer them.
    await this.updateNative(this.native.applyFlagSettings({ permissions: { allow: this.hostToolRules(new Set([...current.keys(), ...next.keys()])) } }), 'Claude tool permission update');
    // Claude keeps a connected server by name, so a server whose declaration changed is removed before it returns.
    const kept = new Map([...current].filter(([name, tools]) => next.get(name) === tools));
    if (kept.size !== current.size) await this.updateNative(this.native.setMcpServers(this.mcpServers(kept)), 'Claude tool update');
    const result = await this.updateNative(this.native.setMcpServers(this.mcpServers(next)), 'Claude tool update');
    for (const [name, tools] of current) if (next.get(name) !== tools) await tools.server.instance.close();
    const failed = Object.entries(result.errors ?? {});
    for (const [name] of failed) { await next.get(name)?.server.instance.close(); next.delete(name); }
    this.namespaceServers = next;
    await this.updateNative(this.native.applyFlagSettings({ permissions: { allow: this.hostToolRules(next.keys()) } }), 'Claude tool permission update');
    if (failed.length) throw new Error(`Claude could not add tool namespace ${failed[0]![0]}: ${failed[0]![1]}`);
  }
  private mcpServers(namespaces: ReadonlyMap<string, ClaudeSessionTools> = this.namespaceServers) {
    return { ...(this.hostTools ? { agent_host: this.hostTools.server } : {}), ...Object.fromEntries([...namespaces].map(([name, tools]) => [name, tools.server])) };
  }
  /**
   * Namespace tools belong to the Host, which governs what they do. A read-only session cannot ask, so its Host tools are allowed too.
   * A session the Host gave access reads sessions through the Controller's session commands, which only read.
   */
  private hostToolRules(namespaces: Iterable<string>): string[] {
    return [...(this.readOnly && this.hostTools ? ['mcp__agent_host'] : []), ...[...namespaces].map(name => `mcp__${name}`),
      ...(this.hostAccess ? SESSION_READ_COMMANDS : [])];
  }
  private confirmPermissionMode(mode: PermissionMode): void {
    this.settingsRevision++;
    this.permissionMode = mode;
    this.planning = mode === 'plan';
    if (!this.planning) this.resumePermissionMode = isResumableClaudePermissionMode(mode) ? mode : 'default';
    this.rememberPermissionMode();
  }
  private rememberPermissionMode(): void {
    const store = this.options.permissionModes, mode = this.resumePermissionMode;
    // A read-only session's mode belongs to its access, not to its owner's last choice.
    if (!store || this.readOnly || mode === this.storedPermissionMode) return;
    this.storedPermissionMode = mode;
    this.permissionModeWrites = this.permissionModeWrites.then(() => store.write(this.config.sessionId, mode)).catch(() => {
      this.options.onDiagnostic?.('Claude permission mode could not be saved; a reopened session may start in its previous mode.');
    });
  }
  private async readNativeSettings(refreshModel = false, restoreModel = false): Promise<void> {
    const revision = this.settingsRevision;
    try {
      const response = await deadline(this.native.getSettings!(), this.timeout, 'Claude applied effort readback');
      if (this.disposed || revision !== this.settingsRevision) return;
      const applied = (response as { applied?: { model?: unknown; effort?: unknown } } | null)?.applied;
      const effort = applied?.effort;
      if (effort !== null && (typeof effort !== 'string' || !['low', 'medium', 'high', 'xhigh', 'max'].includes(effort))) throw new Error('Claude did not report applied effort.');
      this.settingsRevision++;
      this.appliedEffort = effort;
      if (this.config.reasoningEffort !== undefined) {
        if (effort === null) delete this.config.reasoningEffort;
        else this.config.reasoningEffort = effort;
      }
      const model = applied?.model;
      const selected = this.config.model;
      if (restoreModel && typeof model === 'string' && model.length > 0) { this.config.model = model; this.nativeModelConfirmed = true; }
      if (refreshModel && typeof model === 'string' && model.length > 0 && selected !== undefined && selected !== 'default') {
        const metadata = this.models.find(entry => entry.value === selected);
        if (model !== selected && model !== metadata?.resolvedModel) this.config.model = model;
      }
    } catch (error) {
      if (this.disposed || revision !== this.settingsRevision) return;
      this.settingsRevision++;
      this.appliedEffort = undefined;
      throw error;
    }
  }
  private settings(): AgentSessionSetting[] {
    const model = this.config.model ?? (this.models.some(model => model.value === 'default') ? 'default' : null);
    const settings: AgentSessionSetting[] = [{ id: 'model', category: 'model', label: 'Model', value: model,
      options: this.models.map((model) => ({ value: model.value, label: model.displayName, description: model.description })),
      mutable: true, scope: 'session' },
    { id: 'permissions', category: 'permissions', label: 'Permissions', value: this.permissionMode,
      options: this.readOnly ? [{ value: this.permissionMode, label: 'Read-only' }] : claudePermissionModeOptions(this.permissionMode),
      mutable: !this.readOnly, scope: 'session' }];
    const metadata = this.models.find(entry => entry.value === model || entry.resolvedModel === model);
    if (metadata?.supportsEffort && metadata.supportedEffortLevels?.length && this.appliedEffort !== undefined && this.native.applyFlagSettings && this.native.getSettings) {
      settings.push({ id: 'reasoning_effort', category: 'model', label: 'Reasoning effort',
        value: this.config.reasoningEffort === undefined ? 'default' : this.appliedEffort,
        options: [{ value: 'default', label: 'Native default' }, ...metadata.supportedEffortLevels.map(value => ({ value, label: value }))],
        mutable: true, scope: 'session', description: `Native default clears the session flag override. Applied effort: ${this.appliedEffort ?? 'no effort parameter'}. Changes apply to subsequent native requests.` });
    }
    return settings;
  }

  /**
   * Whether nothing runs for this session, when this process last wrote to it, and the conversation records of the transcript it holds:
   * what deciding by content that something else wrote to the transcript, and releasing the session for it, must know.
   */
  nativeState(): { quiet: boolean; writtenAt: number; records: readonly string[] } {
    const quiet = !this.disposed && !this.failure && this.status === 'idle' && !this.turnId && this.steering.size === 0 && this.interactions.size === 0 && this.backgroundIds.length === 0
      && !this.changingSetting && !this.preparingMessage && !this.children.descriptors().some(child => child.status === 'running' || child.status === 'waiting');
    return { quiet, writtenAt: this.lastWriteAt, records: [...this.records] };
  }

  async runtimeInfo(options?: { refreshSettings?: boolean }): Promise<AgentRuntimeInfo> {
    if (options?.refreshSettings && !this.disposed && !this.failure && this.native.getSettings) await this.readNativeSettings(true);
    return this.info();
  }
  async readResource(locator: string) { return this.images.readResource(locator); }
  async openChildSession(nativeSessionId: string): Promise<AgentSession> { return this.children.open(nativeSessionId); }
  /** The pid of the Claude Code process this session started, while it runs. */
  get processId(): number | undefined { return this.process.processId; }
  get processFacts() { return this.process.facts; }
  /** Ends the process this session started, by force; see `ClaudeNativeProcess.terminate`. */
  async terminate(graceMs: number): Promise<'exited' | 'terminated' | 'killed'> {
    return this.process.terminate(graceMs);
  }
  async release(): Promise<void> {
    await this.dispose();
    await this.process.waitForExit(PROCESS_EXIT_MS);
  }
  dispose(): Promise<void> {
    if (this.closing) return this.closing;
    const firstClose = !this.disposed;
    if (firstClose) {
      this.disposed = true;
      this.process.requestShutdown();
      this.images.stop();
      this.interactions.close();
      this.status = 'closed';
      this.input.close(); this.steering.clear();
      this.native?.close();
    }
    return this.closing = (async () => {
      // The parts close side by side, each within its bound, so the whole close is bounded by one step and never by their sum. A child or an
      // MCP server that does not close must not hold the shutdown: the process is ended instead.
      const parts = [() => this.children.close(), ...(this.hostTools ? [() => this.hostTools!.server.instance.close()] : []),
        ...[...this.namespaceServers.values()].map(tools => () => tools.server.instance.close())];
      const stalled = (await Promise.all(parts.map(part => closeWithin(async () => part(), SHUTDOWN_STEP_MS)))).includes(false);
      if (firstClose) {
        if (!this.failure) this.runtimeUpdated();
        this.output.close();
      }
      if (this.process.started) {
        if (stalled) await this.process.terminate(PROCESS_GRACE_MS);
        else await this.process.waitForExit(PROCESS_EXIT_MS).catch(() => this.process.terminate(PROCESS_GRACE_MS));
      }
      // A stream that does not finish once its process is gone has nothing left to deliver: the session is closed all the same.
      if (this.pump) await closeWithin(() => this.pump!, SHUTDOWN_STEP_MS);
      this.options.onDispose?.();
    })().catch(error => { this.closing = undefined; throw error; });
  }

  private requireOpen(): void {
    if (this.disposed) throw new AgentOperationRejectedError('operation_rejected', 'Claude session is closed.');
    if (this.failure) throw new AgentOperationRejectedError('native_runtime_unavailable', this.failure.message);
  }
  selectionConfig(): Partial<ClaudeSessionConfig> {
    this.requireOpen();
    return { ...(this.config.model !== undefined ? { model: this.config.model } : {}),
      ...(this.config.reasoningEffort !== undefined ? { reasoningEffort: this.config.reasoningEffort } : {}),
      ...(this.config.systemPrompt !== undefined ? { systemPrompt: this.config.systemPrompt } : {}),
      planning: this.planning, permissionMode: this.resumePermissionMode };
  }
  private info(): AgentRuntimeInfo {
    const goal = this.goals.current();
    return { providerId: 'claude', sessionId: this.config.sessionId, status: this.status, cwd: this.config.cwd,
      model: this.config.model ?? null, planning: { active: this.planning }, settings: this.settings(), childSessions: this.children.descriptors(), backgroundTasks: this.background.list(),
      ...(this.usageLimit ? { usageLimit: { ...this.usageLimit } } : {}),
      ...(goal ? { goal } : {}),
      persistence: this.options.emptyDescriptor && !this.inputDispatched ? claudeEmptyHandle({ ...this.config, planning: this.planning, permissionMode: this.resumePermissionMode }, this.options) : { providerId: 'claude', sessionId: this.config.sessionId, opaque: JSON.stringify({ ...persistedConfig(this.config), planning: this.planning, permissionMode: this.resumePermissionMode }) } };
  }
  private runtimeUpdated(): void { this.nativeEvidence.invalidate(); this.emit({ type: 'runtime_updated', provider: 'claude', runtimeInfo: this.info(), activeTurnId: this.turnId ?? null }); }
  private noteRateLimit(info: { status: string; resetsAt?: number }): void {
    const limit = info.status === 'rejected' ? { ...(Number.isSafeInteger(info.resetsAt) && info.resetsAt! > 0 ? { resetsAt: info.resetsAt! * 1000 } : {}) } : undefined;
    if (JSON.stringify(limit) === JSON.stringify(this.usageLimit)) return;
    this.usageLimit = limit;
    this.runtimeUpdated();
  }
  private emit(event: AgentStreamEvent, itemIdentity?: ProviderItemIdentity): void {
    this.output.push({ type: 'observation', sourceKey: `claude:${this.sourceId}:${++this.sequence}`, occurredAt: Date.now(), delivery: 'live',
      event: this.withTurn(event), ...(itemIdentity ? { itemIdentity } : {}) });
  }

  /** What the turn left open ends with it, before the turn's own end is announced. */
  private finishOpenItems(): void {
    for (const observation of this.projector.finishOpenItems()) this.output.push({ ...observation, event: this.withTurn(observation.event) });
  }
  private withTurn(event: AgentStreamEvent): AgentStreamEvent {
    return this.turnId && event.type !== 'runtime_updated' && event.type !== 'thread_started' ? { ...event, turnId: this.turnId } : event;
  }
  /** The session cannot go on; `code` types the failure of a running turn, `native_exited` when the Claude Code process ended under it. */
  private fail(error: unknown, code?: 'native_exited'): void {
    if (this.disposed || this.failure) return;
    this.failure = new Error(error instanceof Error ? error.message : String(error));
    this.images.stop();
    this.interactions.cancelAll();
    if (this.turnId) { this.finishOpenItems(); this.emit({ type: 'turn_failed', provider: 'claude', error: this.failure.message, ...(code ? { code } : {}) }); }
    this.turnId = undefined;
    this.status = 'failed';
    void this.children.close();
    this.runtimeUpdated();
    this.output.fail(this.failure);
    this.input.close(); this.steering.clear();
    this.native.close();
  }

  private mayHaveChangedGoal(message: SDKMessage): boolean {
    return this.goalInPlay && (message.type === 'result' || message.type === 'user' && message.isSynthetic === true
      || message.type === 'assistant' && message.message.model === '<synthetic>' || message.type === 'system' && message.subtype === 'informational');
  }

  /** Claude Code went idle without reporting the task that woke it: the turn opened for the report ends with nothing in it. */
  private endUnansweredWake(): void {
    this.wakeUnanswered = false;
    this.children.finishTurn();
    this.finishOpenItems();
    this.emit({ type: 'turn_completed', provider: 'claude', usage: {} });
    this.turnId = undefined;
    this.status = 'idle';
    this.runtimeUpdated();
  }

  /** Whether the adapter knows a native message or transcript record; one it does not know is a diagnostic and no row (gap 10). */
  private known(message: unknown, delivery: 'live' | 'history'): boolean {
    return claudeNativeKnown(message, delivery, this.options.onDiagnostic);
  }

  private async consume(): Promise<void> {
    try {
      for await (const message of this.native) {
        if (this.disposed) break;
        this.lastWriteAt = Date.now();
        if (!this.known(message, 'live')) continue;
        if (message.type === 'system' && message.subtype === 'background_tasks_changed')
          this.backgroundIds = message.tasks.flatMap(task => task.ambient ? [] : [task.task_id]);
        if (message.type === 'rate_limit_event') { this.noteRateLimit(message.rate_limit_info); continue; }
        if (message.session_id && message.session_id !== this.config.sessionId) throw new Error('Claude returned a different native session identity.');
        const lifecycle = message as { type: string; command_uuid?: unknown; state?: unknown };
        if (lifecycle.type === 'command_lifecycle') {
          if (typeof lifecycle.command_uuid === 'string' && typeof lifecycle.state === 'string') this.noteCommandLifecycle(lifecycle.command_uuid, lifecycle.state);
          continue;
        }
        if (this.nativeEvidence.noteMessage(message)) {
          const acceptance = this.acceptance; this.acceptance = undefined;
          try { acceptance?.({ disposition: 'started' }); } catch { /* Observers cannot fail the native runtime. */ }
        }
        this.adoptNativeTurn(message);
        if (this.wakeUnanswered && message.type === 'system' && message.subtype === 'session_state_changed' && message.state === 'idle') { this.endUnansweredWake(); continue; }
        this.children.consume(message, this.turnId);
        this.background.consume(message);
        if ('parent_tool_use_id' in message && message.parent_tool_use_id) continue;
        // A conversation row of the main transcript; the output of a local command is a synthetic message the transcript does not hold (FL6).
        if ((message.type === 'user' || message.type === 'assistant') && typeof message.uuid === 'string'
          && !(message.type === 'assistant' && message.message.model === '<synthetic>')) this.noteRecord(message.uuid);
        if (message.type === 'result') {
          if (this.resultIds.has(message.uuid)) continue;
          this.resultIds.add(message.uuid);
          if (this.endsNoTurn(message.user_message_uuid)) continue;
          if (this.turnId) this.noteAnswered(message.user_message_uuid);
        }
        // The records a goal's turn leaves, and the end of the turn, are where the transcript gained a check of the goal; a turn's end reports it with the status.
        if (this.mayHaveChangedGoal(message) && await this.goals.refresh() && (message.type !== 'result' || !this.turnId)) this.runtimeUpdated();
        const context = this.usage.observe(message, this.config.model);
        if (context) this.emit({ type: 'usage_updated', provider: 'claude', usage: context });
        for (const observation of this.projector.project(message)) this.output.push({ ...observation,
          event: this.withTurn(observation.event) });
        if (message.type === 'system' && message.subtype === 'init') {
          const capabilities = (message as { capabilities?: unknown }).capabilities;
          this.nativeCapabilities = new Set(Array.isArray(capabilities) ? capabilities.filter((value): value is string => typeof value === 'string') : []);
          this.config.model = message.model;
          this.nativeModelConfirmed = true;
          this.confirmPermissionMode(message.permissionMode);
          this.runtimeUpdated();
        }
        if (message.type === 'system' && message.subtype === 'status' && message.permissionMode) {
          this.confirmPermissionMode(message.permissionMode);
          this.runtimeUpdated();
        }
        if (message.type !== 'result' || !this.turnId) continue;
        this.children.finishTurn();
        this.interactions.cancelAll();
        const usage = this.usage.result(message, this.config.model);
        if (this.cancelRequested || message.is_error || message.subtype !== 'success') {
          if (Object.keys(usage).length) this.emit({ type: 'usage_updated', provider: 'claude', usage });
        }
        this.finishOpenItems();
        if (this.cancelRequested) this.emit({ type: 'turn_canceled', provider: 'claude', reason: 'Interrupted by the user.' });
        else if (message.is_error || message.subtype !== 'success') this.emit({ type: 'turn_failed', provider: 'claude',
          error: 'errors' in message ? message.errors.join('\n') : 'Claude turn failed.', ...(this.usageLimit ? { code: 'native_usage_limited' } : {}) });
        else this.emit({ type: 'turn_completed', provider: 'claude', usage });
        this.turnId = undefined;
        this.turnWithdrawn = undefined;
        this.cancelRequested = false;
        this.status = 'idle';
        this.runtimeUpdated();
      }
      // The process ended under the session; the Controller attaches the session again at its next send or open.
      if (!this.disposed) this.fail(new Error('Claude Code exited.'), 'native_exited');
    } catch (error) { this.fail(error); }
  }
}

function persistedConfig({ tools: _tools, toolNamespaces: _toolNamespaces, ...config }: ClaudeSessionConfig) { return config; }

/**
 * The uuid a user message is sent with: the client's input id when it gives one, which Claude Code keeps in its transcript (FL1), so a
 * reread proves whether the input arrived (gap 5); a fresh one otherwise.
 */
function inputUuid(options: AgentMessageOptions): ReturnType<typeof randomUUID> {
  const id = options.inputId;
  return id && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ? id as ReturnType<typeof randomUUID> : randomUUID();
}
