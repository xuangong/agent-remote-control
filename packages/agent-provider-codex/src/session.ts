import { RESOURCE_INPUT_CAPABILITIES } from '@orchardworks/agent-provider-sdk';
import { AgentOperationRejectedError, prepareAgentOperation, bindAgentSessionTools, bindAgentSessionToolNamespaces } from '@orchardworks/agent-provider-sdk';
import { preparePromptEdit, type CodexPromptEditTarget } from './prompt-edit.js';
import { prepareNativeFork } from './session-fork.js';
import type { AgentSessionExtensions, AgentSessionHostAccess, AgentSessionTool, AgentSessionToolNamespace } from '@orchardworks/agent-provider-sdk';
import { codexMessageInput, type CodexInput } from './message-content.js';
import { discoverCodexCommands, expandCodexPrompt, readCodexCommandDocumentation } from './commands.js';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import path from 'node:path';
import { CodexSessionSettings } from './session-settings.js';
import { CodexSessionNativeEvidence, codexEvidenceAuthority, codexEvidenceJson, codexEvidenceSelection, codexEvidenceTurnSettings,
  readCodexEvidenceSettings, updateCodexEvidenceSettings, codexDynamicTools, type CodexEvidenceSettings, type CodexEvidenceSource } from './native-evidence.js';
import { isDeepStrictEqual } from 'node:util';

import type {
  AgentCapabilities,
  AgentInputAcceptance,
  AgentPreparedTextInput,
  AgentInputPart,
  AgentCommand,
  AgentCommandResult,
  AgentGoalRequest,
  AgentSessionGoal,
  AgentMessageOptions,
  AgentSessionSetting,
  AgentInteractionRequest,
  AgentInteractionResponse,
  AgentPersistenceHandle,
  AgentResourceReadResult,
  AgentRuntimeInfo,
  AgentSession,
  AgentSessionConfig,
  ProviderItemIdentity,
  ProviderObservation,
  ProviderStreamItem,
} from '@orchardworks/agent-provider-sdk';

import { IMAGE_INPUT_CAPABILITIES, AgentSessionInUseError, CommandInteractions, validateInteractionResponse, redactInteractionResponse } from '@orchardworks/agent-provider-sdk';
import { mapCodexQuestion, mapCodexQuestionResponse } from './questions.js';
import { mapCodexElicitation, mapCodexElicitationResponse } from './elicitation.js';
import { mapCodexPermissions } from './permissions.js';
import { mapCodexToolApproval } from './tool-approval.js';
import { CodexAppServerRpcError, CodexAppServerTransport, CodexServerRequestCanceled } from './app-server-transport.js';
import { sessionLookupError } from './session-lookup-error.js';
import { readCodexHistoryPage } from '@orchardworks/codex-daemon-client';
import { collectCodexThreadHistoryItems, latestCodexTurnFailure, projectCodexThreadHistory } from './history.js';
import { CodexImageRegistry } from './images.js';
import { BackgroundCommands, openCodexThread } from './background-commands.js';
import { isRecord, readItem, readItemId, readString } from './native.js';
import { CodexEventProjector, errorIdentity } from './projector.js';
import { CodexCommunicationHistory } from './communication-history.js';
import { readCodexPlanningModes, type CodexPlanningModes } from './planning.js';
import { initializeCodexTransport } from './initialize.js';
import { CodexSessionRuntime, historyOverlapsNotifications, type CodexRawNotification } from './runtime.js';
import type { CodexSharedRecoveryPlan } from './shared-recovery.js';
import { bridgeableNamespace, declaredToolNamespaces, type CodexToolBridge, type CodexToolBridgeRegistration } from './tool-bridge.js';
import { codexHostAccess, executionConfig, HOST_ACCESS_PROFILE, sandboxParams } from './host-access.js';
import { CODEX_GOAL_COMMAND, codexGoalOf, describeGoal, MAX_GOAL_OBJECTIVE, parseGoalRequest } from './goal.js';
import { codexLimitResetsAt, mergeCodexRateLimits, type CodexRateLimits } from './usage-limit.js';

const PROVIDER_ID = 'codex';

export const CODEX_CAPABILITIES: AgentCapabilities = {
  resourceInput: RESOURCE_INPUT_CAPABILITIES, imageInput: IMAGE_INPUT_CAPABILITIES,
  history: true,
  sendMessage: true,
  steer: true,
  cancel: true,
  readResource: true,
  planning: false,
  sessionSettings: true,
  commands: true,
  interactions: {
    question: true,
    planApproval: false,
    toolApproval: true,
    form: true,
    permissionApproval: true,
    externalAction: true,
  },
};

interface StoredSessionConfig {
  cwd?: string;
  model?: string;
  reasoningEffort?: string;
  systemPrompt?: string;
  instructions?: string;
  collaborationMode?: 'plan';
  nativeSettings?: CodexEvidenceSettings;
  /** A read-only session runs in the read-only sandbox and cannot change its permissions. */
  access?: 'read_only';
}

const READ_ONLY_PERMISSIONS = 'This session is read-only; its permissions cannot change.';
const namespaceDeclaration = (namespaces: readonly AgentSessionToolNamespace[]) =>
  JSON.stringify(namespaces.map(namespace => [namespace.name, !!namespace.deferred, namespace.tools.map(tool => tool.name)]));

interface NativePendingInteraction {
  kind: AgentInteractionRequest['kind'];
  request: AgentInteractionRequest;
  turnId?: string;
  resolve(value: unknown): void;
  reject(error: Error): void;
  respond(response: AgentInteractionResponse): unknown;
  nativeRequestId?: string;
  /** The journal item of this request: the native item it belongs to, which no process restart renumbers. */
  identityKey: string;
}

interface RawNotification {
  method: string;
  params: unknown;
}

interface SteerInputAcceptance {
  turnId: string;
  input: CodexInput[];
  handled: boolean;
  onAcceptance?: AgentMessageOptions['onAcceptance'];
}

export class CodexAppServerSession implements AgentSession {
  readonly capabilities: AgentCapabilities = { ...CODEX_CAPABILITIES, interactions: { ...CODEX_CAPABILITIES.interactions } };
  readonly nativeEvidence: CodexSessionNativeEvidence;
  readonly promptEditEvidence = Object.freeze({
    version: 1 as const,
    inspectReadiness: () => this.nativeEvidence.inspectReadiness(),
    captureValidity: () => this.nativeEvidence.captureValidity(),
    isCurrent: (token: import('@orchardworks/agent-provider-sdk').AgentNativeValidityToken) => this.nativeEvidence.isCurrent(token),
  });
  private nativeSettings: CodexEvidenceSettings | undefined;
  private readonly nativeSettingsObservers = new Set<(settings: CodexEvidenceSettings) => void>();

  private readonly background = new BackgroundCommands(
    (cursor, limit) => this.transport.request('thread/backgroundTerminals/list', { threadId: this.threadId, ...(cursor ? { cursor } : {}), ...(limit ? { limit } : {}) }, 2000),
    () => {
      this.nativeEvidence.invalidate();
      if (this.ready && !this.disposed) this.emitRuntimeUpdate();
    }, () => Date.now(),
  );
  private awaitingTerminals?: RawNotification[];
  private readonly settings = new CodexSessionSettings();
  private changingSetting = false;
  private settingRetryNeeded = false;
  private liveSettingsUnsupported = false;
  private liveTurnSettings: { turnId: string; model: string | undefined; effort: string | undefined } | undefined;
  private unavailableSettingsTurnId: string | undefined;
  private readonly pendingSettings = new Map<string, string>();
  private executingCommand = false;
  private commandEventSequence = 0;
  private readonly commandEventPrefix = randomUUID();
  private readonly commandInteractions = new CommandInteractions(PROVIDER_ID, (event) => this.emit({
    type: 'observation', sourceKey: `command:${this.commandEventPrefix}:${++this.commandEventSequence}`, occurredAt: Date.now(), delivery: 'live', event,
    ...(event.type === 'interaction_resolved' ? { itemIdentity: interactionIdentity(`interaction:${event.requestId}`) } : {}),
  }));
  private settingConfirmation: { id: string; value: string; resolve(): void; reject(error: Error): void } | undefined;
  private threadId: string | undefined;
  private projector: CodexEventProjector | undefined;
  private images: CodexImageRegistry | undefined;
  private initialItems: ProviderStreamItem[] = [];
  private initialHistorySnapshot: unknown;
  private readonly replacementHistorySnapshots = new WeakMap<object, unknown>();
  private readonly communicationHistory: CodexCommunicationHistory;
  private readonly bufferedNotifications: RawNotification[] = [];
  private readonly preReadyEvents: ProviderObservation[] = [];
  private liveQueue = new AsyncQueue<ProviderStreamItem>();
  private readonly pendingInteractions = new Map<string, NativePendingInteraction>();
  private readonly steerInputAcceptances = new Map<string, SteerInputAcceptance>();
  private ready = false;
  private observing = false;
  private disposed = false;
  private released = false;
  private transportFailure: Error | undefined;
  private runtimeStatus: AgentRuntimeInfo['status'] = 'starting';
  private latestFailure: AgentRuntimeInfo['failure'];
  /** The account's rate-limit windows Codex last reported (`account/rateLimits/updated`), which say when a limit resets. */
  private rateLimits: CodexRateLimits = new Map();
  /** The usage limit that stopped the latest turn, until the next turn starts. */
  private usageLimit: AgentRuntimeInfo['usageLimit'];
  /** The thread's goal as Codex last reported it, and how many times that changed, so a read that began before a notification does not undo it. */
  private goal: AgentSessionGoal | undefined;
  private goalRevision = 0;
  private runtimeRevision = 0;
  private settingsRevision = 0;
  private statusRevision = 0;
  // Idle can precede completion. Remember intervening activity even if it has already ended.
  private activityRevision = 0;
  private nativeTurnRevision = 0;
  private readonly observedTurnIds = new Set<string>();
  private planningModes: CodexPlanningModes | undefined;
  private collaborationModeSelected = false;
  private latestPlan: { id: string; text: string } | undefined;
  private startingTurn = false;
  private sendingMessage = false;
  private activeTurnId: string | undefined;

  /** The coordination sandbox is scoped to this attachment. It leaves goal management available. */
  private coordinating = false;
  /** Local Host policy or a read-only session forbids any change to native permissions. */
  private get permissionsLocked(): boolean { return this.restrictedNative || this.coordinating || this.config.access === 'read_only'; }

  private constructor(
    private transport: CodexAppServerTransport,
    private readonly config: StoredSessionConfig,
    private readonly codexHome = process.env.CODEX_HOME || path.join(homedir(), '.codex'),
    runtime?: CodexSessionRuntime,
    private readonly restrictedNative = false,
    recoveryPlan?: CodexSharedRecoveryPlan,
    communicationHistory?: CodexCommunicationHistory,
  ) {
    this.communicationHistory = communicationHistory ?? new CodexCommunicationHistory(id =>
      this.transport.request('thread/read', { threadId: id, includeTurns: false }));
    this.runtime = runtime ?? new CodexSessionRuntime(transport, this,
      (thread, history, buffered) => this.createNativeChild(thread, history, buffered), recoveryPlan);
    this.ownsRuntime = runtime === undefined;
    this.sharedInteractionIdentity = recoveryPlan ? randomUUID() : undefined;
    this.nativeEvidence = new CodexSessionNativeEvidence({ authority: codexEvidenceAuthority(this.codexHome),
      nativeId: () => this.threadId, cwd: () => this.config.cwd,
      readable: () => this.ready && !this.restrictedNative && !this.disposed && !this.released && !this.transportFailure
        && (!this.runtime.connectionInfo() || this.runtime.connectionInfo()?.state === 'connected'),
      localReadiness: () => ({ backgroundCommands: this.background.count, idle: this.hasIdleState(), pendingInputs: Number(this.sendingMessage || this.startingTurn),
        pendingInteractions: this.pendingInteractions.size + Number(this.commandInteractions.pending) }),
      selections: () => this.nativeSettings ? codexEvidenceSelection(this.nativeSettings, sessionInstructions(this.config), this.buildCollaborationMode()) : undefined,
      request: (method, params) => this.transport.request(method, params),
      dispatch: witness => { this.assertMessageReady(); return this.startTurn(witness.parts[0].text, undefined, witness); },
    });
  }

  async nativeEvidenceSourceSettings(nativeSessionId: string): Promise<CodexEvidenceSource | undefined> {
    if (nativeSessionId !== this.threadId) return;
    const readiness = await this.nativeEvidence.inspectReadiness();
    if (!readiness.idle || readiness.pendingInputs || readiness.pendingInteractions || readiness.activeChildren) return;
    return this.nativeSettings ? { ...structuredClone(this.nativeSettings),
      ...(this.config.systemPrompt !== undefined ? { systemPrompt: this.config.systemPrompt } : {}),
      ...(this.config.instructions !== undefined ? { instructions: this.config.instructions } : {}),
      ...(this.config.collaborationMode ? { collaborationMode: this.config.collaborationMode } : {}) } : undefined;
  }

  private readonly runtime: CodexSessionRuntime;
  private readonly ownsRuntime: boolean;
  private readonly runtimeClosedListeners = new Set<() => void>();
  private acceptsDirectInput = true;
  private inputCapabilitiesRevision = 0;
  private historyRefreshNeeded = false;
  private olderHistoryCursor: string | undefined;
  private uncertainHistorySnapshot = false;
  private preparingObservation: Promise<void> | undefined;
  private interactionGeneration = 1;
  private sharedInteractionIdentity: string | undefined;

  /** Adapter-owned safety check; the Controller must also protect observer leases. */
  canReleaseIdle(nativeSessionId: string): boolean {
    return this.ownsRuntime && this.runtime.hasThread(nativeSessionId)
      && this.runtime.connectionInfo()?.state === 'connected' && this.runtime.canReleaseIdle();
  }

  async reconcileIdle(nativeSessionId: string): Promise<boolean> {
    return this.ownsRuntime && this.runtime.hasThread(nativeSessionId) && this.runtime.reconcileIdle();
  }

  private restoringCommands: Promise<void> | undefined;
  waitForBackgroundRestore() { return this.restoringCommands; }

  hasIdleState(): boolean {
    return this.ready && !this.transportFailure && !this.disposed
      && (this.runtimeStatus === 'idle' || !this.ownsRuntime && this.runtimeStatus === 'closed')
      && !this.background.busy && !this.activeTurnId && !this.startingTurn && !this.sendingMessage && !this.changingSetting
      && !this.executingCommand && !this.settingConfirmation && !this.preparingObservation && this.pendingSettings.size === 0
      && this.pendingInteractions.size === 0;
  }

  onRuntimeClosed(listener: () => void): void {
    if (this.disposed || this.transportFailure) listener();
    else this.runtimeClosedListeners.add(listener);
  }

  private notifyRuntimeClosed(): void {
    this.releaseToolBridge?.();
    for (const listener of this.runtimeClosedListeners) listener();
    this.runtimeClosedListeners.clear();
  }

  receiveNotification(method: string, params: unknown): void {
    if (method === 'rawResponseItem/completed') {
      const item = readItem(params);
      if (!isRecord(params) || item?.type !== 'function_call_output') return;
      params = { threadId: params.threadId, turnId: params.turnId, item: { type: item.type, call_id: item.call_id } };
    }
    // MCP startup progress changes neither session work nor history. Failures still invalidate evidence.
    const startupProgress = method === 'mcpServer/startupStatus/updated' && isRecord(params)
      && (params.status === 'starting' || params.status === 'ready');
    if (!startupProgress) this.nativeEvidence.invalidate();
    if (this.awaitingTerminals) {
      this.awaitingTerminals.push({ method, params });
      return;
    }
    if (this.ready && isRecord(params) && params.threadId === this.threadId) {
      const pending = this.background.observe(method, params);
      if (pending) {
        // Settle the list before publishing turn completion. Preserve delivery order across that read.
        const queue: RawNotification[] = this.awaitingTerminals = [];
        void pending.then(() => {
          if (this.awaitingTerminals !== queue || this.disposed) return;
          this.awaitingTerminals = undefined;
          this.handleNotification(method, params);
          for (const event of queue) this.receiveNotification(event.method, event.params);
        });
        return;
      }
    }
    this.handleNotification(method, params);
  }
  receiveTermination(error: Error): void { this.handleTransportTermination(error); }
  notifyChildrenChanged(): void { this.nativeEvidence.invalidate(); this.emitRuntimeUpdate(); }
  private nativeRun?: { id: string; startedAt: string };
  childRun() { return this.nativeRun; }
  private restoreRun(turn: Record<string, unknown>) {
    this.activeTurnId = readString(turn.id);
    if (!this.activeTurnId || this.nativeRun?.id === this.activeTurnId) return;
    const time = typeof turn.startedAt === 'number' && turn.startedAt >= 0 && turn.startedAt <= 8_640_000_000_000 ? turn.startedAt * 1000 : Date.now();
    this.nativeRun = { id: this.activeTurnId, startedAt: new Date(time).toISOString() };
  }

  childActivityStatus(): AgentRuntimeInfo['status'] {
    return this.pendingInteractions.size > 0 && this.runtimeStatus !== 'closed' && this.runtimeStatus !== 'failed'
      ? 'waiting' : this.runtimeStatus === 'idle' && this.background.count ? 'running' : this.runtimeStatus;
  }

  beginRecovery(reason: string): void {
    this.background.invalidate();
    this.awaitingTerminals = undefined;
    this.nativeEvidence.invalidate();
    if (this.disposed) return;
    this.inputCapabilitiesRevision += 1;
    this.commandInteractions.clear();
    const confirmation = this.settingConfirmation;
    this.settingConfirmation = undefined;
    confirmation?.reject(new Error('Codex setting confirmation was invalidated by connection recovery'));
    // Lost notifications cannot be correlated after recovery. Restore native state before
    // reopening input; never replay these accepted operations or invent their outcome.
    this.pendingSettings.clear();
    this.invalidatePendingInteractions(reason);
  }

  replaceTransport(transport: CodexAppServerTransport, generation: number): void {
    this.nativeEvidence.invalidate();
    this.transport = transport;
    this.interactionGeneration = generation;
    this.transportFailure = undefined;
  }

  connectionChanged(): void {
    if (this.ready && !this.disposed) this.emitRuntimeUpdate();
  }

  private tools: readonly AgentSessionTool[] = [];
  private toolNamespaces: readonly AgentSessionToolNamespace[] = [];
  /** Ends the MCP servers that offer namespaces this thread did not declare, when the session ends. */
  private releaseToolBridge: (() => void) | undefined;
  /** Codex keeps namespace declarations from thread start in the thread; only their executors can change. */
  private declaredNamespaces = '[]';

  receiveRequest(method: string, params: unknown, id: string | number): Promise<unknown> {
    this.nativeEvidence.invalidate();
    if (method === 'item/tool/call') return this.callTool(params);
    if (method === 'item/tool/requestUserInput' || method === 'tool/requestUserInput') return this.handleQuestionRequest(params, id);
    if (method === 'item/commandExecution/requestApproval') return this.handleToolRequest('command', params, id);
    if (method === 'item/fileChange/requestApproval') return this.handleToolRequest('file', params, id);
    if (method === 'mcpServer/elicitation/request') return this.handleElicitationRequest(params, id);
    return this.handlePermissionRequest(params, id);
  }

  private bindNamespaces(namespaces: readonly AgentSessionToolNamespace[] | undefined): void {
    this.toolNamespaces = bindAgentSessionToolNamespaces(namespaces, () => this.assertOpen());
    this.declaredNamespaces = namespaceDeclaration(this.toolNamespaces);
  }

  async updateToolNamespaces(namespaces: readonly AgentSessionToolNamespace[]): Promise<void> {
    this.assertOpen();
    const bound = bindAgentSessionToolNamespaces(namespaces, () => this.assertOpen());
    if (namespaceDeclaration(bound) !== this.declaredNamespaces) {
      throw new AgentOperationRejectedError('operation_rejected', 'Codex tool namespaces are fixed at thread start; only their executors can change.');
    }
    this.toolNamespaces = bound;
  }

  private async callTool(params: unknown): Promise<unknown> {
    try {
      if (!isRecord(params) || params.threadId !== this.threadId) throw new Error('Session tool is unavailable.');
      const tools = params.namespace == null ? this.tools : this.toolNamespaces.find(namespace => namespace.name === params.namespace)?.tools ?? [];
      const tool = tools.find(tool => tool.name === params.tool);
      if (!tool) throw new Error('Session tool is unavailable. Reopen this session through its Host.');
      return { success: true, contentItems: [{ type: 'inputText', text: await tool.execute(params.arguments) }] };
    } catch (error) {
      return { success: false, contentItems: [{ type: 'inputText', text: error instanceof Error ? error.message : 'Session tool failed.' }] };
    }
  }

  hasNativeChild(parentId: string, childId: string): boolean { return !this.disposed && this.runtime.hasChild(parentId, childId); }

  hasNativeThread(id: string): boolean { return !this.disposed && this.runtime.hasThread(id); }

  async openChildSession(parentNativeSessionId: string, childNativeSessionId: string): Promise<AgentSession> {
    this.assertOpen();
    return await this.runtime.openChild(parentNativeSessionId, childNativeSessionId) as CodexAppServerSession;
  }

  private createNativeChild(thread: Record<string, unknown>, history: unknown, buffered: CodexRawNotification[]): CodexAppServerSession {
    const child = new CodexAppServerSession(this.transport, this.config.access ? { access: this.config.access } : {}, this.codexHome, this.runtime, this.restrictedNative, undefined, this.communicationHistory);
    child.interactionGeneration = this.interactionGeneration;
    child.sharedInteractionIdentity = this.sharedInteractionIdentity;
    child.settings.inheritCatalog(this.settings);
    child.planningModes = this.planningModes;
    child.capabilities.planning = this.planningModes !== undefined;
    child.capabilities.interactions.planApproval = this.planningModes !== undefined;
    child.setThreadFromResponse({ thread }, 'thread/read');
    child.acceptsDirectInput = thread.canAcceptDirectInput === true && readThreadRuntimeStatus(thread.status) !== 'closed';
    child.refreshInputCapabilities();
    child.runtimeStatus = readThreadRuntimeStatus(thread.status) ?? 'starting';
    child.latestFailure = latestCodexTurnFailure(history);
    if (child.runtimeStatus === 'closed') child.disableInteractions();
    if (Array.isArray(thread.turns)) {
      const active = [...thread.turns].reverse().find((turn) => isRecord(turn) && turn.status === 'inProgress');
      if (isRecord(active)) child.restoreRun(active);
    }
    child.olderHistoryCursor = isRecord(history) ? readString(history.historyCursor) : undefined;
    child.bufferedNotifications.push(...buffered);
    child.finishBootstrap(
      projectCodexThreadHistory(history, child.threadId!, { images: child.images, cwd: child.config.cwd, diagnostic: line => child.transport.diagnose(line) }),
      collectCodexThreadHistoryItems(history, child.threadId!),
      undefined, false, history,
    );
    return child;
  }

  async readTimelineHistory(cursor: string): Promise<{ observations: ProviderObservation[]; nextCursor?: string }> {
    this.assertOpen();
    this.runtime.assertConnected();
    const transport = this.transport;
    const generation = this.interactionGeneration;
    const page = await readCodexHistoryPage(transport, this.threadId!, { cursor, metadata: { thread: { id: this.threadId } } });
    const observations = await this.communicationHistory.supplement(page,
      projectCodexThreadHistory(page, this.threadId!, { images: this.images, cwd: this.config.cwd, diagnostic: line => transport.diagnose(line) }));
    if (this.disposed || transport !== this.transport || generation !== this.interactionGeneration) throw new Error('Codex history belongs to an old connection. Retry after recovery.');
    this.runtime.inspectHistory(this.threadId!, page);
    return { observations,
      ...(page.historyCursor ? { nextCursor: page.historyCursor } : {}) };
  }

  markHistoryRefreshNeeded(uncertain = false): void {
    this.historyRefreshNeeded = true;
    this.uncertainHistorySnapshot ||= uncertain;
  }

  async prepareObservation(): Promise<void> {
    if (this.disposed) throw new Error('Codex session is closed');
    if (this.transportFailure) throw new AgentOperationRejectedError('native_runtime_unavailable', this.transportFailure.message);
    this.released = false;
    if (this.preparingObservation) return this.preparingObservation;
    if (this.observing || !this.historyRefreshNeeded) return;
    this.preparingObservation = this.refreshUnobservedHistory().finally(() => { this.preparingObservation = undefined; });
    return this.preparingObservation;
  }

  private async refreshUnobservedHistory(): Promise<void> {
    const priorText = this.uncertainHistorySnapshot ? undefined : this.projector?.snapshotText();
    this.ready = false;
    try {
      let history: unknown;
      for (let attempt = 0; ; attempt++) {
        const start = this.bufferedNotifications.length;
        history = await readCodexHistoryPage(this.transport, this.threadId!);
        if (!this.uncertainHistorySnapshot || !historyOverlapsNotifications(history, this.threadId!, this.bufferedNotifications.slice(start))) break;
        if (attempt === 2) throw new Error('Codex child history is changing during snapshot reads. Reopen the child to retry.');
      }
      if (!isRecord(history) || !isRecord(history.thread) || history.thread.id !== this.threadId) throw new Error('Codex child history is unavailable');
      this.images?.stop();
      this.setThreadFromResponse(history, 'thread/read');
      this.olderHistoryCursor = readString(history.historyCursor);
      this.liveQueue.clear();
      this.preReadyEvents.length = 0;
      for (const pending of this.pendingInteractions.values()) this.emitInteractionRequested(pending.request);
      this.finishBootstrap(
        projectCodexThreadHistory(history, this.threadId!, { images: this.images, cwd: this.config.cwd, diagnostic: line => this.transport.diagnose(line) }),
        collectCodexThreadHistoryItems(history, this.threadId!),
        priorText, false, history,
      );
      this.historyRefreshNeeded = false;
      this.uncertainHistorySnapshot = false;
    } catch (error) {
      this.ready = true;
      throw error;
    }
  }

  private refreshInputCapabilities(): void {
    if (this.acceptsDirectInput) { this.capabilities.imageInput = IMAGE_INPUT_CAPABILITIES; this.capabilities.resourceInput = RESOURCE_INPUT_CAPABILITIES; }
    else { delete this.capabilities.imageInput; delete this.capabilities.resourceInput; }
    for (const key of ['sendMessage', 'steer', 'cancel', 'sessionSettings', 'commands'] as const) this.capabilities[key] = this.acceptsDirectInput;
    this.capabilities.planning = this.acceptsDirectInput && this.planningModes !== undefined && (this.ownsRuntime || !!this.config.model);
    this.capabilities.interactions.planApproval = this.acceptsDirectInput && this.planningModes !== undefined && (this.ownsRuntime || !!this.config.model);
  }

  private restoreInteractions(): void {
    Object.assign(this.capabilities.interactions, CODEX_CAPABILITIES.interactions);
    this.capabilities.interactions.planApproval = this.acceptsDirectInput && this.planningModes !== undefined && (this.ownsRuntime || !!this.config.model);
  }

  private async refreshNativeInputCapabilities(): Promise<void> {
    const revision = ++this.inputCapabilitiesRevision;
    try {
      const response = await this.transport.request('thread/read', { threadId: this.threadId, includeTurns: false });
      if (revision !== this.inputCapabilitiesRevision || this.disposed || this.transportFailure || this.runtimeStatus === 'closed') return;
      if (!isRecord(response) || !isRecord(response.thread) || response.thread.id !== this.threadId
        || readThreadRuntimeStatus(response.thread.status) === 'closed') return;
      this.acceptsDirectInput = response.thread.canAcceptDirectInput === true;
      this.restoreInteractions();
      this.refreshInputCapabilities();
      if (this.ready) this.emitRuntimeUpdate();
    } catch {
      // Input remains disabled until the native thread confirms its eligibility.
    }
  }

  private disableInteractions(): void {
    for (const key of Object.keys(this.capabilities.interactions) as Array<keyof AgentCapabilities['interactions']>) this.capabilities.interactions[key] = false;
  }

  private assertDirectInput(): void {
    this.assertOpen();
    this.runtime.assertConnected();
    if (!this.acceptsDirectInput) throw new AgentOperationRejectedError('operation_rejected', 'Codex native child does not accept direct input.');
    if (this.runtimeStatus === 'closed') throw new AgentOperationRejectedError('operation_rejected', 'Codex session is closed');
  }

  static async create(
    transport: CodexAppServerTransport,
    config: AgentSessionConfig,
    collaborationMode?: 'plan',
    codexHome?: string,
    restrictedNative = false,
    recoveryPlan?: CodexSharedRecoveryPlan,
    prepare?: (transport: CodexAppServerTransport) => Promise<void>,
  ): Promise<CodexAppServerSession> {
    const stored = toStoredConfig(config, collaborationMode);
    const session = new CodexAppServerSession(transport, stored, codexHome, undefined, restrictedNative, recoveryPlan);
    session.coordinating = !!config.execution;
    session.tools = bindAgentSessionTools(config.tools, () => session.assertOpen());
    session.bindNamespaces(config.toolNamespaces);
    const host = codexHostAccess(config.hostAccess, config.execution ? 'read_only' : stored.access, restrictedNative, await session.initialize(), config.yolo === true);
    await prepare?.(transport);
    const response = await openCodexThread(transport, 'thread/start', {
      ...(session.tools.length || session.toolNamespaces.length ? { dynamicTools: codexDynamicTools(session.tools, session.toolNamespaces) } : {}),
      config: { 'features.default_mode_request_user_input': true, ...host.config, ...executionConfig(config.execution) },
      ...host.params,
      ...(stored.model ? { model: stored.model } : {}),
      ...(stored.cwd ? { cwd: stored.cwd } : {}),
      ...(sessionInstructions(stored) ? { developerInstructions: sessionInstructions(stored) } : {}),
    });
    session.setThreadFromResponse(response, 'thread/start');
    // Codex saves a thread with its first turn, so one that never received input is lost once Codex unloads it.
    // Reading its full history saves it now; some versions save it but refuse to list zero turns.
    await transport.request('thread/read', { threadId: session.threadId, includeTurns: true })
      .catch((error: unknown) => { if (!(error instanceof CodexAppServerRpcError)) throw error; });
    session.finishBootstrap([], new Map());
    return session;
  }

  static async forkSession(
    transport: CodexAppServerTransport,
    nativeSessionId: string,
    codexHome?: string,
    restrictedNative = false,
    recoveryPlan?: CodexSharedRecoveryPlan,
  ): Promise<CodexAppServerSession> {
    const session = new CodexAppServerSession(transport, {}, codexHome, undefined, restrictedNative, recoveryPlan);
    await session.initialize();
    const boundary = await prepareNativeFork(transport, nativeSessionId);
    const response = await transport.request('thread/fork', {
      threadId: nativeSessionId, cwd: boundary.cwd, excludeTurns: true,
      config: { 'features.default_mode_request_user_input': true },
      ...sandboxParams(undefined, restrictedNative),
    });
    session.setThreadFromResponse(response, 'thread/fork');
    if (session.threadId === nativeSessionId || session.config.cwd !== boundary.cwd) throw new Error('Codex did not confirm an independent fork in the same working directory.');
    const history = await readCodexHistoryPage(transport, session.threadId!, { metadata: response });
    const turns = history.thread.turns;
    if (!Array.isArray(turns) || (turns.at(-1)?.id ?? null) !== boundary.lastTurnId
      || turns.length > 0 && !['completed', 'interrupted', 'failed'].includes(String(turns.at(-1)?.status))) {
      throw new Error('Codex did not confirm a settled inherited history boundary. Inspect the candidate before retrying.');
    }
    session.olderHistoryCursor = history.historyCursor;
    session.runtime.inspectHistory(session.threadId!, history);
    session.finishBootstrap(
      projectCodexThreadHistory(history, session.threadId!, { images: session.images, cwd: session.config.cwd, diagnostic: line => session.transport.diagnose(line) }),
      collectCodexThreadHistoryItems(history, session.threadId!), undefined, false, history,
    );
    return session;
  }

  static async forkForPromptEdit(
    transport: CodexAppServerTransport,
    target: CodexPromptEditTarget,
    codexHome?: string,
    restrictedNative = false,
    recoveryPlan?: CodexSharedRecoveryPlan,
    extensions: AgentSessionExtensions = {},
    candidateKnown?: (handle: AgentPersistenceHandle) => Promise<void>,
  ): Promise<CodexAppServerSession> {
    const session = new CodexAppServerSession(transport, { systemPrompt: extensions.systemPrompt, instructions: extensions.instructions,
      ...(extensions.access ? { access: extensions.access } : {}) }, codexHome, undefined, restrictedNative, recoveryPlan);
    session.coordinating = !!extensions.execution;
    session.tools = bindAgentSessionTools(extensions.tools, () => session.assertOpen());
    session.bindNamespaces(extensions.toolNamespaces);
    await session.initialize();
    const boundary = await preparePromptEdit(transport, target);
    const response = await openCodexThread(transport, boundary.beforeTurnId ? 'thread/fork' : 'thread/start', {
      ...(boundary.beforeTurnId ? { threadId: target.nativeSessionId, beforeTurnId: boundary.beforeTurnId, excludeTurns: true } : {}),
      ...(boundary.cwd ? { cwd: boundary.cwd } : {}),
      // Native forks inherit declarations from source metadata; only thread/start registers tools.
      ...(!boundary.beforeTurnId && (session.tools.length || session.toolNamespaces.length) ? { dynamicTools: codexDynamicTools(session.tools, session.toolNamespaces) } : {}),
      ...(sessionInstructions(session.config) ? { developerInstructions: sessionInstructions(session.config) } : {}),
      config: { 'features.default_mode_request_user_input': true, ...executionConfig(extensions.execution) },
      ...sandboxParams(extensions.execution ? 'read_only' : session.config.access, restrictedNative),
    });
    session.setThreadFromResponse(response, boundary.beforeTurnId ? 'thread/fork' : 'thread/start');
    if (session.threadId === target.nativeSessionId) throw new Error('Codex did not create an independent prompt-edit branch.');
    await candidateKnown?.(session.currentRuntimeInfo().persistence!);
    if (!boundary.beforeTurnId) {
      // Loaded full-history reads materialize an empty identity without starting a user turn.
      try {
        const materialized = await transport.request('thread/read', { threadId: session.threadId, includeTurns: true });
        if (!isRecord(materialized) || !isRecord(materialized.thread) || materialized.thread.id !== session.threadId
          || !Array.isArray(materialized.thread.turns) || materialized.thread.turns.length) throw new Error('Codex did not confirm first-prompt materialization history.');
      } catch (error) {
        // Some stores materialize the identity while rejecting zero-turn listing. Verification still fails closed.
        if (!(error instanceof CodexAppServerRpcError) || error.code !== -32601) throw error;
      }
      session.finishBootstrap([], new Map()); return session;
    }
    const history = await readCodexHistoryPage(transport, session.threadId!, { metadata: response });
    // Unknown native versions may ignore optional fork fields. Verify the actual result before exposing it.
    const turns = history.thread.turns;
    if (!Array.isArray(turns) || turns.at(-1)?.id !== boundary.previousTurnId) {
      throw new Error('Codex did not confirm the prompt-edit boundary. The source was not modified; inspect the new branch before retrying.');
    }
    session.olderHistoryCursor = history.historyCursor;
    session.runtime.inspectHistory(session.threadId!, history);
    session.finishBootstrap(
      projectCodexThreadHistory(history, session.threadId!, { images: session.images, cwd: session.config.cwd, diagnostic: line => session.transport.diagnose(line) }),
      collectCodexThreadHistoryItems(history, session.threadId!),
      undefined, false, history,
    );
    return session;
  }

  static async resume(
    transport: CodexAppServerTransport,
    handle: AgentPersistenceHandle,
    collaborationMode?: 'plan',
    codexHome?: string,
    restrictedNative = false,
    recoveryPlan?: CodexSharedRecoveryPlan,
    extensions: AgentSessionExtensions = {},
    toolBridge?: CodexToolBridge,
    hostAccess?: AgentSessionHostAccess,
    prepare?: (transport: CodexAppServerTransport) => Promise<void>,
  ): Promise<CodexAppServerSession> {
    const bridged: { registration?: CodexToolBridgeRegistration } = {};
    try { return await CodexAppServerSession.resumeThread(transport, handle, collaborationMode, codexHome, restrictedNative, recoveryPlan, extensions, toolBridge, bridged, hostAccess, prepare); }
    catch (error) { bridged.registration?.release(); throw error; }
  }

  private static async resumeThread(
    transport: CodexAppServerTransport,
    handle: AgentPersistenceHandle,
    collaborationMode: 'plan' | undefined,
    codexHome: string | undefined,
    restrictedNative: boolean,
    recoveryPlan: CodexSharedRecoveryPlan | undefined,
    extensions: AgentSessionExtensions,
    toolBridge: CodexToolBridge | undefined,
    bridged: { registration?: CodexToolBridgeRegistration },
    hostAccess: AgentSessionHostAccess | undefined,
    prepare: ((transport: CodexAppServerTransport) => Promise<void>) | undefined,
  ): Promise<CodexAppServerSession> {
    if (handle.providerId !== PROVIDER_ID) {
      throw new Error(`Cannot resume ${handle.providerId} with the Codex provider`);
    }
    const stored = { ...parseStoredConfig(handle.opaque), ...(extensions.systemPrompt ? { systemPrompt: extensions.systemPrompt } : {}),
      ...(extensions.instructions !== undefined ? { instructions: extensions.instructions } : {}), ...(collaborationMode ? { collaborationMode } : {}),
      ...(extensions.access ? { access: extensions.access } : {}) };
    const session = new CodexAppServerSession(transport, stored, codexHome, undefined, restrictedNative, recoveryPlan);
    session.coordinating = !!extensions.execution;
    session.tools = bindAgentSessionTools(extensions.tools, () => session.assertOpen());
    session.bindNamespaces(extensions.toolNamespaces);
    session.threadId = handle.sessionId;
    session.runtime.registerRoot(handle.sessionId);
    const initialization = await session.initialize();
    const host = codexHostAccess(hostAccess, extensions.execution ? 'read_only' : stored.access, restrictedNative, initialization);
    await prepare?.(transport);
    const expectedNativeSettings = stored.nativeSettings ? structuredClone(stored.nativeSettings) : undefined;
    const preparedCollaborationMode = stored.collaborationMode;
    let hydrateEmpty = false;
    if (expectedNativeSettings) {
      try {
        const page = await transport.request('thread/turns/list', { threadId: handle.sessionId, limit: 1, itemsView: 'summary' });
        if (!isRecord(page) || !Array.isArray(page.data) || !Object.hasOwn(page, 'nextCursor')) {
          throw new AgentOperationRejectedError('native_evidence_readback_failed', 'Codex did not confirm successor history.');
        }
        hydrateEmpty = page.data.length === 0 && !page.nextCursor;
      } catch (error) {
        if (!(error instanceof CodexAppServerRpcError) || error.code !== -32601) throw error;
        hydrateEmpty = true;
      }
    }
    if (toolBridge && session.toolNamespaces.length) {
      // Namespaces the thread did not declare when it started reach it as MCP servers, which Codex loads on every resume.
      const declared = await declaredNamespacesOf(transport, handle.sessionId);
      const names = session.toolNamespaces.map(namespace => namespace.name).filter(name => !declared?.has(name) && bridgeableNamespace(name));
      if (names.length) bridged.registration = await toolBridge.register(names, () => session.toolNamespaces);
      session.releaseToolBridge = () => bridged.registration?.release();
    }
    // On a loaded thread even a default feature override can reset the native terminal manager.
    // Keep its existing settings when rejoining it, but never omit required Host, tool or role configuration.
    const rejoin = recoveryPlan && !extensions.execution && !bridged.registration && !Object.keys(host.config).length
      && await session.background.hasLoadedTerminals();
    const resumeThread = (servers?: Record<string, unknown>, policy = host) => transport.request('thread/resume', {
      threadId: handle.sessionId,
      excludeTurns: !hydrateEmpty,
      ...(rejoin && policy === host ? {} : { config: { 'features.default_mode_request_user_input': true, ...servers, ...policy.config, ...executionConfig(extensions.execution) } }),
      ...policy.params,
      ...(stored.cwd ? { cwd: stored.cwd } : {}),
      ...(!expectedNativeSettings && stored.model ? { model: stored.model } : {}),
      ...(sessionInstructions(stored) ? { developerInstructions: sessionInstructions(stored) } : {}),
    });
    const resumed = await resumeThread(bridged.registration?.config).catch((error: unknown) => {
      // A server of the same name in the user's Codex config makes the overrides invalid: open the session without them.
      if (!bridged.registration || !(error instanceof CodexAppServerRpcError) || !error.message.includes('mcp_servers')) throw error;
      bridged.registration.release(); bridged.registration = undefined;
      return resumeThread();
    }).catch(async (error: unknown) => {
      // Older handles can retain only the native id. The saved profile name does not identify its write scope.
      if (!(error instanceof CodexAppServerRpcError) || error.code !== -32600 || Object.keys(host.params).length
        || !error.message.startsWith('failed to load configuration: Could not load saved permission profile `' + HOST_ACCESS_PROFILE + '`: ')
        || !error.message.endsWith('Select a permission profile explicitly to continue.')) throw error;
      const policy = codexHostAccess(hostAccess, 'read_only', restrictedNative, initialization);
      const recovered = await resumeThread(bridged.registration?.config, policy);
      if (!isRecord(recovered) || !isRecord(recovered.thread) || recovered.thread.id !== handle.sessionId
        || recovered.approvalPolicy !== 'never' || !isRecord(recovered.sandbox) || recovered.sandbox.type !== 'readOnly'
        || ('sandbox' in policy.params ? recovered.sandbox.networkAccess !== false
          : !isRecord(recovered.activePermissionProfile) || recovered.activePermissionProfile.id !== HOST_ACCESS_PROFILE
            || recovered.activePermissionProfile.extends !== ':read-only')) throw error;
      stored.access = 'read_only';
      return recovered;
    }).catch((error: unknown) => {
      if (error instanceof CodexAppServerRpcError && error.code === -32600
        && error.message === `thread ${handle.sessionId} already has an active writer`) {
        throw new AgentSessionInUseError('This session is in use by another Codex client. Close the original Codex client, then try opening this session again.', { reason: 'writer_elsewhere' });
      }
      throw sessionLookupError(error, handle.sessionId, 'thread/resume');
    });
    session.setThreadFromResponse(resumed, 'thread/resume');
    if (hydrateEmpty) {
      if (!isRecord(resumed) || !isRecord(resumed.thread) || !Array.isArray(resumed.thread.turns)) {
        throw new AgentOperationRejectedError('native_evidence_readback_failed', 'Codex did not confirm successor history.');
      }
      if (resumed.thread.turns.length === 0 && expectedNativeSettings && codexEvidenceJson(session.nativeSettings) !== codexEvidenceJson(expectedNativeSettings)) {
        await updateCodexEvidenceSettings(transport, handle.sessionId, expectedNativeSettings, listener => {
          session.nativeSettingsObservers.add(listener);
          return () => session.nativeSettingsObservers.delete(listener);
        });
      }
    }
    const statusRevision = session.statusRevision;
    const history = hydrateEmpty && isRecord(resumed) && isRecord(resumed.thread) && Array.isArray(resumed.thread.turns)
      ? { thread: resumed.thread, historyCursor: undefined }
      : await readCodexHistoryPage(transport, handle.sessionId, { metadata: resumed });
    session.olderHistoryCursor = history.historyCursor;
    if (session.statusRevision === statusRevision && isRecord(history) && isRecord(history.thread)) {
      const thread = history.thread;
      const active = Array.isArray(thread.turns)
        ? [...thread.turns].reverse().find(turn => isRecord(turn) && turn.status === 'inProgress') : undefined;
      session.activeTurnId = isRecord(active) ? readString(active.id) : undefined;
      session.runtimeStatus = readThreadRuntimeStatus(thread.status)
        ?? (session.activeTurnId ? 'running' : session.runtimeStatus);
      session.latestFailure = latestCodexTurnFailure(history);
    }
    session.runtime.inspectHistory(handle.sessionId, history);
    session.finishBootstrap(
      projectCodexThreadHistory(history, handle.sessionId, { images: session.images, cwd: session.config.cwd, diagnostic: line => session.transport.diagnose(line) }),
      collectCodexThreadHistoryItems(history, handle.sessionId),
      undefined, false, history,
    );
    // A thread opened again keeps the goal it had, which arrives as a runtime update; a new one cannot have one.
    void session.loadGoal();
    if (hydrateEmpty && Array.isArray(history.thread.turns) && history.thread.turns.length === 0 && preparedCollaborationMode) {
      await session.setPlanning(true);
    }
    return session;
  }

  observe(): AsyncIterable<ProviderStreamItem> {
    this.assertOpen();
    if (this.observing) throw new Error('Codex session observation already has a consumer');
    this.observing = true;
    const initial = this.initialItems;
    const snapshot = this.initialHistorySnapshot;
    const queue = this.liveQueue;
    const session = this;
    return {
      async *[Symbol.asyncIterator]() {
        const boundary = initial.findIndex(item => item.type === 'history_boundary');
        if (boundary >= 0 && snapshot) {
          const history = initial.slice(0, boundary).filter((item): item is ProviderObservation => item.type === 'observation');
          const supplemented = await session.communicationHistory.supplement(snapshot, history);
          if (session.disposed || session.released || session.liveQueue !== queue) return;
          for (const item of supplemented) yield item;
          for (const item of initial.slice(boundary)) yield item;
        } else {
          for (const item of initial) yield item;
        }
        for await (const item of queue) {
          if (item.type === 'timeline_replacement') {
            const native = session.replacementHistorySnapshots.get(item);
            const observations = await session.communicationHistory.supplement(native, item.observations);
            if (session.disposed || session.released || session.liveQueue !== queue) return;
            yield { ...item, observations };
          } else yield item;
        }
      },
    };
  }

  async sendMessage(text: string, options?: AgentMessageOptions): Promise<AgentInputAcceptance | void> {
    return this.sendMessageContent([{ type: 'text', text }], options);
  }

  async sendMessageContent(parts: readonly AgentInputPart[], options?: AgentMessageOptions): Promise<AgentInputAcceptance | void> {
    this.assertMessageReady();
    if (options?.delivery === 'next_turn') throw new AgentOperationRejectedError('operation_rejected', 'Codex does not support next-turn message delivery.');
    if (this.sendingMessage) throw new AgentOperationRejectedError('operation_rejected', 'A Codex message is already being submitted.');
    this.sendingMessage = true;
    this.nativeEvidence.invalidate();
    const accept = (value: AgentInputAcceptance | void) => { if (value) options?.onAcceptance?.(value); return value; };
    try {
      const input = await prepareAgentOperation(() => codexMessageInput(parts));
      this.assertMessageReady();
      if (!this.activeTurnId) return accept(await this.startTurn(input, undefined, undefined, options?.inputId));
      let expectedTurnId = this.activeTurnId;
      for (let attempt = 0; ; attempt += 1) {
        const revision = this.statusRevision;
        const activity = this.activityRevision;
        try {
          return await this.steerTurn(input, expectedTurnId, options);
        } catch (error) {
          if (!(error instanceof CodexAppServerRpcError) || error.code !== -32602) throw error;
          this.assertMessageReady();
          if (this.activityRevision !== activity) throw error;
          if (error.message === 'no active turn to steer') {
            // A native rejection confirms non-delivery, but a newer turn notification wins.
            if (this.activeTurnId && this.activeTurnId !== expectedTurnId) throw error;
            if (this.runtimeStatus === 'failed' || this.runtimeStatus === 'closed'
              || (this.statusRevision !== revision && this.runtimeStatus !== 'idle')) throw error;
            this.activeTurnId = undefined;
            this.runtimeStatus = 'idle';
            this.statusRevision += 1;
            this.emitRuntimeUpdate();
            this.assertMessageReady();
            return accept(await this.startTurn(input, undefined, undefined, options?.inputId));
          }
          const mismatch = /^expected active turn id `([^`]+)` but found `([^`]+)`$/.exec(error.message);
          if (attempt > 0 || !mismatch || mismatch[1] !== expectedTurnId || mismatch[2] === expectedTurnId || this.statusRevision !== revision) throw error;
          expectedTurnId = mismatch[2]!;
          this.activeTurnId = expectedTurnId;
          this.runtimeStatus = 'running';
          this.statusRevision += 1;
          this.emitRuntimeUpdate();
        }
      }
    } finally { this.sendingMessage = false; this.notifySettingReadiness(); }
  }

  private assertMessageReady(): void {
    this.assertDirectInput();
    if (this.commandInteractions.pending || (!this.activeTurnId && this.pendingInteractions.size > 0)) throw new AgentOperationRejectedError('operation_rejected', 'Codex has pending interactions');
    if (this.executingCommand) throw new AgentOperationRejectedError('operation_rejected', 'A Codex command is active');
    if (this.changingSetting || this.startingTurn) throw new AgentOperationRejectedError('operation_rejected', 'A Codex turn or setting change is already active');
  }

  async steer(text: string, options?: AgentMessageOptions): Promise<AgentInputAcceptance | void> {
    this.assertDirectInput();
    if (!this.activeTurnId) throw new AgentOperationRejectedError('operation_rejected', 'Codex has no active turn.');
    if (!text.trim()) throw new AgentOperationRejectedError('operation_rejected', 'Codex message must not be empty.');
    return this.steerTurn(codexMessageInput([{ type: 'text', text }]), this.activeTurnId, options);
  }

  private async steerTurn(input: CodexInput[], expectedTurnId: string, options?: AgentMessageOptions): Promise<AgentInputAcceptance | void> {
    this.nativeEvidence.invalidate();
    // Codex keeps the client's id of an input and lists it as the history row's `clientId`, so a reread can settle it (gap 5).
    const clientUserMessageId = options?.inputId ?? randomUUID();
    const pending: SteerInputAcceptance = { turnId: expectedTurnId, input, handled: false, onAcceptance: options?.onAcceptance };
    this.steerInputAcceptances.set(clientUserMessageId, pending);
    try {
      const result = await this.transport.request('turn/steer', { threadId: this.threadId, expectedTurnId, clientUserMessageId, input });
      if (pending.handled) return { disposition: 'handled' };
      // A steer receipt confirms native queue admission, not consumption by the active turn.
      if (!isRecord(result) || result.turnId !== expectedTurnId) return;
      this.notifySteerAcceptance(pending, 'queued');
      return { disposition: 'queued' };
    } catch (error) {
      if (pending.handled) return { disposition: 'handled' };
      if (error instanceof CodexAppServerRpcError && error.code === -32602) this.steerInputAcceptances.delete(clientUserMessageId);
      throw error;
    } finally {
      if (!options?.onAcceptance) this.steerInputAcceptances.delete(clientUserMessageId);
    }
  }

  private notifySteerAcceptance(pending: SteerInputAcceptance, disposition: AgentInputAcceptance['disposition']): void {
    if (this.disposed || this.released) return;
    try { pending.onAcceptance?.({ disposition }); } catch { /* An observer cannot change native input acceptance. */ }
  }

  private observeSteerInput(method: string, params: unknown): void {
    if (this.disposed || this.released || method !== 'item/started' || !isRecord(params) || params.threadId !== this.threadId || !isRecord(params.item)) return;
    const item = params.item, clientId = readString(item.clientId);
    if (item.type !== 'userMessage' || !readString(item.id) || !clientId) return;
    const pending = this.steerInputAcceptances.get(clientId);
    if (!pending || params.turnId !== pending.turnId || !isDeepStrictEqual(item.content, pending.input)) return;
    pending.handled = true;
    this.steerInputAcceptances.delete(clientId);
    this.notifySteerAcceptance(pending, 'handled');
  }

  async cancel(): Promise<void> {
    this.assertDirectInput();
    if (!this.activeTurnId) throw new AgentOperationRejectedError('operation_rejected', 'Codex has no active turn.');
    this.nativeEvidence.invalidate();
    await this.transport.request('turn/interrupt', { threadId: this.threadId, turnId: this.activeTurnId });
  }

  private async startTurn(message: string | CodexInput[], skill?: { name: string; path: string }, evidence?: AgentPreparedTextInput, inputId?: string): Promise<AgentInputAcceptance | void> {
    this.assertDirectInput();
    if (!this.threadId) throw new AgentOperationRejectedError('operation_rejected', 'Codex session has no thread');
    if (typeof message === 'string' && !message.trim() && !skill) throw new AgentOperationRejectedError('operation_rejected', 'Codex message must not be empty');
    const input: CodexInput[] = typeof message === 'string' ? (message ? [{ type: 'text', text: message, text_elements: [] }] : []) : message;
    if (!input.length && !skill) throw new AgentOperationRejectedError('operation_rejected', 'Codex message must not be empty');
    if (this.changingSetting || this.startingTurn || this.runtimeStatus === 'running') throw new AgentOperationRejectedError('operation_rejected', 'A Codex turn is already active');
    const collaborationMode = this.hasPendingModelSetting ? undefined : this.buildCollaborationMode();
    const statusRevision = this.statusRevision;
    this.nativeEvidence.invalidate();
    this.startingTurn = true;
    try {
      const result = await this.transport.request('turn/start', {
        threadId: this.threadId,
        input: [...(skill ? [{ type: 'skill', ...skill }] : []), ...input],
        ...(!this.hasPendingModelSetting && this.config.model ? { model: this.config.model } : {}),
        ...(!this.hasPendingModelSetting && this.config.reasoningEffort ? { effort: this.config.reasoningEffort } : {}),
        ...(collaborationMode ? { collaborationMode } : {}),
        ...(evidence ? { ...codexEvidenceTurnSettings(evidence), clientUserMessageId: evidence.inputId } : inputId ? { clientUserMessageId: inputId } : {}),
      });
      if (statusRevision === this.statusRevision && isRecord(result) && isRecord(result.turn) && readString(result.turn.id)) {
        this.runtimeStatus = 'running';
        this.activeTurnId = readString(result.turn.id);
        this.statusRevision += 1;
        this.emitRuntimeUpdate();
      }
      if (isRecord(result) && isRecord(result.turn) && readString(result.turn.id) && result.turn.status === 'inProgress') return { disposition: 'started' };
    } finally {
      this.startingTurn = false;
      this.notifySettingReadiness();
    }
  }

  private notifySettingReadiness(): void {
    if (!this.settingRetryNeeded || this.changingSetting || this.startingTurn || this.sendingMessage || this.disposed) return;
    this.settingRetryNeeded = false;
    this.emitRuntimeUpdate();
  }

  private get hasPendingModelSetting(): boolean {
    return this.pendingSettings.has('model') || this.pendingSettings.has('effort');
  }

  async setSessionSetting(id: string, value: string): Promise<void | { status: 'pending' | 'deferred' }> {
    if (this.executingCommand || this.commandInteractions.pending) throw new AgentOperationRejectedError('operation_rejected', 'Codex has pending command interactions or message submission');
    return this.applySessionSetting(id, value, false);
  }

  private async applySessionSetting(id: string, value: string, waitForConfirmation = true): Promise<void | { status: 'pending' | 'deferred' }> {
    this.assertDirectInput();
    if (this.permissionsLocked && this.settings.describe(this.config.model, this.config.reasoningEffort).some(setting => setting.id === id && setting.category === 'permissions')) {
      throw new AgentOperationRejectedError('operation_rejected', this.config.access === 'read_only' ? READ_ONLY_PERMISSIONS : 'Native permission settings are locked by local Host policy.');
    }
    const modelSetting = id === 'model' || id === 'effort';
    const liveTurnId = !waitForConfirmation && modelSetting ? this.activeTurnId : undefined;
    const liveSettings = liveTurnId && this.liveTurnSettings?.turnId === liveTurnId ? this.liveTurnSettings : undefined;
    const effectiveModel = liveSettings?.model ?? this.config.model;
    const effectiveEffort = liveSettings?.effort ?? this.config.reasoningEffort;
    const patch = this.settings.patch(id, value, effectiveModel, effectiveEffort);
    if (waitForConfirmation) {
      if (this.changingSetting || this.startingTurn || this.runtimeStatus !== 'idle' || this.activeTurnId) throw new AgentOperationRejectedError('operation_rejected', 'Codex settings can only change while idle.');
      if (this.pendingInteractions.size > 0) throw new AgentOperationRejectedError('operation_rejected', 'Codex settings cannot change with pending interactions.');
    } else {
      if (this.changingSetting || this.startingTurn || this.sendingMessage || (!liveTurnId && (this.pendingSettings.has(id) || (modelSetting && this.hasPendingModelSetting)))) {
        this.settingRetryNeeded = true;
        return { status: 'deferred' };
      }
      if (this.runtimeStatus === 'closed' || this.runtimeStatus === 'failed') throw new AgentOperationRejectedError('operation_rejected', 'Codex settings require an available session.');
    }
    if (!waitForConfirmation && modelSetting && (this.runtimeStatus === 'running' || this.runtimeStatus === 'waiting' || liveTurnId)
      && (!liveTurnId || this.liveSettingsUnsupported || this.unavailableSettingsTurnId === liveTurnId)) return { status: 'deferred' };
    const collaborationMode = modelSetting ? this.buildCollaborationMode() : undefined;
    if (collaborationMode) {
      patch.collaborationMode = { ...collaborationMode, settings: { ...collaborationMode.settings,
        ...(effectiveModel ? { model: effectiveModel } : {}),
        ...(effectiveEffort ? { reasoning_effort: effectiveEffort } : {}),
        ...(typeof patch.model === 'string' ? { model: patch.model } : {}),
        ...(typeof patch.effort === 'string' ? { reasoning_effort: patch.effort } : {}),
      } };
    }
    if (!liveTurnId && this.settings.describe(this.config.model, this.config.reasoningEffort).find((setting) => setting.id === id)?.value === value) return;
    this.changingSetting = true;
    this.nativeEvidence.invalidate();
    if (!waitForConfirmation) {
      let liveApplied = false;
      try {
        if (liveTurnId) {
          if (!await this.updateRunningTurnSettings(liveTurnId, patch)) return { status: 'deferred' };
          liveApplied = true;
          this.liveTurnSettings = { turnId: liveTurnId, model: typeof patch.model === 'string' ? patch.model : effectiveModel,
            effort: typeof patch.effort === 'string' ? patch.effort : effectiveEffort };
        }
        // Record the latest target before submission: returning to the old baseline can still be queued.
        const previousPending = this.pendingSettings.get(id);
        this.pendingSettings.set(id, value);
        // Future-turn settings have a separate native confirmation from live step publication.
        try { await this.transport.request('thread/settings/update', { threadId: this.threadId, ...patch }); }
        catch (error) {
          if (previousPending) this.pendingSettings.set(id, previousPending);
          else this.pendingSettings.delete(id);
          if (!liveApplied) throw error;
          throw Object.assign(new Error(`Codex accepted the setting for the current turn, but future-turn settings were not confirmed: ${error instanceof Error ? error.message : String(error)}`, { cause: error }), { code: 'native_settings_partial_failure' });
        }
        if (liveApplied || this.pendingSettings.has(id)) return { status: 'pending' };
        return;
      } finally { this.changingSetting = false; this.notifySettingReadiness(); }
    }
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let confirmation: NonNullable<typeof this.settingConfirmation>;
    const confirmed = new Promise<void>((resolve, reject) => {
      confirmation = { id, value, resolve, reject };
      this.settingConfirmation = confirmation;
      deadline = setTimeout(() => reject(new Error('Codex did not confirm the requested setting. Check the current session state before retrying.')), 10_000);
    });
    try {
      await Promise.all([this.transport.request('thread/settings/update', { threadId: this.threadId, ...patch }), confirmed]);
    } finally {
      clearTimeout(deadline);
      if (this.settingConfirmation === confirmation!) this.settingConfirmation = undefined;
      this.changingSetting = false;
      this.notifySettingReadiness();
    }
  }

  private async updateRunningTurnSettings(turnId: string, patch: Record<string, unknown>): Promise<boolean> {
    let result: unknown;
    try {
      result = await this.transport.request('turn/settings/update', {
        threadId: this.threadId, turnId,
        ...(typeof patch.model === 'string' ? { model: patch.model } : {}),
        ...(typeof patch.effort === 'string' ? { effort: patch.effort } : {}),
      });
    } catch (error) {
      if (error instanceof CodexAppServerRpcError && (error.code === -32601
        || (error.code === -32600 && error.message.includes('require the step_model_switching feature')))) {
        this.liveSettingsUnsupported = true;
        return false;
      }
      throw error;
    }
    if (isRecord(result) && result.status === 'applied') return true;
    if (isRecord(result) && result.status === 'targetUnavailable') {
      this.unavailableSettingsTurnId = turnId;
      return false;
    }
    throw Object.assign(new Error('Codex did not confirm the current-turn update. Future-turn settings were not submitted.'), { code: 'native_live_settings_unconfirmed' });
  }

  async setPlanning(active: boolean): Promise<void> {
    this.nativeEvidence.invalidate();
    this.assertDirectInput();
    if (this.hasPendingModelSetting) throw new AgentOperationRejectedError('operation_rejected', 'Codex has pending model settings.');
    if (!this.capabilities.planning) throw new AgentOperationRejectedError('operation_rejected', 'Codex planning control is unsupported.');
    if (this.executingCommand || this.commandInteractions.pending || this.sendingMessage) throw new AgentOperationRejectedError('operation_rejected', 'Codex has pending command interactions or message submission');
    if (this.changingSetting || this.startingTurn || this.runtimeStatus !== 'idle') throw new AgentOperationRejectedError('operation_rejected', 'Codex planning can only change while idle.');
    if (this.pendingInteractions.size > 0) throw new AgentOperationRejectedError('operation_rejected', 'Codex planning cannot change with pending interactions.');
    this.collaborationModeSelected = true;
    if (active) this.config.collaborationMode = 'plan';
    else delete this.config.collaborationMode;
    this.emitRuntimeUpdate();
  }

  private buildCollaborationMode(): { mode: string; settings: { model: string; reasoning_effort: string | null; developer_instructions: string | null } } | undefined {
    if (!this.planningModes || (!this.ownsRuntime && !this.collaborationModeSelected && !this.config.collaborationMode)) return undefined;
    const selected = this.config.collaborationMode === 'plan' ? this.planningModes.plan : this.planningModes.normal;
    const model = this.config.model ?? selected.model;
    if (!model) throw new AgentOperationRejectedError('operation_rejected', 'Codex collaboration mode requires a model');
    return {
      mode: selected.mode,
      settings: {
        model,
        reasoning_effort: this.config.reasoningEffort ?? selected.reasoningEffort ?? null,
        developer_instructions: [selected.developerInstructions, sessionInstructions(this.config)].filter(Boolean).join('\n\n') || null,
      },
    };
  }

  async respondToInteraction(requestId: string, response: AgentInteractionResponse): Promise<void> {
    this.nativeEvidence.invalidate();
    this.assertOpen();
    this.runtime.assertConnected();
    if (await this.commandInteractions.respond(requestId, response)) return;
    const pending = this.pendingInteractions.get(requestId);
    if (!pending) throw new AgentOperationRejectedError('operation_rejected', `No pending Codex interaction ${requestId}`);
    if (pending.kind !== response.kind) {
      throw new AgentOperationRejectedError('operation_rejected', `Codex interaction ${requestId} requires a ${pending.kind} response`);
    }
    if (response.kind === 'plan_approval' && response.action !== 'reject' && 'feedback' in response) throw new AgentOperationRejectedError('operation_rejected', 'Codex approval cannot contain revision feedback.');
    validateInteractionResponse(pending.request, response);
    if (pending.request.kind === 'plan_approval' && response.kind === 'plan_approval') {
      await this.respondToPlan(pending.request, response);
      return;
    }
    const nativeResponse = pending.respond(response);
    this.pendingInteractions.delete(requestId);
    if (this.threadId) this.runtime.sessionChanged(this.threadId);
    pending.resolve(nativeResponse);
    this.emitInteractionResolved(requestId, redactInteractionResponse(pending.request, response), pending.identityKey);
  }

  async listCommands(): Promise<AgentCommand[]> {
    this.assertOpen();
    const commands = await discoverCodexCommands(this.transport, this.config.cwd, this.codexHome);
    return commands.filter(command => !this.permissionsLocked || command.descriptor.id !== 'permissions').map(({ descriptor }) => descriptor);
  }

  async executeCommand(id: string, args: string): Promise<AgentCommandResult> {
    this.nativeEvidence.invalidate();
    if (id === CODEX_GOAL_COMMAND) return this.executeGoalCommand(args);
    this.assertCommandIdle();
    if (this.permissionsLocked && id === 'permissions') throw new AgentOperationRejectedError('operation_rejected', this.config.access === 'read_only' ? READ_ONLY_PERMISSIONS : 'Native permission commands are locked by local Host policy.');
    if (this.executingCommand) throw new AgentOperationRejectedError('operation_rejected', 'A Codex command is already active.');
    if (this.commandInteractions.pending) throw new AgentOperationRejectedError('operation_rejected', 'Codex has pending command interactions.');
    this.executingCommand = true;
    try {
      const command = (await prepareAgentOperation(() => discoverCodexCommands(this.transport, this.config.cwd, this.codexHome))).find(({ descriptor }) => descriptor.id === id);
      this.assertCommandIdle();
      if (!command) throw new AgentOperationRejectedError('operation_rejected', 'Codex command is unavailable. Refresh the command directory.');
      if (command.type === 'skill') await this.startTurn(args, { name: command.name, path: command.path });
      else if (command.type === 'prompt') await this.startTurn(await prepareAgentOperation(() => expandCodexPrompt(command.body, args)));
      else {
        if (args.trim()) throw new AgentOperationRejectedError('operation_rejected', 'This Codex command does not accept arguments.');
        if (id === 'compact') await this.transport.request('thread/compact/start', { threadId: this.threadId });
        else {
          await prepareAgentOperation(() => this.settings.discover(this.transport));
          this.assertCommandIdle();
          if (id === 'model') this.openSettingQuestion('model', true);
          else this.openPermissionsQuestion();
        }
      }
      return {};
    } finally { this.executingCommand = false; }
  }

  /**
   * `/goal` acts on the thread's goal, which a running turn works toward, so it runs while a turn runs: pausing or clearing is
   * what a person does to a goal in progress. What the person sets here is theirs (`origin: user`), never the model's.
   */
  private async executeGoalCommand(args: string): Promise<AgentCommandResult> {
    this.assertDirectInput();
    if (this.config.access === 'read_only') throw new AgentOperationRejectedError('operation_rejected', READ_ONLY_PERMISSIONS);
    const request = parseGoalRequest(args);
    if ('error' in request) throw new AgentOperationRejectedError('operation_rejected', request.error);
    try {
      if (request.kind === 'show') { await this.loadGoal(); return { text: describeGoal(this.goal) }; }
      await this.requestGoal('user', request.kind === 'edit' ? { kind: 'set', objective: request.objective } : request);
    } catch (error) {
      if (error instanceof CodexAppServerRpcError) throw new AgentOperationRejectedError('operation_rejected', error.message);
      throw error;
    }
    return {};
  }

  /** A bot's goal tool sets, pauses, resumes or clears the thread's goal: Codex marks it automatic, so the person's own goal is never the model's to change. */
  async setGoal(request: AgentGoalRequest): Promise<void> {
    this.assertDirectInput();
    if (this.config.access === 'read_only') throw new AgentOperationRejectedError('operation_rejected', READ_ONLY_PERMISSIONS);
    if (request.kind === 'set' && request.objective.length > MAX_GOAL_OBJECTIVE) throw new AgentOperationRejectedError('operation_rejected', `A goal objective is at most ${MAX_GOAL_OBJECTIVE} characters.`);
    try { await this.requestGoal('automatic', request); } catch (error) {
      if (error instanceof CodexAppServerRpcError) throw new AgentOperationRejectedError('operation_rejected', error.message);
      throw error;
    }
  }

  private async requestGoal(origin: 'user' | 'automatic', request: AgentGoalRequest): Promise<void> {
    const threadId = this.threadId;
    if (!threadId) throw new AgentOperationRejectedError('operation_rejected', 'Codex session has no thread yet.');
    if (request.kind === 'clear') { await this.transport.request('thread/goal/clear', { threadId, origin }); return; }
    const params = request.kind === 'pause' ? { status: 'paused' } : request.kind === 'resume' ? { status: 'active' }
      : { objective: request.objective, ...(request.tokenBudget !== undefined ? { tokenBudget: request.tokenBudget } : {}) };
    const answer = await this.transport.request('thread/goal/set', { threadId, origin, ...params });
    this.setGoal_(isRecord(answer) ? codexGoalOf(answer.goal) : undefined);
  }

  /** Reads the thread's goal from Codex; a Codex without goals leaves the thread with none. */
  private async loadGoal(): Promise<void> {
    const revision = this.goalRevision;
    const threadId = this.threadId;
    if (!threadId) return;
    let answer: unknown;
    try { answer = await this.transport.request('thread/goal/get', { threadId }); } catch { return; }
    if (revision === this.goalRevision && !this.disposed) this.setGoal_(isRecord(answer) ? codexGoalOf(answer.goal) : undefined);
  }

  private setGoal_(goal: AgentSessionGoal | undefined): void {
    this.goalRevision++;
    if (isDeepStrictEqual(goal, this.goal)) return;
    this.goal = goal;
    if (this.ready && !this.disposed) this.emitRuntimeUpdate();
  }

  private assertCommandIdle(): void {
    this.assertDirectInput();
    if (this.hasPendingModelSetting) throw new AgentOperationRejectedError('operation_rejected', 'Codex has pending model settings.');
    if (this.changingSetting || this.startingTurn || this.sendingMessage || this.activeTurnId || this.runtimeStatus !== 'idle') throw new AgentOperationRejectedError('operation_rejected', 'Codex commands require an idle session.');
    if (this.pendingInteractions.size > 0) throw new AgentOperationRejectedError('operation_rejected', 'Codex has pending native interactions.');
  }

  private openSettingQuestion(id: string, followWithEffort = false): void {
    const setting = this.settings.describe(this.config.model, this.config.reasoningEffort).find((item) => item.id === id);
    if (!setting?.mutable || !setting.options.length) throw new AgentOperationRejectedError('operation_rejected', 'Codex setting is unavailable.');
    this.openCommandQuestion(setting, async (value) => {
      this.assertCommandIdle();
      await prepareAgentOperation(() => this.settings.discover(this.transport));
      await this.applySessionSetting(id, value);
      if (followWithEffort) {
        const effort = this.settings.describe(this.config.model, this.config.reasoningEffort).find((item) => item.id === 'effort');
        if (effort?.mutable && effort.options.length) this.openSettingQuestion('effort');
      }
    });
  }

  private openPermissionsQuestion(): void {
    const available = this.settings.describe(this.config.model, this.config.reasoningEffort).filter((setting) => setting.category === 'permissions' && setting.mutable && setting.options.length);
    if (!available.length) throw new AgentOperationRejectedError('operation_rejected', 'Codex permission settings are unavailable.');
    this.openCommandQuestion({
      id: 'permissions', category: 'permissions', label: 'Permissions', value: null, mutable: true, scope: 'session',
      options: available.map(({ id, label, description }) => ({ value: id, label, description })),
    }, async (value) => {
      this.assertCommandIdle();
      await prepareAgentOperation(() => this.settings.discover(this.transport));
      this.openSettingQuestion(value);
    });
  }

  private openCommandQuestion(setting: AgentSessionSetting, handler: (value: string) => Promise<void>): void {
    this.commandInteractions.open({ kind: 'question', questions: [{
      questionId: setting.id, header: setting.label, prompt: `Choose ${setting.label.toLowerCase()}`,
      description: [setting.value ? `Current: ${setting.options.find(({ value }) => value === setting.value)?.label ?? setting.value}.` : '', setting.description ?? ''].filter(Boolean).join(' '),
      required: true, selection: 'single', options: setting.options, allowCustomText: false, allowDismiss: true,
    }] }, async (response) => {
      if (response.kind !== 'question') throw new AgentOperationRejectedError('operation_rejected', 'Codex command requires a question response.');
      const value = response.answers.find(({ questionId }) => questionId === setting.id)?.selectedValues[0];
      if (!value) throw new AgentOperationRejectedError('operation_rejected', 'Codex command requires a selection.');
      await handler(value);
    });
  }

  async runtimeInfo(options?: { refreshSettings?: boolean }): Promise<AgentRuntimeInfo> {
    if (this.restoringCommands) await this.restoringCommands;
    if (options?.refreshSettings && this.threadId) {
      this.assertOpen();
      this.runtime.assertConnected();
      const transport = this.transport;
      const revision = this.settingsRevision;
      const result = await transport.request('thread/read', { threadId: this.threadId, includeTurns: false });
      if (!this.disposed && transport === this.transport && revision === this.settingsRevision
        && isRecord(result) && isRecord(result.thread) && result.thread.id === this.threadId) {
        const status = readThreadRuntimeStatus(result.thread.status);
        if (status === 'idle' || status === 'running' || status === 'waiting') {
          // Native metadata exposes concrete model/effort values, but no session permission settings.
          const model = readString(result.thread.model);
          const effort = readString(result.thread.reasoningEffort);
          if (model || effort) this.applyThreadSettings({ ...(model ? { model } : {}), ...(effort ? { effort } : {}) });
          if (status === 'idle' && !this.activeTurnId && !this.changingSetting) {
            for (const [id, value] of [['model', model], ['effort', effort]] as const) {
              if (value && this.pendingSettings.get(id) === value) {
                this.pendingSettings.delete(id);
              }
            }
          }
        }
      }
    }
    return this.currentRuntimeInfo();
  }

  private describeSessionSettings() {
    const settings = this.settings.describe(this.config.model, this.config.reasoningEffort);
    if (this.activeTurnId && this.liveTurnSettings?.turnId === this.activeTurnId) {
      const activeEffort = this.settings.describe(this.liveTurnSettings.model, this.liveTurnSettings.effort).find(setting => setting.id === 'effort');
      const confirmedEffort = settings.find(setting => setting.id === 'effort');
      if (activeEffort && confirmedEffort) confirmedEffort.options = activeEffort.options;
      else if (activeEffort) settings.splice(1, 0, { ...activeEffort, value: this.config.reasoningEffort ?? null });
      else if (confirmedEffort) settings.splice(settings.indexOf(confirmedEffort), 1);
    }
    return settings;
  }

  private currentRuntimeInfo(): AgentRuntimeInfo {
    const tasks = this.background.tasks();
    return {
      providerId: PROVIDER_ID,
      sessionId: this.threadId ?? null,
      status: this.runtimeStatus,
      ...(this.runtimeStatus === 'failed' && this.latestFailure ? { failure: { ...this.latestFailure } } : {}),
      ...(this.usageLimit ? { usageLimit: { ...this.usageLimit } } : {}),
      ...(tasks.length ? { backgroundTasks: tasks } : {}),
      ...(this.goal ? { goal: structuredClone(this.goal) } : {}),
      ...(this.runtime.connectionInfo() ? { connection: this.runtime.connectionInfo() } : {}),
      childSessions: this.threadId ? this.runtime.childSessions(this.threadId) : [],
      ...(this.config.cwd ? { cwd: this.config.cwd } : {}),
      model: this.config.model ?? null,
      settings: this.describeSessionSettings().map((setting) => this.acceptsDirectInput && !(this.permissionsLocked && setting.category === 'permissions') ? setting : { ...setting, mutable: false }),
      mode: this.config.collaborationMode ?? null,
      ...(this.planningModes ? { planning: { active: this.config.collaborationMode === 'plan' } } : {}),
      persistence: this.threadId ? {
        providerId: PROVIDER_ID,
        sessionId: this.threadId,
        opaque: JSON.stringify(this.config),
      } : undefined,
    };
  }

  async readResource(locator: string): Promise<AgentResourceReadResult> {
    this.assertOpen();
    if (locator.startsWith('skill:')) return readCodexCommandDocumentation(this.transport, this.config.cwd, this.codexHome, locator);
    return this.images?.readResource(locator) ?? { status: 'unavailable', reason: 'Codex image reader is unavailable.' };
  }

  async dispose(): Promise<void> {
    if (this.disposed || this.released) return;
    this.nativeEvidence.invalidate();
    this.steerInputAcceptances.clear();
    if (!this.ownsRuntime) {
      this.releaseToolBridge?.();
      this.released = true;
      this.observing = false;
      this.historyRefreshNeeded = true;
      this.liveQueue.close();
      this.liveQueue = new AsyncQueue<ProviderStreamItem>();
      return;
    }
    this.disposed = true;
    this.notifyRuntimeClosed();
    this.images?.stop();
    this.runtimeStatus = 'closed';
    this.resolvePendingInteractions();
    this.liveQueue.close();
    if (this.threadId) this.runtime.sessionChanged(this.threadId);
    if (this.ownsRuntime) {
      this.runtime.terminate(new Error('Codex parent runtime is closed'));
      await this.transport.dispose();
    }
  }

  private async initialize(): Promise<unknown> {
    const initialization = await initializeCodexTransport(this.transport);
    await prepareAgentOperation(() => this.settings.discover(this.transport));
    let modes: unknown;
    try {
      modes = await this.transport.request('collaborationMode/list', {});
    } catch (error) {
      if (!(error instanceof CodexAppServerRpcError) || error.code !== -32601) throw error;
      modes = undefined;
    }
    this.planningModes = readCodexPlanningModes(modes);
    this.capabilities.planning = this.planningModes !== undefined;
    this.capabilities.interactions.planApproval = this.planningModes !== undefined;
    if (this.config.collaborationMode === 'plan' && !this.planningModes) {
      throw new Error('Codex planning control is unsupported by this app-server.');
    }
    return initialization;
  }

  private setThreadFromResponse(response: unknown, method: string): void {
    if (!isRecord(response) || !isRecord(response.thread)) {
      throw new Error(`Codex ${method} returned no thread`);
    }
    const threadId = readString(response.thread.id);
    if (!threadId) throw new Error(`Codex ${method} returned no thread id`);
    this.communicationHistory.rememberThread(response.thread);
    this.activityRevision += 1;
    this.threadId = threadId;
    if (this.ownsRuntime) this.runtime.registerRoot(threadId);
    this.applyThreadSettings({ ...response.thread, ...response, sandboxPolicy: response.sandbox ?? response.thread.sandboxPolicy,
      ...('reasoningEffort' in response ? { effort: response.reasoningEffort }
        : 'reasoningEffort' in response.thread ? { effort: response.thread.reasoningEffort } : {}),
    });
    if (!this.config.model) this.config.model = readString(response.model) ?? readString(response.thread.model);
    if (!this.config.cwd) this.config.cwd = readString(response.cwd) ?? readString(response.thread.cwd);
    if (!this.config.reasoningEffort) this.config.reasoningEffort = readString(response.reasoningEffort) ?? readString(response.thread.reasoningEffort);
    this.images = new CodexImageRegistry(threadId);
    this.projector = new CodexEventProjector(threadId, { images: this.images, cwd: this.config.cwd, diagnostic: line => this.transport.diagnose(line) });
  }

  private finishBootstrap(
    history: ProviderObservation[],
    historyItems: ReadonlyMap<string, Record<string, unknown>>,
    priorText?: ReadonlyMap<string, string>,
    replacement = false,
    snapshot?: unknown,
  ): void {
    if (!this.threadId || !this.projector) throw new Error('Codex bootstrap has no thread');
    const historyKeys = new Set(history.map((item) => item.sourceKey));
    if (!replacement) {
      this.initialHistorySnapshot = snapshot;
      this.initialItems = [...history, { type: 'history_boundary', ...(this.olderHistoryCursor ? { olderCursor: this.olderHistoryCursor } : {}) }];
    }
    for (const item of historyItems.values()) this.projector.seedHistoryItem(item);
    const historyText = this.projector.snapshotText();
    const coveredCharacters = new Map<string, number>();
    if (snapshot && this.runtimeStatus !== 'closed') {
      const read = this.restoringCommands = this.background.restore(historyItems.values(), !this.activeTurnId && this.runtimeStatus === 'idle');
      void read.then(() => { if (this.restoringCommands === read) this.restoringCommands = undefined; });
    }
    for (let raw of this.bufferedNotifications) {
      if (isRecord(raw.params) && raw.params.threadId === this.threadId) this.background.observe(raw.method, raw.params);
      const itemId = readItemId(raw.params);
      const historyItem = itemId ? historyItems.get(itemId) : undefined;
      if (historyItem && isHistoryCoveredItemNotification(raw.method)) {
        if (raw.method !== 'item/completed') {
          if (replacement) {
            // Recovery buffers are sequence-filtered to the snapshot handoff, so their deltas remain authoritative.
            if (raw.method === 'item/started') continue;
          } else {
            if (!priorText || !itemId || !isRecord(raw.params) || typeof raw.params.delta !== 'string') continue;
            if (!coveredCharacters.has(itemId)) {
              const prior = priorText.get(itemId) ?? '';
              const current = historyText.get(itemId) ?? '';
              coveredCharacters.set(itemId, current.startsWith(prior) ? current.length - prior.length : 0);
            }
            const covered = coveredCharacters.get(itemId)!;
            const delta = raw.params.delta;
            coveredCharacters.set(itemId, Math.max(0, covered - delta.length));
            if (covered >= delta.length) continue;
            raw = { ...raw, params: { ...raw.params, delta: delta.slice(covered) } };
          }
        }
        const completedItem = readItem(raw.params);
        if (completedItem && isDeepStrictEqual(completedItem, historyItem)) continue;
      }
      if (this.handleRuntimeNotification(raw.method, raw.params)) continue;
      if (this.handleServerRequestResolved(raw.method, raw.params)) continue;
      for (const observation of this.projector.projectNotifications(raw.method, raw.params)) {
        this.applyTurnObservation(observation);
        if (!historyKeys.has(observation.sourceKey)) this.preReadyEvents.push(observation);
        if (observation.event.type === 'turn_failed' && observation.event.turnId) {
          const failure = this.projector.projectTurnFailure(observation.event.error, observation.event.turnId, observation.occurredAt);
          if (!historyKeys.has(failure.sourceKey)) this.preReadyEvents.push(failure);
        }
      }
    }
    this.projector.forgetCompleted(historyItems);
    this.bufferedNotifications.length = 0;
    if (replacement) {
      const timeline = this.preReadyEvents.filter(item => item.event.type === 'timeline');
      const replacementItem: ProviderStreamItem = { type: 'timeline_replacement', ...(this.olderHistoryCursor ? { olderCursor: this.olderHistoryCursor } : {}), observations: [...history, ...timeline] };
      this.replacementHistorySnapshots.set(replacementItem, snapshot);
      this.liveQueue.push(replacementItem);
      for (const item of this.preReadyEvents) if (item.event.type !== 'timeline') this.liveQueue.push(item);
    } else {
      this.initialItems.push(...this.preReadyEvents);
    }
    this.preReadyEvents.length = 0;
    this.ready = true;
    if (this.runtimeStatus === 'starting') this.runtimeStatus = 'idle';
  }

  restoreSnapshot(snapshot: unknown, buffered: CodexRawNotification[]): void {
    if (this.disposed || !this.threadId) return;
    this.ready = false;
    this.preReadyEvents.length = 0;
    this.bufferedNotifications.length = 0;
    this.images?.stop();
    this.setThreadFromResponse(snapshot, 'thread/read');
    if (!isRecord(snapshot) || !isRecord(snapshot.thread)) throw new Error('Codex restoration returned no thread');
    this.olderHistoryCursor = readString(snapshot.historyCursor);
    const status = readThreadRuntimeStatus(snapshot.thread.status);
    if (status) this.runtimeStatus = status;
    this.latestFailure = latestCodexTurnFailure(snapshot);
    this.acceptsDirectInput = snapshot.thread.canAcceptDirectInput === true && this.runtimeStatus !== 'closed';
    this.activeTurnId = undefined;
    if (Array.isArray(snapshot.thread.turns)) {
      const active = [...snapshot.thread.turns].reverse().find(turn => isRecord(turn) && turn.status === 'inProgress');
      if (isRecord(active)) this.restoreRun(active);
      else this.nativeRun = undefined;
    }
    this.restoreInteractions();
    this.refreshInputCapabilities();
    this.bufferedNotifications.push(...buffered);
    const history = projectCodexThreadHistory(snapshot, this.threadId, { images: this.images, cwd: this.config.cwd, diagnostic: line => this.transport.diagnose(line) });
    const items = collectCodexThreadHistoryItems(snapshot, this.threadId);
    this.finishBootstrap(history, items, undefined, true, snapshot);
    this.emitRuntimeUpdate(this.activeTurnId ?? null);
  }

  private handleNotification(method: string, params: unknown): void {
    this.observeSteerInput(method, params);
    if (this.handleRuntimeNotification(method, params)) return;
    if (this.handleServerRequestResolved(method, params)) return;
    if (!this.ready || !this.projector) {
      this.bufferedNotifications.push({ method, params });
      return;
    }
    if (isRecord(params) && readString(params.threadId) && params.threadId !== this.threadId) return;
    if (method === 'turn/started') this.latestPlan = undefined;
    // The plan of a plan-mode turn is shown as a message like any other; the approval card offers it again after the turn.
    if (this.config.collaborationMode === 'plan' && method === 'item/completed') {
      const item = readItem(params);
      const text = item?.type === 'plan' ? readString(item.text) : undefined;
      const id = item ? readString(item.id) : undefined;
      if (text && id) this.latestPlan = { id, text };
    }
    const observations = this.projector.projectNotifications(method, params);
    if (observations.length === 0) return;
    for (const observation of observations) this.applyTurnObservation(observation);
    for (const observation of observations) this.emit(observation);
    const observation = observations.find(candidate => candidate.event.type !== 'timeline') ?? observations[0]!;
    if (observation.event.type === 'turn_failed' && observation.event.turnId) {
      this.emit(this.projector.projectTurnFailure(observation.event.error, observation.event.turnId, observation.occurredAt));
    }
    if (['turn_started', 'turn_completed', 'turn_failed', 'turn_canceled'].includes(observation.event.type)) this.emitRuntimeUpdate();
    if (this.threadId) this.runtime.sessionChanged(this.threadId);
    if ((observation.event.type === 'turn_canceled' || observation.event.type === 'turn_failed') && observation.event.turnId) {
      this.resolvePendingInteractions(observation.event.turnId);
    }
    if (observation.event.type === 'turn_completed' && this.acceptsDirectInput && this.config.collaborationMode === 'plan' && this.latestPlan) {
      const plan = this.latestPlan;
      this.latestPlan = undefined;
      const request: Extract<AgentInteractionRequest, { kind: 'plan_approval' }> = {
        kind: 'plan_approval', requestId: `plan:${this.threadId}:${plan.id}`,
        plan: plan.text, allowedActions: ['approve_and_resume', 'reject'],
      };
      this.pendingInteractions.set(request.requestId, { kind: 'plan_approval', request, turnId: observation.event.turnId, resolve: () => undefined, reject: () => undefined, respond: () => undefined, identityKey: `interaction:${request.requestId}` });
      this.emitInteractionRequested(request);
    }
  }

  private applyTurnObservation(observation: ProviderObservation): void {
    if ((observation.event.type === 'turn_started'
      || observation.event.type === 'turn_completed'
      || observation.event.type === 'turn_failed'
      || observation.event.type === 'turn_canceled')
      && observation.event.turnId && !this.observedTurnIds.has(observation.event.turnId)) {
      this.observedTurnIds.add(observation.event.turnId);
      this.nativeTurnRevision += 1;
    }
    // A turn the account's limit stopped leaves the session limited until the windows Codex reported reset; the next turn lifts it.
    if (observation.event.type === 'turn_failed' && observation.event.code === 'native_usage_limited') this.usageLimit = this.limitFromWindows();
    if (observation.event.type === 'turn_started') {
      this.usageLimit = undefined;
      this.latestFailure = undefined;
      this.activityRevision += 1;
      this.activeTurnId = observation.event.turnId;
      if (this.activeTurnId && this.nativeRun?.id !== this.activeTurnId) this.nativeRun = { id: this.activeTurnId, startedAt: new Date(observation.occurredAt).toISOString() };
      this.statusRevision += 1;
      this.runtimeStatus = 'running';
    }
    if (
      observation.event.type === 'turn_completed'
      || observation.event.type === 'turn_failed'
      || observation.event.type === 'turn_canceled'
    ) {
      for (const [id, pending] of this.steerInputAcceptances) if (pending.turnId === observation.event.turnId) this.steerInputAcceptances.delete(id);
      if (this.activeTurnId && observation.event.turnId !== this.activeTurnId) return;
      this.latestFailure = observation.event.type === 'turn_failed'
        ? { message: observation.event.error, ...(observation.event.turnId ? { turnId: observation.event.turnId } : {}) } : undefined;
      this.statusRevision += 1;
      this.runtimeStatus = 'idle';
      this.activeTurnId = undefined;
      this.nativeRun = undefined;
    }
  }

  private async respondToPlan(
    request: Extract<AgentInteractionRequest, { kind: 'plan_approval' }>,
    response: Extract<AgentInteractionResponse, { kind: 'plan_approval' }>,
  ): Promise<void> {
    if (!request.allowedActions.includes(response.action)) throw new AgentOperationRejectedError('operation_rejected', `Unsupported Codex plan action ${response.action}`);
    if (response.action !== 'reject' && 'feedback' in response) throw new AgentOperationRejectedError('operation_rejected', 'Codex approval cannot contain revision feedback.');
    if (this.changingSetting || this.startingTurn || this.runtimeStatus === 'running') throw new AgentOperationRejectedError('operation_rejected', 'Codex plan review requires an idle turn.');
    const previousMode = this.config.collaborationMode;
    const nativeTurnRevision = this.nativeTurnRevision;
    if (response.action === 'approve_and_resume') delete this.config.collaborationMode;
    try {
      if (response.action === 'approve_and_resume') {
        await this.startTurn(`Implement the approved plan.\n\n${request.plan}\n\nComplete the work and verify the result.`);
      } else if (response.action === 'reject' && response.feedback?.trim()) {
        await this.startTurn(`Revise the proposed plan using this feedback. Stay in planning mode and present the revised plan.\n\nFeedback:\n${response.feedback.trim()}\n\nPrevious plan:\n${request.plan}`);
      }
    } catch (error) {
      // Native activity from another client cannot confirm this failed request.
      if (nativeTurnRevision === this.nativeTurnRevision) {
        if (previousMode) this.config.collaborationMode = previousMode;
        else delete this.config.collaborationMode;
        this.emitRuntimeUpdate();
      }
      throw error;
    }
    this.pendingInteractions.delete(request.requestId);
    this.emitInteractionResolved(request.requestId, response, `interaction:${request.requestId}`);
    this.emitRuntimeUpdate();
  }

  private limitFromWindows(): NonNullable<AgentRuntimeInfo['usageLimit']> {
    const resetsAt = codexLimitResetsAt(this.rateLimits);
    return resetsAt === undefined ? {} : { resetsAt };
  }

  private handleRuntimeNotification(method: string, params: unknown): boolean {
    if (method === 'thread/goal/updated' || method === 'thread/goal/cleared') {
      if (isRecord(params) && readString(params.threadId) === this.threadId) this.setGoal_(method === 'thread/goal/updated' ? codexGoalOf(params.goal) : undefined);
      return true;
    }
    if (method === 'account/rateLimits/updated') {
      this.rateLimits = mergeCodexRateLimits(this.rateLimits, params);
      // Windows reported after the failure still say when the limit that stopped it resets.
      const resetsAt = codexLimitResetsAt(this.rateLimits);
      if (this.usageLimit && resetsAt !== undefined && resetsAt !== this.usageLimit.resetsAt) {
        this.usageLimit = { resetsAt };
        if (this.ready) this.emitRuntimeUpdate();
      }
      return true;
    }
    if (!this.ownsRuntime && method === 'thread/started' && isRecord(params) && isRecord(params.thread) && params.thread.id === this.threadId) {
      if (!this.ownsRuntime) {
        this.inputCapabilitiesRevision += 1;
        this.activityRevision += 1;
        this.acceptsDirectInput = params.thread.canAcceptDirectInput === true;
        this.runtimeStatus = readThreadRuntimeStatus(params.thread.status) ?? this.runtimeStatus;
        if (this.runtimeStatus !== 'closed') this.restoreInteractions();
        this.refreshInputCapabilities();
        if (this.ready) this.emitRuntimeUpdate();
      }
      return true;
    }
    if (method !== 'thread/settings/updated' && method !== 'thread/status/changed') return false;
    if (!isRecord(params)) return true;
    const nativeThreadId = readString(params.threadId);
    if (this.threadId && nativeThreadId && nativeThreadId !== this.threadId) return true;

    if (method === 'thread/settings/updated') {
      if (!isRecord(params.threadSettings)) return true;
      this.applyThreadSettings(params.threadSettings, true);
    } else {
      const status = readThreadRuntimeStatus(params.status);
      if (!status) return true;
      const wasClosed = this.runtimeStatus === 'closed';
      this.statusRevision += 1;
      if (status !== 'idle') this.activityRevision += 1;
      this.runtimeStatus = status;
      if (status === 'closed' && !this.ownsRuntime) {
        this.inputCapabilitiesRevision += 1;
        this.acceptsDirectInput = false;
        this.refreshInputCapabilities();
        this.disableInteractions();
        this.resolvePendingInteractions();
      } else if (wasClosed && !this.ownsRuntime) {
        // Native resume can publish status changes without a thread/started notification.
        void this.refreshNativeInputCapabilities();
      }
    }

    if (this.ready && this.threadId) this.emitRuntimeUpdate();
    return true;
  }

  private applyThreadSettings(settings: Record<string, unknown>, notification = false): void {
    this.settingsRevision += 1;
    this.nativeSettings = readCodexEvidenceSettings(settings, this.nativeSettings);
    if (this.config.nativeSettings && this.nativeSettings) this.config.nativeSettings = structuredClone(this.nativeSettings);
    if (this.nativeSettings) for (const observer of this.nativeSettingsObservers) observer(this.nativeSettings);
    this.settings.apply(settings);
    const cwd = readString(settings.cwd);
    const model = readString(settings.model);
    if (cwd) this.config.cwd = cwd;
    if (model) this.config.model = model;
    if (Object.prototype.hasOwnProperty.call(settings, 'effort')) {
      const effort = readString(settings.effort);
      if (effort) this.config.reasoningEffort = effort;
      else delete this.config.reasoningEffort;
    }
    if (isRecord(settings.collaborationMode)) {
      if (readString(settings.collaborationMode.mode) === 'plan') this.config.collaborationMode = 'plan';
      else delete this.config.collaborationMode;
    }
    if (!this.ownsRuntime) this.refreshInputCapabilities();
    // Notifications describe current native state, not individual mutation receipts.
    if (notification) {
      for (const [id, value] of this.pendingSettings) {
        if (this.settings.describe(this.config.model, this.config.reasoningEffort).find(setting => setting.id === id)?.value === value) this.pendingSettings.delete(id);
      }
    }
    const confirmation = this.settingConfirmation;
    if (confirmation && this.settings.describe(this.config.model, this.config.reasoningEffort).find(({ id }) => id === confirmation.id)?.value === confirmation.value) {
      confirmation.resolve();
    }
  }

  private emitRuntimeUpdate(activeTurnId?: string | null): void {
    if (!this.threadId) return;
    this.runtime.sessionChanged(this.threadId);
    this.emit({
      type: 'observation',
      sourceKey: `runtime:${this.threadId}`,
      nativeRevision: ++this.runtimeRevision,
      occurredAt: Date.now(),
      delivery: 'live',
      event: {
        type: 'runtime_updated', provider: PROVIDER_ID, runtimeInfo: this.currentRuntimeInfo(),
        activeTurnId: activeTurnId === undefined ? this.activeTurnId ?? null : activeTurnId,
      },
    });
  }

  private handleServerRequestResolved(method: string, params: unknown): boolean {
    if (method !== 'serverRequest/resolved') return false;
    if (!isRecord(params)) return true;
    const nativeThreadId = readString(params.threadId);
    if (!this.threadId || nativeThreadId !== this.threadId) return true;
    const nativeRequestId = params.requestId;
    if (typeof nativeRequestId !== 'string' && typeof nativeRequestId !== 'number') return true;
    const requestId = [...this.pendingInteractions].find(([, pending]) => pending.nativeRequestId === String(nativeRequestId))?.[0];
    if (!requestId) return true;
    this.cancelInteraction(requestId);
    return true;
  }

  private emitInteractionResolved(
    requestId: string,
    response: AgentInteractionResponse,
    identityKey: string,
  ): void {
    this.emit({
      type: 'observation',
      sourceKey: `interaction:${requestId}:resolved`,
      occurredAt: Date.now(),
      delivery: 'live',
      event: {
        type: 'interaction_resolved', provider: PROVIDER_ID, requestId, response,
      },
      itemIdentity: interactionIdentity(identityKey),
    });
  }

  private emit(observation: ProviderObservation): void {
    if (this.disposed) return;
    if (!this.ready) {
      this.preReadyEvents.push(observation);
      return;
    }
    this.liveQueue.push(observation);
    if (!this.ownsRuntime && !this.observing && this.liveQueue.trim(512)) this.historyRefreshNeeded = true;
  }

  private handleTransportTermination(error: Error): void {
    if (this.disposed || this.transportFailure) return;
    this.transportFailure = error;
    this.latestFailure = { message: error.message };
    this.notifyRuntimeClosed();
    this.images?.stop();
    this.runtimeStatus = 'failed';
    if (this.threadId) this.runtime.sessionChanged(this.threadId);
    this.resolvePendingInteractions();
    this.liveQueue.fail(error);
  }

  private resolvePendingInteractions(turnId?: string): void {
    if (turnId === undefined) this.commandInteractions.clear();
    for (const [requestId, pending] of this.pendingInteractions) {
      if (turnId === undefined || pending.turnId === turnId) this.cancelInteraction(requestId);
    }
  }

  private cancelInteraction(requestId: string): void {
    const pending = this.pendingInteractions.get(requestId);
    if (!pending) return;
    this.pendingInteractions.delete(requestId);
    if (this.threadId) this.runtime.sessionChanged(this.threadId);
    pending.reject(new CodexServerRequestCanceled('Codex native request is no longer pending'));
    const response: AgentInteractionResponse = pending.kind === 'question'
      ? { kind: 'question', answers: [], dismissed: true }
      : pending.kind === 'form' ? { kind: 'form', action: 'cancel' }
      : pending.kind === 'external_action' ? { kind: 'external_action', action: 'cancel' }
      : pending.kind === 'permission_approval' ? { kind: 'permission_approval', decision: 'deny' }
      : pending.kind === 'plan_approval' ? { kind: 'plan_approval', action: 'reject' }
      : { kind: 'tool_approval', decision: 'cancel' };
    this.emitInteractionResolved(requestId, response, pending.identityKey);
    if (pending.kind === 'permission_approval') this.emitUnavailable(requestId, 'Codex permission request closed by the native session; the remote client granted no permissions.');
  }

  private invalidatePendingInteractions(reason: string): void {
    for (const [requestId, pending] of this.pendingInteractions) {
      this.pendingInteractions.delete(requestId);
      pending.reject(new CodexServerRequestCanceled('Codex native request was invalidated by connection recovery'));
      this.emit({
        type: 'observation', sourceKey: `interaction:${requestId}:invalidated:${this.interactionGeneration}`,
        occurredAt: Date.now(), delivery: 'live',
        event: { type: 'interaction_invalidated', provider: PROVIDER_ID, requestId, reason, ...(pending.turnId ? { turnId: pending.turnId } : {}) },
      });
    }
    if (this.threadId) this.runtime.sessionChanged(this.threadId);
  }

  private interactionRequestId(kind: string, nativeRequestId: string | number): string {
    if (!this.sharedInteractionIdentity) return `${kind}:${String(nativeRequestId)}`;
    return `${kind}:${this.sharedInteractionIdentity}:${this.interactionGeneration}:${String(nativeRequestId)}`;
  }

  private handleQuestionRequest(params: unknown, nativeRequestId: string | number): Promise<unknown> {
    this.assertRequestThread(params);
    if (!isRecord(params) || !Array.isArray(params.questions)) {
      return Promise.reject(new Error('Codex question request has no questions'));
    }
    const questions = params.questions.map((value, index) => mapCodexQuestion(value, index));
    if (questions.length === 0) {
      return Promise.reject(new Error('Codex question request has no valid questions'));
    }
    const requestId = this.interactionRequestId('question', nativeRequestId);
    const request: Extract<AgentInteractionRequest, { kind: 'question' }> = {
      kind: 'question', requestId, questions,
    };
    return this.queueInteraction(request, (response) => {
      if (response.kind !== 'question') throw new Error('Invalid question response');
      return mapCodexQuestionResponse(request, response);
    }, params, nativeRequestId);
  }

  private handleToolRequest(nativeKind: 'command' | 'file', params: unknown, id: string | number): Promise<unknown> {
    this.assertRequestThread(params);
    const mapped = mapCodexToolApproval(nativeKind, params, this.interactionRequestId('tool', id));
    return this.queueInteraction(mapped.request, mapped.respond, params, id);
  }

  private handleElicitationRequest(params: unknown, id: string | number): Promise<unknown> {
    this.assertRequestThread(params);
    try {
      const request = mapCodexElicitation(params, this.interactionRequestId('elicitation', id));
      return this.queueInteraction(request, mapCodexElicitationResponse, params, id);
    } catch (error) {
      this.emitUnavailable(this.interactionRequestId('elicitation', id), 'Codex elicitation unavailable: unsupported or invalid form schema or external action.');
      return Promise.resolve({ action: 'decline', content: null, _meta: null });
    }
  }

  private handlePermissionRequest(params: unknown, id: string | number): Promise<unknown> {
    this.assertRequestThread(params);
    if (this.permissionsLocked) return Promise.resolve({ permissions: {}, scope: 'turn' });
    try {
      const { permissions, grant } = mapCodexPermissions(params.permissions);
      const cwd = readString(params.cwd);
      const environment = readString(params.environmentId);
      const request: Extract<AgentInteractionRequest, { kind: 'permission_approval' }> = {
        kind: 'permission_approval', requestId: this.interactionRequestId('permissions', id),
        summary: `${readString(params.reason) || 'Grant additional permissions'}${cwd ? ` (working directory: ${cwd})` : ''}${environment ? ` [environment: ${environment}]` : ''}`,
        permissions, allowScopes: ['turn', 'session'],
      };
      return this.queueInteraction(request, (response) => {
        if (response.kind !== 'permission_approval') throw new Error('Invalid permission response');
        return { permissions: response.decision === 'allow' ? grant : {}, scope: response.decision === 'allow' ? response.scope : 'turn' };
      }, params, id);
    } catch {
      this.emitUnavailable(this.interactionRequestId('permissions', id), 'Codex permission approval unavailable: unsupported or invalid permission scope; no permissions granted.');
      return Promise.resolve({ permissions: {}, scope: 'turn' });
    }
  }

  private queueInteraction(request: AgentInteractionRequest, respond: NativePendingInteraction['respond'], params: Record<string, unknown>, nativeRequestId: string | number): Promise<unknown> {
    if (this.pendingInteractions.has(request.requestId)) return Promise.reject(new Error('Duplicate native request'));
    const turnId = readString(params.turnId);
    const itemId = readString(params.itemId);
    // A request id is a counter of one process; the native item id is not, so a carried item never meets a new one of the same number.
    const identityKey = itemId ? `interaction:${itemId}` : `interaction:${turnId ?? this.threadId}:${request.requestId}`;
    return new Promise((resolve, reject) => {
      this.pendingInteractions.set(request.requestId, { kind: request.kind, request, turnId, resolve, reject, respond, identityKey,
        ...(nativeRequestId === undefined ? {} : { nativeRequestId: String(nativeRequestId) }) });
      this.emitInteractionRequested(request);
    });
  }

  private assertRequestThread(params: unknown): asserts params is Record<string, unknown> {
    if (this.disposed || this.runtimeStatus === 'closed') throw new Error('Codex session is closed');
    if (this.transportFailure) throw new AgentOperationRejectedError('native_runtime_unavailable', this.transportFailure.message);
    if (!isRecord(params) || !this.threadId || params.threadId !== this.threadId) throw new Error('Codex request belongs to an unknown thread');
  }

  private emitUnavailable(requestId: string, message: string): void {
    this.emit({ type: 'observation', sourceKey: `interaction:${requestId}:unavailable`, occurredAt: Date.now(), delivery: 'live',
      event: { type: 'timeline', provider: PROVIDER_ID, item: { type: 'error', message } }, itemIdentity: errorIdentity(message) });
  }

  private emitInteractionRequested(request: AgentInteractionRequest): void {
    if (this.threadId) this.runtime.sessionChanged(this.threadId);
    this.emit({
      type: 'observation',
      sourceKey: `interaction:${request.requestId}:requested`,
      occurredAt: Date.now(),
      delivery: 'live',
      event: {
        type: 'interaction_requested', provider: PROVIDER_ID, request,
      },
    });
  }

  private assertOpen(): void {
    if (this.disposed || this.released) throw new AgentOperationRejectedError('operation_rejected', 'Codex session is closed');
    if (this.transportFailure) throw new AgentOperationRejectedError('native_runtime_unavailable', this.transportFailure.message);
  }
}

function isHistoryCoveredItemNotification(method: string): boolean {
  return method === 'item/started'
    || method === 'item/completed'
    || method === 'item/agentMessage/delta'
    || method === 'item/reasoning/summaryTextDelta';
}

function readThreadRuntimeStatus(value: unknown): AgentRuntimeInfo['status'] | undefined {
  if (!isRecord(value)) return undefined;
  const type = readString(value.type);
  if (type === 'idle') return 'idle';
  if (type === 'systemError') return 'failed';
  if (type === 'notLoaded') return 'closed';
  if (type !== 'active') return undefined;
  const flags = Array.isArray(value.activeFlags)
    ? value.activeFlags.filter((flag): flag is string => typeof flag === 'string')
    : [];
  return flags.includes('waitingOnApproval') || flags.includes('waitingOnUserInput')
    ? 'waiting'
    : 'running';
}

function sessionInstructions(config: StoredSessionConfig): string {
  return [config.systemPrompt, config.instructions].filter(Boolean).join('\n\n');
}

function toStoredConfig(config: AgentSessionConfig, collaborationMode?: 'plan'): StoredSessionConfig {
  return {
    ...(config.cwd ? { cwd: config.cwd } : {}),
    ...(config.model ? { model: config.model } : {}),
    ...(config.reasoningEffort ? { reasoningEffort: config.reasoningEffort } : {}),
    ...(config.systemPrompt ? { systemPrompt: config.systemPrompt } : {}),
    ...(config.instructions ? { instructions: config.instructions } : {}),
    ...(config.planning === true || (config.planning === undefined && collaborationMode) ? { collaborationMode: 'plan' as const } : {}),
    ...(config.access === 'read_only' ? { access: 'read_only' as const } : {}),
  };
}

/** The namespaces a thread declared at its start; undefined when its rollout cannot tell. */
async function declaredNamespacesOf(transport: CodexAppServerTransport, threadId: string): Promise<Set<string> | undefined> {
  try {
    const read = await transport.request('thread/read', { threadId, includeTurns: false });
    const path = isRecord(read) && isRecord(read.thread) ? readString(read.thread.path) : undefined;
    return path ? await declaredToolNamespaces(path, threadId) : undefined;
  } catch { return undefined; }
}

function parseStoredConfig(opaque: string): StoredSessionConfig {
  let parsed: unknown;
  try {
    parsed = JSON.parse(opaque);
  } catch {
    throw new Error('Codex persistence handle contains invalid JSON');
  }
  if (!isRecord(parsed)) throw new Error('Codex persistence handle is invalid');
  if ('kind' in parsed && parsed.kind !== 'codex.empty') throw new Error('Codex successor recovery handle cannot be opened.');
  const nativeSettings = 'nativeSettings' in parsed ? readCodexEvidenceSettings(parsed.nativeSettings) : undefined;
  if ('nativeSettings' in parsed && !nativeSettings) throw new Error('Codex successor settings are invalid.');
  return {
    ...(readString(parsed.cwd) ? { cwd: readString(parsed.cwd) } : {}),
    ...(readString(parsed.model) ? { model: readString(parsed.model) } : {}),
    ...(readString(parsed.reasoningEffort) ? { reasoningEffort: readString(parsed.reasoningEffort) } : {}),
    ...(readString(parsed.systemPrompt) ? { systemPrompt: readString(parsed.systemPrompt) } : {}),
    ...(readString(parsed.instructions) ? { instructions: readString(parsed.instructions) } : {}),
    ...(parsed.collaborationMode === 'plan' ? { collaborationMode: 'plan' as const } : {}),
    ...(nativeSettings ? { nativeSettings } : {}),
    ...(parsed.access === 'read_only' ? { access: 'read_only' as const } : {}),
  };
}

class AsyncQueue<T> implements AsyncIterable<T> {
  private readonly values: T[] = [];
  private readonly readers: Array<{
    resolve: (result: IteratorResult<T>) => void;
    reject: (error: unknown) => void;
  }> = [];
  private closed = false;
  private failure: unknown;

  push(value: T): void {
    if (this.closed) return;
    const reader = this.readers.shift();
    if (reader) reader.resolve({ value, done: false });
    else this.values.push(value);
  }

  clear(): void { this.values.length = 0; }

  trim(limit: number): boolean {
    if (this.values.length <= limit) return false;
    this.values.splice(0, this.values.length - limit);
    return true;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const reader of this.readers.splice(0)) reader.resolve({ value: undefined, done: true });
  }

  fail(error: unknown): void {
    if (this.closed) return;
    this.closed = true;
    this.failure = error;
    for (const reader of this.readers.splice(0)) reader.reject(error);
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => {
        const value = this.values.shift();
        if (value !== undefined) return Promise.resolve({ value, done: false });
        if (this.failure !== undefined) return Promise.reject(this.failure);
        if (this.closed) return Promise.resolve({ value: undefined, done: true });
        return new Promise((resolve, reject) => this.readers.push({ resolve, reject }));
      },
    };
  }
}

/** An interaction is live-only: no native history replays an approval, a question or a form. */
function interactionIdentity(key: string): ProviderItemIdentity {
  return { key, completes: true, liveOnly: true };
}
