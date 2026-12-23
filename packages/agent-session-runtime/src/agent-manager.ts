import { InputResourceStore, type ResourceUploadDeclaration, type ResourceUploadChunk } from './resources/input-resource-store.js';
import type { ResourceUploadReceipt, ResourceMetadata } from '@orchardworks/agent-remote-protocol';
import type { AgentGoalRequest, AgentInputPart, AgentSessionGoal } from '@orchardworks/agent-provider-sdk';
import { isDeepStrictEqual } from 'node:util';
import { AsyncLocalStorage } from 'node:async_hooks';
import { AgentOperationRejectedError } from '@orchardworks/agent-provider-sdk';
import { mergeBackgroundActivity, reduceSessionState, sessionOperationAvailability, updateUsageSnapshot, type SessionOperationKind } from '@orchardworks/agent-remote-protocol';
import { InputImageStore, type ImageUploadDeclaration, type ImageUploadChunk } from './resources/input-image-store.js';
import type { MessagePart, ImageUploadReceipt } from '@orchardworks/agent-remote-protocol';
import { createHash, randomUUID } from 'node:crypto';
import { validateSessionSetting, validateCommandDirectory, type AgentCommandResult } from '@orchardworks/agent-provider-sdk';
import { redactInteractionRequest, redactInteractionResponse, validateInteractionResponse } from '@orchardworks/agent-provider-sdk';
import type {
  AgentInteractionRequest,
  AgentInteractionResponse,
  AgentMessageOptions,
  AgentInputAcceptance,
  AgentPersistenceHandle,
  AgentProviderAdapter,
  AgentProviderDescriptor,
  AgentSessionConfig,
  AgentSession,
  AgentStreamEvent,
  ProviderObservation,
} from '@orchardworks/agent-provider-sdk';
import { resolveAgentProviderBehaviour, supportsJournal } from '@orchardworks/agent-provider-sdk';
import {
  PROTOCOL_VERSION,
  type AgentCommand,
  type AgentSnapshot,
  type TimelineCursor,
  type HistoryPage,
  type ResourceRangeResponse,
  type ResourceRangeState,
  type ResourceResolveResponse,
  type ResourceResponse,
} from '@orchardworks/agent-remote-protocol';

import type { AgentManagerEvent } from './agent-manager-events.js';
import { discoverTimelineLocators, normalizeFileLocator } from './resources/markdown-locators.js';
import { createLocalFileResourceReader, type LocalFileResourceReader } from './resources/local-file-reader.js';
import { ResourceIngestor } from './resources/resource-ingestor.js';
import type { ResourceIdIndex } from './resources/resource-id-index.js';
import { InMemoryResourceStore, type ResourceStore } from './resources/resource-store.js';
import { projectTimelinePage, type TimelinePageRequest } from '@orchardworks/agent-timeline';
import { rowItemKey, TimelineStore, type CanonicalTimelineRow } from '@orchardworks/agent-timeline';
import { SessionSettingChanges, type SessionSettingIntentLifecycle } from './session-setting-changes.js';
import type { OperationLifecycle } from './operation-settlement.js';

export interface AgentManagerAttachOptions {
  /** The provider declares `journal`: its observations carry item identities, and a missing one is told to the journal taps. */
  journalContract?: true;
  agentId: string;
  provider: AgentProviderDescriptor;
  session: AgentSession;
  epoch: string;
  clock?: () => Date;
  resourceStore?: ResourceStore;
  inputResourceStore?: InputResourceStore;
  inputImageStore?: InputImageStore;
  settingIntent?: OperationLifecycle['settingIntent'];
  /** See `ResourceIngestorOptions.resourceIdKey`. */
  resourceIdKey?: string;
  /** See `ResourceIngestorOptions.resourceIdIndex`. */
  resourceIdIndex?: ResourceIdIndex;
  /**
   * The conversation's other folders on this Host, where a file a message names may also be opened (`local-file-reader.ts`):
   * the Host reads them again for every request.
   */
  conversationRoots?: () => Promise<readonly string[]>;
  /** Remembers a folder the Host owner allowed for this session's conversation on this Host (`ResourceResolveRequest.allowFolder`). */
  allowFolder?: (folder: string) => Promise<void>;
  /** The private folders of the Host's agent CLIs, which no read serves (`host-file-policy.ts`). */
  privateFolders?: readonly string[];
}

export interface AgentManagerCreateOptions {
  agentId: string;
  adapter: AgentProviderAdapter;
  config: AgentSessionConfig;
  epoch: string;
  clock?: () => Date;
  resourceStore?: ResourceStore;
  inputResourceStore?: InputResourceStore;
  inputImageStore?: InputImageStore;
  settingIntent?: OperationLifecycle['settingIntent'];
  /** See `ResourceIngestorOptions.resourceIdKey`. */
  resourceIdKey?: string;
  /** See `ResourceIngestorOptions.resourceIdIndex`. */
  resourceIdIndex?: ResourceIdIndex;
  /**
   * The conversation's other folders on this Host, where a file a message names may also be opened (`local-file-reader.ts`):
   * the Host reads them again for every request.
   */
  conversationRoots?: () => Promise<readonly string[]>;
  /** Remembers a folder the Host owner allowed for this session's conversation on this Host (`ResourceResolveRequest.allowFolder`). */
  allowFolder?: (folder: string) => Promise<void>;
  /** The private folders of the Host's agent CLIs, which no read serves (`host-file-policy.ts`). */
  privateFolders?: readonly string[];
}

export interface AgentManagerResumeOptions {
  agentId: string;
  adapter: AgentProviderAdapter;
  handle: AgentPersistenceHandle;
  epoch: string;
  clock?: () => Date;
  resourceStore?: ResourceStore;
  inputResourceStore?: InputResourceStore;
  inputImageStore?: InputImageStore;
  settingIntent?: OperationLifecycle['settingIntent'];
  /** See `ResourceIngestorOptions.resourceIdKey`. */
  resourceIdKey?: string;
  /** See `ResourceIngestorOptions.resourceIdIndex`. */
  resourceIdIndex?: ResourceIdIndex;
  /**
   * The conversation's other folders on this Host, where a file a message names may also be opened (`local-file-reader.ts`):
   * the Host reads them again for every request.
   */
  conversationRoots?: () => Promise<readonly string[]>;
  /** Remembers a folder the Host owner allowed for this session's conversation on this Host (`ResourceResolveRequest.allowFolder`). */
  allowFolder?: (folder: string) => Promise<void>;
  /** The private folders of the Host's agent CLIs, which no read serves (`host-file-policy.ts`). */
  privateFolders?: readonly string[];
}

export type AgentManagerListener = (event: AgentManagerEvent) => void;

/**
 * A follower that is not a viewer: it receives every event, but its presence does not keep an idle session from being
 * released. The journal publisher is one.
 */
export interface AgentJournalTap {
  event(event: AgentManagerEvent): void;
  /** The manager closed; no more events follow. */
  closed(): void;
  /** A journal-capable provider broke the identity contract: an observation without `itemIdentity`, or with a key of the reserved `controller:` prefix. Told once per manager. */
  identityMissing?(): void;
}

export interface AgentJournalSubscription {
  /** The timeline as it stood when the tap began, oldest first. Events delivered to the tap after it are the changes since. */
  rows: CanonicalTimelineRow[];
  snapshot: AgentSnapshot;
  release(): void;
}

export type InteractionResponseErrorCode = 'stale_interaction' | 'invalid_interaction_response';

export class InteractionResponseError extends Error {
  constructor(readonly code: InteractionResponseErrorCode, message: string) {
    super(message);
    this.name = 'InteractionResponseError';
  }
}

export class UnsupportedAgentCapabilityError extends AgentOperationRejectedError {
  constructor(readonly capability: 'resource_input' | 'image_input' | 'send_message' | 'queue_message' | 'steer' | 'cancel' | 'set_planning' | 'set_session_setting' | 'list_commands' | 'execute_command' | 'set_goal') {
    super('unsupported_command', `Provider does not support ${capability}.`);
    this.name = 'UnsupportedAgentCapabilityError';
  }
}

export class AgentBusyError extends AgentOperationRejectedError {
  constructor(message = 'Planning can only change while the Agent is idle with no pending interactions.') {
    super('agent_busy', message);
    this.name = 'AgentBusyError';
  }
}

/** How long a close waits for the observation stream to end once the provider session is disposed. */
export const AGENT_CLOSE_SETTLE_MS = 5000;

export class AgentManager {
  readonly ready: Promise<void>;
  readonly settled: Promise<void>;

  private applyingState = false;
  /** A goal the Relay keeps for the session (a bot's goal the CLI does not keep itself); it shows in the runtime information over the CLI's own. */
  private goalOverlay: AgentSessionGoal | undefined;
  private readonly settingChanges: SessionSettingChanges;
  private readonly listeners = new Set<AgentManagerListener>();
  private readonly taps = new Set<AgentJournalTap>();
  private identityBroken = false;
  private timeline: TimelineStore;
  private attentionCursor: TimelineCursor;
  private attentionTurnId?: string;
  private readonly state: AgentSnapshot;
  private readonly bufferedLive: ProviderObservation[] = [];
  private olderHistoryCursor: string | undefined;
  private historyLoading: Promise<void> | undefined;
  private readonly seenProviderRecords = new Map<string, Set<number | null>>();
  private readonly claimedInteractionIds = new Set<string>();
  private resolveReady!: () => void;
  private rejectReady!: (error: unknown) => void;
  private readySettled = false;
  private boundarySeen = false;
  private closed = false;
  private nativeStateRevision = 0;
  private runtimeReadRevision = 0;
  private readonly historicalInteractions = new Map<string, AgentInteractionRequest>();
  private readonly nativeStateVersions = new Map<string, number>();
  private commandTail: Promise<void> = Promise.resolve();
  private pendingCommandExecutions = 0;
  private readonly imageResourceScopes = new Map<string, string>();
  private commandResources = new Map<string, { commandId: string; locator: string }>();
  private readonly localResourceReader: Promise<LocalFileResourceReader | undefined>;

  private constructor(
    readonly agentId: string,
    readonly provider: AgentProviderDescriptor,
    private readonly session: AgentSession,
    epoch: string,
    createdAt: string,
    runtimeInfo: Awaited<ReturnType<AgentSession['runtimeInfo']>>,
    private readonly clock: () => Date,
    private readonly resourceIngestor: ResourceIngestor,
    private readonly inputImageStore?: InputImageStore,
    private readonly settingIntent?: OperationLifecycle['settingIntent'],
    private readonly inputResourceStore?: InputResourceStore,
    private readonly journalContract = false,
    conversationRoots?: () => Promise<readonly string[]>,
    private readonly allowFolder?: (folder: string) => Promise<void>,
    privateFolders?: readonly string[],
  ) {
    this.timeline = new TimelineStore(epoch);
    this.attentionCursor = { epoch, seq: 0 };
    this.localResourceReader = runtimeInfo.cwd
      ? createLocalFileResourceReader({ roots: [runtimeInfo.cwd], ...(conversationRoots ? { conversationRoots } : {}), ...(privateFolders ? { privateFolders } : {}) }).catch(() => undefined)
      : Promise.resolve(undefined);
    this.state = {
      protocolVersion: PROTOCOL_VERSION,
      type: 'agent_snapshot',
      payload: {
        id: agentId,
        providerId: provider.providerId,
        ...(runtimeInfo.cwd === undefined ? {} : { cwd: runtimeInfo.cwd }),
        ...(runtimeInfo.model === undefined ? {} : { model: runtimeInfo.model }),
        createdAt,
        updatedAt: createdAt,
        status: runtimeInfo.status,
        activeTurn: null,
        capabilities: this.effectiveCapabilities(),
        pendingInteractions: [],
        runtimeInfo: structuredClone(runtimeInfo),
        ...(runtimeInfo.persistence === undefined ? {} : { persistence: structuredClone(runtimeInfo.persistence) }),
      },
    };
    this.ready = new Promise((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    this.settingChanges = new SessionSettingChanges({
      runtime: runtimeInfo, clock,
      apply: async (id, value) => {
        if (this.session.capabilities.sessionSettings !== true || !this.session.setSessionSetting) {
          throw new UnsupportedAgentCapabilityError('set_session_setting');
        }
        this.validateOperation('set_session_setting');
        validateSessionSetting(this.state.payload.runtimeInfo.settings, id, value);
        this.operationContext.getStore()?.beforeDispatch?.();
        return this.session.setSessionSetting!(id, value);
      },
      refresh: () => this.refreshRuntimeInfo(true),
      publish: changes => {
        this.state.payload.settingChanges = changes;
        this.state.payload.updatedAt = this.clock().toISOString();
        if (!this.applyingState) this.emit({ type: 'agent_state', agentId: this.agentId, snapshot: this.snapshot(), cursor: this.timeline.cursor });
      },
    });
    this.settled = this.consume();
    void this.settled.catch(() => undefined);
  }

  static async attach(options: AgentManagerAttachOptions): Promise<AgentManager> {
    const runtimeInfo = await options.session.runtimeInfo();
    if (runtimeInfo.providerId !== options.provider.providerId) {
      throw new Error('Provider runtime identity does not match its descriptor.');
    }
    return new AgentManager(
      options.agentId,
      options.provider,
      options.session,
      options.epoch,
      (options.clock ?? (() => new Date()))().toISOString(),
      runtimeInfo,
      options.clock ?? (() => new Date()),
      new ResourceIngestor({ store: options.resourceStore ?? new InMemoryResourceStore(), ...(options.resourceIdKey === undefined ? {} : { resourceIdKey: options.resourceIdKey }), ...(options.resourceIdIndex === undefined ? {} : { resourceIdIndex: options.resourceIdIndex }) }),
      options.inputImageStore,
      options.settingIntent,
      options.inputResourceStore,
      options.journalContract === true,
      options.conversationRoots,
      options.allowFolder,
      options.privateFolders,
    );
  }

  static async create(options: AgentManagerCreateOptions): Promise<AgentManager> {
    const session = await options.adapter.createSession(options.config);
    if (options.config.planning === true && (session.capabilities.planning !== true || !session.setPlanning)) {
      await session.dispose().catch(() => undefined);
      // Disposing the handle does not undo an already persisted native creation.
      throw new Error('Created session does not support set_planning. Native creation may already be persisted.');
    }
    return AgentManager.attachOwnedSession(options, session);
  }

  static async resume(options: AgentManagerResumeOptions): Promise<AgentManager> {
    const session = await options.adapter.resumeSession(options.handle);
    return AgentManager.attachOwnedSession(options, session);
  }

  private static async attachOwnedSession(
    options: Omit<AgentManagerCreateOptions, 'config'> | Omit<AgentManagerResumeOptions, 'handle'>,
    session: AgentSession,
  ): Promise<AgentManager> {
    let manager: AgentManager | undefined;
    try {
      manager = await AgentManager.attach({
        agentId: options.agentId,
        provider: options.adapter.descriptor,
        session,
        ...(supportsJournal(options.adapter) ? { journalContract: true as const } : {}),
        epoch: options.epoch,
        ...(options.clock === undefined ? {} : { clock: options.clock }),
        ...(options.resourceStore === undefined ? {} : { resourceStore: options.resourceStore }),
        ...(options.inputResourceStore === undefined ? {} : { inputResourceStore: options.inputResourceStore }),
        ...(options.inputImageStore === undefined ? {} : { inputImageStore: options.inputImageStore }),
        ...(options.settingIntent === undefined ? {} : { settingIntent: options.settingIntent }),
        ...(options.resourceIdKey === undefined ? {} : { resourceIdKey: options.resourceIdKey }),
        ...(options.resourceIdIndex === undefined ? {} : { resourceIdIndex: options.resourceIdIndex }),
        ...(options.conversationRoots === undefined ? {} : { conversationRoots: options.conversationRoots }),
        ...(options.allowFolder === undefined ? {} : { allowFolder: options.allowFolder }),
        ...(options.privateFolders === undefined ? {} : { privateFolders: options.privateFolders }),
      });
      await manager.ready;
      return manager;
    } catch (error) {
      if (manager) await manager.close().catch(() => undefined);
      else await session.dispose().catch(() => undefined);
      throw error;
    }
  }

  private answeringTurn?: string;
  isAnswering(): boolean {
    return this.answeringTurn !== undefined && this.answeringTurn === this.state.payload.activeTurn?.turnId;
  }

  /** Mutation facts only; subscribers and read-only history loading are not writes. */
  handoffAdmissionState() {
    const state = this.state.payload;
    return { connected: !state.runtimeInfo.connection || state.runtimeInfo.connection.state === 'connected',
      synchronized: this.boundarySeen, closed: this.closed, status: state.status, activeTurn: state.activeTurn !== null,
      pendingInteractions: state.pendingInteractions.length, commandWork: this.pendingCommandExecutions,
      settingWork: this.settingChanges.hasUnsettledWork(), backgroundTasks: state.runtimeInfo.backgroundTasks ?? [], childSessions: state.runtimeInfo.childSessions ?? [] };
  }

  /** Small safety predicate without cloning the potentially large snapshot. */
  canReleaseIdle(): boolean {
    const state = this.state.payload;
    return !this.closed && !this.settingChanges.hasUnsettledWork() && this.listeners.size === 0 && !this.historyLoading
      && this.pendingCommandExecutions === 0 && (state.status === 'idle' || state.status === 'closed') && state.activeTurn === null
      && state.pendingInteractions.length === 0
      // Background work its CLI still runs after the turn is work in progress: releasing the runtime would end it (conversation-column V28).
      && !state.runtimeInfo.childSessions?.some(child => child.observation === 'live' && child.status === 'running')
      && !state.runtimeInfo.backgroundTasks?.some(task => task.status === 'running')
      && (!state.runtimeInfo.connection || state.runtimeInfo.connection.state === 'connected');
  }

  canRestartController(preservesNativeWork: boolean): boolean {
    const state = this.state.payload;
    return !this.closed && !this.settingChanges.hasUnsettledWork() && !this.historyLoading && this.pendingCommandExecutions === 0
      && state.pendingInteractions.length === 0
      && (!state.runtimeInfo.connection || state.runtimeInfo.connection.state === 'connected')
      && (preservesNativeWork || ((state.status === 'idle' || state.status === 'closed') && state.activeTurn === null));
  }

  snapshot(): AgentSnapshot {
    return structuredClone(this.state);
  }

  timelineCursor(): TimelineCursor {
    return this.timeline.cursor;
  }

  fetchTimeline(request: TimelinePageRequest): HistoryPage {
    if (request.agentId !== this.agentId) throw new Error('Timeline request identifies a different Agent.');
    const page = projectTimelinePage(this.timeline, request);
    if (!page.payload.reset && !page.payload.gap && this.olderHistoryCursor) page.payload.hasOlder = true;
    return page;
  }

  async loadTimeline(request: TimelinePageRequest): Promise<HistoryPage> {
    const page = this.fetchTimeline(request);
    if (request.direction !== 'before' || page.payload.reset || page.payload.gap || !this.olderHistoryCursor
      || page.payload.entries.length >= request.limit || !this.session.readTimelineHistory) return page;
    await this.readOlderPage();
    return this.fetchTimeline(request);
  }

  /** Reads one older page of native history into the timeline; callers that arrive while a read is running share it. */
  private readOlderPage(): Promise<void> {
    if (!this.historyLoading) {
      const timeline = this.timeline;
      const cursor = this.olderHistoryCursor;
      if (!cursor || !this.session.readTimelineHistory) return Promise.resolve();
      const load = async () => {
        const history = await this.session.readTimelineHistory!(cursor);
        if (this.closed || this.timeline !== timeline) return;
        if (history.nextCursor === cursor) throw new Error('Provider history cursor did not advance.');
        if (history.observations.some(row => row.delivery !== 'history' || row.event.type !== 'timeline')) throw new Error('Provider history page contains live runtime state.');
        for (const observation of [...history.observations].reverse()) {
          if (this.closed || this.timeline !== timeline) return;
          await this.applyObservation(observation, true);
        }
        if (this.timeline === timeline) this.olderHistoryCursor = history.nextCursor;
      };
      const pending = load().finally(() => { if (this.historyLoading === pending) this.historyLoading = undefined; });
      this.historyLoading = pending;
    }
    return this.historyLoading as Promise<void>;
  }

  /** Whether native history may hold rows older than the timeline's oldest. */
  hasOlderHistory(): boolean {
    return this.olderHistoryCursor !== undefined && this.session.readTimelineHistory !== undefined;
  }

  /** Reads one older page of native history into the timeline, as a reader scrolling back would. */
  async loadOlderHistory(): Promise<{ added: number; more: boolean }> {
    if (this.closed || !this.hasOlderHistory()) return { added: 0, more: false };
    const timeline = this.timeline;
    const before = timeline.rowCount();
    await this.readOlderPage();
    // A replacement while the page was read starts another timeline; what was read belongs to the old one.
    if (this.timeline !== timeline) return { added: 0, more: this.hasOlderHistory() };
    return { added: Math.max(0, timeline.rowCount() - before), more: this.hasOlderHistory() };
  }

  subscribe(listener: AgentManagerListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Follows this manager without being a viewer. The timeline and the events after it join without a gap. A manager that
   * is closed already tells the tap so at once and delivers nothing, so a follower never waits for events that cannot come.
   */
  subscribeJournal(tap: AgentJournalTap): AgentJournalSubscription {
    if (this.closed) {
      try { tap.closed(); } catch { /* A tap cannot keep the manager open. */ }
      return { rows: [], snapshot: this.snapshot(), release: () => undefined };
    }
    this.taps.add(tap);
    if (this.identityBroken) queueMicrotask(() => { if (!this.taps.has(tap)) return; try { tap.identityMissing?.(); } catch { /* A tap cannot keep the manager open. */ } });
    return { rows: this.timelineRows(), snapshot: this.snapshot(), release: () => { this.taps.delete(tap); } };
  }

  /** The timeline's rows, oldest first, with the item identity each came with. */
  timelineRows(): CanonicalTimelineRow[] {
    return [...this.timeline.rows()];
  }

  /** The rows of one item in sequence order; none for an unknown key. */
  itemRows(key: string): CanonicalTimelineRow[] {
    return this.timeline.rowsOfItem(key);
  }

  /** The key of the item the attention cursor points at, when that row is still in the timeline. */
  attentionItemKey(): string | undefined {
    // A prepended row can take sequence 0 or below; the attention cursor never points at one.
    return this.attentionCursor.epoch === this.timeline.epoch && this.attentionCursor.seq > 0 ? this.timeline.itemKeyAt(this.attentionCursor.seq) : undefined;
  }

  replaceTimeline(epoch: string): void {
    if (!this.resetTimeline(epoch)) return;
    this.emit({ type: 'timeline_rebuilt', agentId: this.agentId, cursor: this.timeline.cursor });
  }

  private resetTimeline(epoch: string): boolean {
    if (epoch === this.timeline.epoch) return false;
    this.timeline = new TimelineStore(epoch);
    this.attentionCursor = { epoch, seq: 0 };
    delete this.state.payload.attention; this.attentionTurnId = undefined;
    this.seenProviderRecords.clear();
    this.olderHistoryCursor = undefined;
    this.historyLoading = undefined;
    this.emit({ type: 'timeline_replacement', agentId: this.agentId, epoch });
    return true;
  }

  private readonly operationContext = new AsyncLocalStorage<{ beforeDispatch?: () => void; settingBeforeDispatch?: () => void }>();

  /** Keep admission attached to the operation across queues and asynchronous preparation. */
  runOperation<T>(work: () => Promise<T>, beforeDispatch?: () => void, settingBeforeDispatch?: () => void): Promise<T> {
    return this.operationContext.run({ beforeDispatch, settingBeforeDispatch }, work);
  }

  private async prepareOperation<T>(prepare: (dispatch: <R>(work: () => Promise<R>) => Promise<R>) => Promise<T>): Promise<T> {
    const context = this.operationContext.getStore();
    let dispatched = false;
    let nativeRejection: unknown;
    try {
      return await prepare(work => {
        context?.beforeDispatch?.();
        dispatched = true;
        try { return work().catch(error => { nativeRejection = error; throw error; }); }
        catch (error) { nativeRejection = error; throw error; }
      });
    } catch (error) {
      if (dispatched && error instanceof AgentOperationRejectedError && error !== nativeRejection) {
        throw new Error('Operation failed after native dispatch.', { cause: error });
      }
      if (!context || dispatched || error instanceof AgentOperationRejectedError) throw error;
      const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : 'operation_rejected';
      throw new AgentOperationRejectedError(code, error instanceof Error ? error.message : 'Operation preparation failed.');
    }
  }

  validateOperation(kind: SessionOperationKind, interactionId?: string): void {
    const availability = sessionOperationAvailability(this.state.payload, kind, { synchronized: this.boundarySeen, closed: this.closed, interactionId });
    if (!availability.allowed) throw new AgentOperationRejectedError(availability.code, availability.reason);
  }

  async sendMessage(text: string, options?: AgentMessageOptions): Promise<AgentInputAcceptance | void> {
    return this.prepareOperation(async dispatch => {
      if (this.pendingCommandExecutions > 0) throw new AgentBusyError('The Agent is busy executing a native command.');
      return this.serializeCommand(async () => {
        this.validateOperation(options?.delivery === 'next_turn' ? 'queue_message' : 'send_message');
        if (!this.session.capabilities.sendMessage) throw new UnsupportedAgentCapabilityError('send_message');
        if (options?.delivery === 'next_turn' && this.session.capabilities.queueMessage !== true) throw new UnsupportedAgentCapabilityError('queue_message');
        if (options === undefined) return dispatch(() => this.session.sendMessage(text));
        return dispatch(() => this.session.sendMessage(text, options));
      });
    });
  }

  private effectiveCapabilities(): AgentSession['capabilities'] {
    const capabilities = structuredClone(this.session.capabilities);
    capabilities.sessionControl = 'shared';
    if (!this.inputImageStore || !this.session.sendMessageContent || !capabilities.sendMessage) delete capabilities.imageInput;
    if (!this.inputResourceStore || !this.session.sendMessageContent || !capabilities.sendMessage) delete capabilities.resourceInput;
    return capabilities;
  }

  private imageScope(scope = 'standalone'): string {
    const nativeSessionId = this.state.payload.runtimeInfo.sessionId;
    if (!nativeSessionId) throw new Error('Image uploads require a durable native session identity.');
    return JSON.stringify([scope, this.provider.providerId, nativeSessionId]);
  }

  private requireImageStore(): InputImageStore {
    if (!this.session.capabilities.sendMessage || !this.session.capabilities.imageInput || !this.session.sendMessageContent || !this.inputImageStore) throw new UnsupportedAgentCapabilityError('image_input');
    return this.inputImageStore;
  }

  beginImageUpload(input: ImageUploadDeclaration, scope?: string): Promise<ImageUploadReceipt> {
    return this.requireImageStore().begin(this.imageScope(scope), input);
  }
  chunkImageUpload(input: ImageUploadChunk, scope?: string): Promise<ImageUploadReceipt> {
    return this.requireImageStore().chunk(this.imageScope(scope), input);
  }
  finishImageUpload(uploadId: string, scope?: string): Promise<ImageUploadReceipt> {
    return this.requireImageStore().finish(this.imageScope(scope), uploadId);
  }
  private requireResourceStore(): InputResourceStore {
    if (!this.session.capabilities.sendMessage || !this.session.capabilities.resourceInput || !this.session.sendMessageContent || !this.inputResourceStore) throw new UnsupportedAgentCapabilityError('resource_input');
    return this.inputResourceStore;
  }
  beginResourceUpload(input: ResourceUploadDeclaration, scope?: string): Promise<ResourceUploadReceipt> { return this.requireResourceStore().begin(this.imageScope(scope), input); }
  chunkResourceUpload(input: ResourceUploadChunk, scope?: string): Promise<ResourceUploadReceipt> { return this.requireResourceStore().chunk(this.imageScope(scope), input); }
  finishResourceUpload(uploadId: string, scope?: string): Promise<ResourceUploadReceipt> { return this.requireResourceStore().finish(this.imageScope(scope), uploadId); }
  downloadResource(resourceId: string, offset: number, scope?: string): Promise<ResourceMetadata & {offset:number;contentBase64:string}> {
    if (!this.inputResourceStore) throw new UnsupportedAgentCapabilityError('resource_input');
    return this.inputResourceStore.readChunk(this.imageScope(scope), resourceId, offset);
  }
  private async resolveMessageContent(parts: readonly MessagePart[], scope?: string): Promise<AgentInputPart[]> {
    const images = parts.filter(part => part.type === 'image');
    const resources = parts.filter(part => part.type === 'resource');
    const resolvedImages = images.length ? await this.requireImageStore().resolveAndPin(this.imageScope(scope), images) : [];
    const resolvedResources = resources.length ? await this.requireResourceStore().resolveAndPin(this.imageScope(scope), resources) : [];
    let image = 0, resource = 0;
    return parts.map(part => part.type === 'image' ? resolvedImages[image++]! : part.type === 'resource' ? resolvedResources[resource++]! : {...part});
  }
  async validateMessageContent(parts: readonly MessagePart[], options?: AgentMessageOptions, scope?: string): Promise<void> {
    if (!parts.some(part => part.type !== 'text')) return;
    if (options?.delivery === 'next_turn' && this.session.capabilities.queueMessage !== true) throw new UnsupportedAgentCapabilityError('queue_message');
    await this.resolveMessageContent(parts, scope);
  }
  async sendMessageContent(parts: readonly MessagePart[], options?: AgentMessageOptions, scope?: string): Promise<AgentInputAcceptance | void> {
    if (!parts.some(part => part.type !== 'text')) return this.sendMessage(parts.map(part => part.type === 'text' ? part.text : '').join(''), options);
    return this.prepareOperation(async dispatch => {
      if (this.pendingCommandExecutions > 0) throw new AgentBusyError('The Agent is busy executing a native command.');
      return this.serializeCommand(async () => {
        this.validateOperation(options?.delivery === 'next_turn' ? 'queue_message' : 'send_message');
        if (options?.delivery === 'next_turn' && this.session.capabilities.queueMessage !== true) throw new UnsupportedAgentCapabilityError('queue_message');
        const resolved = await this.resolveMessageContent(parts, scope);
        this.validateOperation(options?.delivery === 'next_turn' ? 'queue_message' : 'send_message');
        return dispatch(() => this.session.sendMessageContent!(resolved, options));
      });
    });
  }

  /**
   * Whether the input sent with `inputId` reached the CLI (gap 5), for a provider that declares its CLI keeps client ids
   * (`behaviour.input.identity` `echoes_client_id`): `delivered` when a user row carries it as its `clientMessageId`; `not_delivered` when
   * none does once native history is read and nothing runs that could still record it; `unknown` otherwise, and always for a CLI that
   * keeps no client id. It sends nothing, so an input is never sent twice.
   */
  async settleInput(inputId: string): Promise<'delivered' | 'not_delivered' | 'unknown'> {
    if (resolveAgentProviderBehaviour(this.provider).input.identity !== 'echoes_client_id') return 'unknown';
    if (this.timeline.rows().some(row => row.item.type === 'user_message' && row.item.clientMessageId === inputId)) return 'delivered';
    const state = this.state.payload;
    const quiet = !this.closed && this.boundarySeen && (state.status === 'idle' || state.status === 'failed') && state.activeTurn === null && state.pendingInteractions.length === 0;
    return quiet ? 'not_delivered' : 'unknown';
  }

  async setPlanning(active: boolean): Promise<void> {
    return this.prepareOperation(async dispatch => {
      return this.serializeCommand(async () => {
        if (this.session.capabilities.planning !== true || !this.session.setPlanning) {
          throw new UnsupportedAgentCapabilityError('set_planning');
        }
        const state = this.state.payload;
        if (state.status !== 'idle' || state.activeTurn !== null || state.pendingInteractions.length > 0) throw new AgentBusyError();
        this.validateOperation('set_planning');
        await dispatch(() => this.session.setPlanning!(active));
        await this.refreshRuntimeInfo();
      });
    });
  }

  async setSessionSetting(id: string, value: string): Promise<void> {
    const context = this.operationContext.getStore();
    const continuation = { ...context, beforeDispatch: context?.settingBeforeDispatch ?? context?.beforeDispatch };
    const accept = (lifecycle?: SessionSettingIntentLifecycle) => this.prepareOperation(async dispatch => {
      if (this.session.capabilities.sessionSettings !== true || !this.session.setSessionSetting) {
        throw new UnsupportedAgentCapabilityError('set_session_setting');
      }
      this.validateOperation('set_session_setting');
      const setting = validateSessionSetting(this.state.payload.runtimeInfo.settings, id, value);
      const intent: SessionSettingIntentLifecycle = {
        run: work => this.operationContext.run(continuation, () => lifecycle ? lifecycle.run(work) : work()),
        confirmed: () => lifecycle?.confirmed(),
        terminated: () => lifecycle?.terminated(),
      };
      // The receipt acknowledges the accepted intent; the snapshot carries its eventual outcome.
      await dispatch(async () => this.settingChanges.accept(setting, value, intent));
    });
    return this.settingIntent ? this.settingIntent(this, accept) : accept();
  }

  async listCommands(): Promise<AgentCommand[]> {
    if (this.closed) throw new Error('Agent session is closed.');
    if (this.session.capabilities.commands !== true || !this.session.listCommands) throw new UnsupportedAgentCapabilityError('list_commands');
    const resources = new Map<string, { commandId: string; locator: string }>();
    const commands = validateCommandDirectory(await this.session.listCommands()).map(({ documentation, ...command }): AgentCommand => {
      if (!documentation || !this.session.capabilities.readResource || !this.session.readResource || !normalizeFileLocator(documentation)) return command;
      const resourceId = `command:${createHash('sha256').update(JSON.stringify([this.agentId, command.id, documentation])).digest('hex')}`;
      resources.set(resourceId, { commandId: command.id, locator: documentation });
      return { ...command, documentation: { locator: documentation, resourceId, status: 'pending' } };
    });
    this.commandResources = resources;
    return commands;
  }

  async executeCommand(id: string, args: string): Promise<AgentCommandResult> {
    return this.prepareOperation(async dispatch => {
      this.pendingCommandExecutions += 1;
      try {
        return await this.serializeCommand(async () => {
          if (this.session.capabilities.commands !== true || !this.session.executeCommand) throw new UnsupportedAgentCapabilityError('execute_command');
          const commands = await this.listCommands();
          if (!commands.some((command) => command.id === id)) throw new AgentOperationRejectedError('unsupported_command', 'Native command is no longer available. Refresh the command list.');
          this.validateOperation('execute_command');
          const result = await dispatch(() => this.session.executeCommand!(id, args));
          await this.refreshRuntimeInfo();
          return result;
        });
      } finally { this.pendingCommandExecutions -= 1; }
    });
  }

  private serializeCommand<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.commandTail.then(() => {
      if (this.closed) throw new Error('Agent session is closed.');
      return operation();
    });
    this.commandTail = result.then(() => undefined, () => undefined);
    return result;
  }

  async steer(text: string): Promise<AgentInputAcceptance | void> {
    return this.prepareOperation(async dispatch => {
      if (!this.session.capabilities.steer || !this.session.steer) {
        throw new UnsupportedAgentCapabilityError('steer');
      }
      this.validateOperation('steer');
      return dispatch(() => this.session.steer!(text));
    });
  }

  async cancel(): Promise<void> {
    return this.prepareOperation(async dispatch => {
      if (!this.session.capabilities.cancel || !this.session.cancel) {
        throw new UnsupportedAgentCapabilityError('cancel');
      }
      this.validateOperation('cancel');
      await dispatch(() => this.session.cancel!());
    });
  }

  /** Stops the session's background work, where its adapter can; an adapter without the port stops nothing. */
  async stopBackground(): Promise<{ tasks: number }> {
    if (!this.session.stopBackground) return { tasks: 0 };
    return this.session.stopBackground();
  }

  async respondToInteraction(requestId: string, response: AgentInteractionResponse): Promise<void> {
    return this.prepareOperation(async dispatch => {
      this.validateOperation('interaction_response', requestId);
      this.validateInteractionResponse(requestId, response);
      try {
        await dispatch(() => {
          this.claimedInteractionIds.add(requestId);
          return this.session.respondToInteraction(requestId, response);
        });
      } catch (error) {
        // Only confirmed rejection permits another response; loss of a receipt does not.
        if (error instanceof AgentOperationRejectedError) this.claimedInteractionIds.delete(requestId);
        throw error;
      }
    });
  }

  /** The requests an answer was taken for and that are not yet resolved or withdrawn: a further answer to one is refused as stale. */
  claimedInteractions(): string[] { return [...this.claimedInteractionIds]; }

  validateInteractionResponse(requestId: string, response: AgentInteractionResponse): void {
    const pending = this.state.payload.pendingInteractions.find((request) => request.requestId === requestId);
    if (!pending || this.claimedInteractionIds.has(requestId)) {
      throw new InteractionResponseError('stale_interaction', 'Interaction request is no longer pending.');
    }
    try {
      validateInteractionResponse(pending, response);
    } catch {
      throw new InteractionResponseError(
        'invalid_interaction_response',
        'Interaction response does not satisfy the pending request.',
      );
    }
  }

  async readResource(requestId: string, resourceId: string, scope?: string): Promise<ResourceResponse> {
    const imageScope = this.imageResourceScopes.get(this.resourceIngestor.canonicalId(this.agentId, resourceId));
    if (imageScope !== undefined && imageScope !== this.imageScope(scope)) throw new Error('Image attachment belongs to another session scope.');
    const document = this.commandResources.get(resourceId);
    if (document && !this.closed) {
      const commands = await this.listCommands();
      if (commands.some((command) => command.id === document.commandId && command.documentation?.resourceId === resourceId)) {
        const acquisition = this.resourceIngestor.acquire({ agentId: this.agentId, locator: document.locator,
          reader: (locator) => this.session.readResource!(locator) });
        if (acquisition) {
          const binding = await acquisition.settled;
          const response = this.resourceIngestor.readResponse(requestId, this.agentId, binding.resourceId);
          return { ...response, payload: { ...response.payload, resourceId } };
        }
      }
    }
    this.restoreResource(resourceId);
    return this.resourceIngestor.readResponse(requestId, this.agentId, resourceId);
  }

  /** A resource settled before a restart has no record now; the first read starts reading it again and answers pending. */
  private restoreResource(resourceId: string): void {
    if (this.closed || !this.session.capabilities.readResource || !this.session.readResource) return;
    const restoring = this.resourceIngestor.restore(this.agentId, resourceId, locator => this.session.readResource!(locator));
    restoring?.then(() => {
      if (this.closed) return;
      const id = this.resourceIngestor.canonicalId(this.agentId, resourceId);
      this.emit({ type: 'resource_update', agentId: this.agentId, resourceId: id, state: this.resourceIngestor.readState(this.agentId, id) });
    }).catch(() => undefined);
  }

  async resolveResource(
    requestId: string,
    locator: string,
    sourceLocator?: string,
    scope?: string,
    allowFolder?: boolean,
  ): Promise<ResourceResolveResponse> {
    const reader = await this.localResourceReader;
    if (allowFolder && !locator.startsWith('input-image:')) {
      if (!reader || !this.allowFolder) throw new AgentOperationRejectedError('folder_not_allowed', 'This computer cannot allow folders for this conversation.');
      // The same policy that guards every read decides what may be allowed: never a folder too broad or a place never shared.
      const allowable = await reader.allowableFolder(locator, sourceLocator);
      if ('refusal' in allowable) throw new AgentOperationRejectedError('folder_not_allowed', allowable.refusal);
      await this.allowFolder(allowable.folder);
    }
    const identity = localResourceIdentity(locator.startsWith('input-image:') ? this.imageScope(scope) : 'local', locator, sourceLocator);
    const acquisition = this.resourceIngestor.acquire({
      agentId: this.agentId,
      locator,
      normalizedLocator: identity,
      readLocator: identity,
      reader: async () => locator.startsWith('input-image:') && this.inputImageStore
        ? this.inputImageStore.read(this.imageScope(scope), locator)
        : reader
        ? reader.read(locator, sourceLocator)
        : { status: 'unavailable', reason: 'This Agent session has no authorized local resource root.' },
    });
    if (!acquisition) throw new Error('Local resource locator could not be registered.');
    const binding = await acquisition.settled;
    if (locator.startsWith('input-image:')) this.imageResourceScopes.set(binding.resourceId, this.imageScope(scope));
    return {
      protocolVersion: PROTOCOL_VERSION,
      type: 'resource_resolve_response',
      payload: { requestId, agentId: this.agentId, binding, state: this.resourceIngestor.readState(this.agentId, binding.resourceId) },
    };
  }

  async readResourceRange(requestId: string, locator: string, sourceLocator: string | undefined, offset: number, length: number): Promise<ResourceRangeResponse> {
    const reader = await this.localResourceReader;
    const state: ResourceRangeState = reader ? await reader.readRange(locator, sourceLocator, offset, length)
      : { status: 'unavailable', reason: 'This Agent session has no authorized local resource root.' };
    return { protocolVersion: PROTOCOL_VERSION, type: 'resource_range_response', payload: { requestId, agentId: this.agentId, state } };
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.settingChanges.close();
    this.resolveReadiness();
    this.listeners.clear();
    for (const tap of [...this.taps]) {
      this.taps.delete(tap);
      try { tap.closed(); } catch { /* A tap cannot keep the manager open. */ }
    }
    try {
      await this.session.dispose();
    } finally {
      // The provider is closed by now; a stream that still does not end has nothing left to deliver, so the close does not wait for it.
      await Promise.race([this.settled.catch(() => undefined), new Promise<void>(resolve => { setTimeout(resolve, AGENT_CLOSE_SETTLE_MS).unref?.(); })]);
    }
  }

  private async consume(): Promise<void> {
    try {
      for await (const item of this.session.observe()) {
        if (this.closed) break;
        if (item.type === 'timeline_replacement') {
          if (!this.boundarySeen) throw new Error('Provider replaced Timeline before history readiness.');
          if (item.observations.some((observation) => observation.event.type !== 'timeline')) throw new Error('Provider Timeline replacement contains non-Timeline state.');
          this.resetTimeline(randomUUID());
          this.olderHistoryCursor = item.olderCursor;
          for (const observation of item.observations) await this.applyObservation(observation);
          this.emit({ type: 'timeline_rebuilt', agentId: this.agentId, cursor: this.timeline.cursor });
          continue;
        }
        if (item.type === 'history_boundary') {
          if (this.boundarySeen) throw new Error('Provider emitted more than one history boundary.');
          this.historicalInteractions.clear();
          this.boundarySeen = true;
          this.olderHistoryCursor = item.olderCursor;
          for (const observation of this.bufferedLive.splice(0)) await this.applyObservation(observation);
          this.resolveReadiness();
          continue;
        }
        if (!this.boundarySeen && item.delivery === 'live') {
          this.bufferedLive.push(item);
          continue;
        }
        if (this.boundarySeen && item.delivery === 'history') {
          throw new Error('Provider emitted history after its history boundary.');
        }
        await this.applyObservation(item);
      }
      if (!this.closed) {
        if (!this.boundarySeen) {
          throw new Error('Provider observation stream ended before history readiness.');
        }
        throw new Error('Provider observation stream ended unexpectedly.');
      }
    } catch (error) {
      if (!this.readySettled) {
        this.rejectReadiness(error);
        throw error;
      }
      if (!this.closed) this.applyObservationFailure(error);
    }
  }

  private resolveReadiness(): void {
    if (this.readySettled) return;
    this.readySettled = true;
    this.resolveReady();
  }

  private rejectReadiness(error: unknown): void {
    if (this.readySettled) return;
    this.readySettled = true;
    this.rejectReady(error);
  }

  private applyObservationFailure(_error: unknown): void {
    const timestamp = this.clock().toISOString();
    const event: Extract<AgentStreamEvent, { type: 'runtime_updated' }> = {
      type: 'runtime_updated', provider: this.provider.providerId,
      runtimeInfo: { ...this.state.payload.runtimeInfo,
        connection: { state: 'unavailable', reason: 'Provider observation stream failed.' } },
    };
    this.applyStateEvent(event, timestamp);
    this.emitStream(event, timestamp);
  }

  private async applyObservation(observation: ProviderObservation, historical = false): Promise<void> {
    if (this.isDuplicate(observation)) return;
    this.checkIdentity(observation);
    let event = observation.event;
    if (event.type === 'runtime_updated') event = this.withGoalOverlay(event);
    if (observation.delivery === 'history' && event.type === 'background_activity_updated') {
      this.timeline.updateBackground(event.background);
      this.remember(observation);
      this.emitStream(event, new Date(observation.occurredAt).toISOString(), undefined, 'history');
      return;
    }
    // Persisted lifecycle records describe the past, not callable interactions or current execution.
    if (observation.delivery === 'history' && event.type !== 'timeline') {
      if ((event.type === 'usage_updated' || event.type === 'turn_completed') && event.usage) {
        if (!this.acceptUsageObservation(observation)) return;
        this.state.payload.lastUsage = updateUsageSnapshot(this.state.payload.lastUsage, event.usage);
      }
      if (event.type === 'interaction_requested') {
        this.historicalInteractions.set(event.request.requestId, event.request);
        this.remember(observation);
      } else if (event.type === 'interaction_resolved') {
        const request = this.historicalInteractions.get(event.requestId);
        this.historicalInteractions.delete(event.requestId);
        if (request && request.kind === event.response.kind) {
          await this.applyObservation({ ...observation, event: { type: 'timeline', provider: event.provider,
            ...(event.turnId === undefined ? {} : { turnId: event.turnId }),
            item: { type: 'interaction', request, response: event.response } } }, historical);
        }
      } else if (event.type === 'interaction_invalidated') {
        this.historicalInteractions.delete(event.requestId);
      }
      return;
    }
    if (event.type !== 'timeline' && !this.acceptNativeStateRevision(observation)) return;
    if ((event.type === 'usage_updated' || event.type === 'turn_completed') && event.usage
      && !this.acceptUsageObservation(observation)) {
      if (event.type === 'usage_updated') {
        this.remember(observation);
        return;
      }
      // History may retain usage before the same live completion closes its active turn.
      event = { ...event };
      delete event.usage;
    }
    if (event.type === 'timeline' && event.item.type === 'interaction') {
      event = { ...event, item: { ...event.item, request: redactInteractionRequest(event.item.request), response: redactInteractionResponse(event.item.request, event.item.response) } };
    } else if (event.type === 'interaction_requested') {
      event = { ...event, request: redactInteractionRequest(event.request) };
    } else if (event.type === 'interaction_resolved') {
      const resolvedRequestId = event.requestId;
      const request = this.state.payload.pendingInteractions.find(({ requestId }) => requestId === resolvedRequestId);
      // Orphan resolutions have no trusted sensitivity metadata, so retain no answer values.
      event = { ...event, response: redactInteractionResponse(request ?? { kind: 'question', requestId: event.requestId, questions: [] }, event.response) };
    }
    if (event.type === 'timeline') {
      const timeline = this.timeline;
      const result = timeline[historical ? 'prepend' : 'append']({
        providerId: event.provider,
        sourceKey: observation.sourceKey,
        ...(observation.nativeRevision === undefined ? {} : { nativeRevision: observation.nativeRevision }),
        occurredAt: observation.occurredAt,
        ...(event.turnId === undefined ? {} : { turnId: event.turnId }),
        item: event.item,
        ...(observation.itemIdentity === undefined ? {} : { identity: observation.itemIdentity }),
      });
      if (result.status === 'duplicate') return;
      // Keep the answer protected across pauses, usage reports and trailing item completions.
      const active = this.state.payload.activeTurn?.turnId;
      if (!historical && observation.delivery === 'live' && active && (!event.turnId || event.turnId === active)) {
        if (event.item.type === 'assistant_message') this.answeringTurn = active;
        if (event.item.type === 'tool_call' && event.item.status === 'running') this.answeringTurn = undefined;
      }
      this.remember(observation);
      const acquisitions = discoverTimelineLocators(event.item)
        .map(({ locator, normalizedLocator }) => {
          const readLocator = providerReadLocator(observation, normalizedLocator);
          return this.resourceIngestor.acquire({
            agentId: this.agentId,
            locator,
            ...(readLocator === undefined ? {} : { readLocator }),
            durable: true,
            ...(this.session.capabilities.readResource && this.session.readResource
              ? { reader: (target: string) => this.session.readResource!(target) }
              : {}),
          });
        })
        .filter((acquisition) => acquisition !== undefined);
      const resources = acquisitions.map(({ binding }) => binding);
      const row = resources.length === 0 ? result.row : timeline.bindResources(result.row.seq, resources);
      acquisitions.forEach((acquisition, index) => {
        void acquisition.settled.then((binding) => {
          const previous = resources[index];
          resources[index] = binding;
          timeline.bindResources(result.row.seq, resources);
          if (previous && previous.resourceId !== binding.resourceId) {
            this.emit({
              type: 'timeline_resource_binding_replaced',
              agentId: this.agentId,
              epoch: result.row.epoch,
              seq: result.row.seq,
              itemKey: rowItemKey(result.row),
              previous,
              replacement: binding,
            });
          }
          this.emit({
            type: 'resource_update',
            agentId: this.agentId,
            resourceId: binding.resourceId,
            state: this.resourceIngestor.readState(this.agentId, binding.resourceId),
          });
        }).catch(() => undefined);
      });
      if (!historical) {
        if (observation.delivery === 'live') this.observeAttention(event, { epoch: row.epoch, seq: row.seq });
        else this.attentionCursor = { epoch: row.epoch, seq: row.seq };
        this.emitStream(event, row.timestamp, row, observation.delivery);
      }
      return;
    }
    const timestamp = new Date(observation.occurredAt).toISOString();
    if (event.type === 'interaction_resolved') {
      const request = this.state.payload.pendingInteractions.find(({ requestId, kind }) => requestId === event.requestId && kind === event.response.kind);
      if (request) {
        const completed: Extract<AgentStreamEvent, { type: 'timeline' }> = {
          type: 'timeline', provider: event.provider,
          ...(event.turnId === undefined ? {} : { turnId: event.turnId }),
          item: { type: 'interaction', request: structuredClone(request), response: structuredClone(event.response) },
        };
        const result = this.timeline.append({
          providerId: event.provider, sourceKey: observation.sourceKey, occurredAt: observation.occurredAt,
          ...(observation.nativeRevision === undefined ? {} : { nativeRevision: observation.nativeRevision }),
          ...(event.turnId === undefined ? {} : { turnId: event.turnId }),
          item: completed.item,
          ...(observation.itemIdentity === undefined ? {} : { identity: observation.itemIdentity }),
        });
        if (result.status === 'appended') this.emitStream(completed, result.row.timestamp, result.row);
      }
    }
    this.applyStateEvent(event, timestamp);
    this.remember(observation);
    this.emitStream(event, timestamp);
    if (event.type === 'interaction_requested') {
      this.emit({
        type: 'interaction_requested',
        agentId: this.agentId,
        request: structuredClone(event.request),
      });
    } else if (event.type === 'interaction_resolved') {
      this.emit({
        type: 'interaction_resolved',
        agentId: this.agentId,
        requestId: event.requestId,
        response: structuredClone(event.response),
      });
    } else if (event.type === 'interaction_invalidated') {
      this.emit({
        type: 'interaction_invalidated',
        agentId: this.agentId,
        requestId: event.requestId,
        reason: event.reason,
        ...(event.turnId === undefined ? {} : { turnId: event.turnId }),
      });
    }
  }

  private withGoalOverlay<E extends Extract<AgentStreamEvent, { type: 'runtime_updated' }>>(event: E): E {
    return this.goalOverlay ? { ...event, runtimeInfo: { ...event.runtimeInfo, goal: structuredClone(this.goalOverlay) } } : event;
  }

  /** Shows the goal the Relay keeps for this session, or none, as the session's goal; announced only when it changes. */
  setGoalOverlay(goal: AgentSessionGoal | undefined): void {
    if (this.closed || isDeepStrictEqual(goal, this.goalOverlay)) return;
    this.goalOverlay = goal ? structuredClone(goal) : undefined;
    const { goal: _native, ...rest } = this.state.payload.runtimeInfo;
    const event: Extract<AgentStreamEvent, { type: 'runtime_updated' }> = { type: 'runtime_updated', provider: this.provider.providerId, runtimeInfo: this.goalOverlay ? { ...rest, goal: structuredClone(this.goalOverlay) } : rest };
    const timestamp = this.clock().toISOString();
    this.applyStateEvent(event, timestamp);
    this.emitStream(event, timestamp);
  }

  /** Sets, pauses, resumes or clears the CLI's own goal for a bot; the runtime information is read again after it. */
  async setGoal(request: AgentGoalRequest): Promise<void> {
    return this.prepareOperation(async dispatch => {
      if (!this.session.setGoal) throw new UnsupportedAgentCapabilityError('set_goal');
      await dispatch(() => this.session.setGoal!(request));
      await this.refreshRuntimeInfo();
    });
  }

  private async refreshRuntimeInfo(refreshSettings = false): Promise<void> {
    const revision = this.nativeStateRevision;
    const readRevision = ++this.runtimeReadRevision;
    const runtimeInfo = await this.session.runtimeInfo(refreshSettings ? { refreshSettings: true } : undefined);
    if (this.closed || revision !== this.nativeStateRevision || readRevision !== this.runtimeReadRevision) return;
    this.applyStateEvent(this.withGoalOverlay({ type: 'runtime_updated', provider: this.provider.providerId, runtimeInfo }), this.clock().toISOString(), false);
  }

  private observeAttention(event: Extract<AgentStreamEvent, { type: 'timeline' }>, cursor: TimelineCursor): void {
    const item = event.item;
    this.attentionTurnId = item.background ? event.turnId : undefined;
    const previous = this.state.payload.attention;
    let background = item.background;
    if (background) background = mergeBackgroundActivity(previous?.background, background);
    const actionable = item.type === 'interaction' || item.type === 'error' || item.type === 'agent_communication'
      || item.type === 'tool_call' && (item.status === 'failed' || item.status === 'canceled');
    if (background && actionable) background = { ...background, status: 'failed' };
    if (!background || background.status === 'visible' || background.status === 'failed') this.attentionCursor = cursor;
    if (previous || background) {
      this.state.payload.attention = { cursor: this.attentionCursor, ...(background ? { background } : {}) };
      if (JSON.stringify(previous?.background) !== JSON.stringify(background)) {
        this.emit({ type: 'agent_state', agentId: this.agentId, snapshot: this.snapshot(), cursor: this.timeline.cursor });
      }
    }
  }

  private applyStateEvent(event: Exclude<AgentStreamEvent, { type: 'timeline' }>, timestamp: string, nativeObservation = true): void {
    if (event.type === 'background_activity_updated') {
      this.timeline.updateBackground(event.background);
      const background = mergeBackgroundActivity(this.state.payload.attention?.background, event.background);
      if (background.status === 'visible' || background.status === 'failed') this.attentionCursor = this.timeline.cursor;
      this.state.payload.attention = { cursor: this.attentionCursor, background };
      this.attentionTurnId = event.turnId;
    }
    const attention = this.state.payload.attention;
    if (attention?.background && event.type === 'turn_started' && event.turnId !== this.attentionTurnId) {
      delete attention.background; this.attentionTurnId = undefined;
    }
    if (attention?.background && 'turnId' in event && event.turnId === this.attentionTurnId && (event.type === 'turn_failed' || event.type === 'turn_canceled'
      || event.type === 'turn_completed' && attention.background.status === 'pending')) {
      attention.background = { ...attention.background, status: 'failed' };
      this.timeline.updateBackground(attention.background);
      attention.cursor = this.timeline.cursor;
      this.attentionCursor = attention.cursor;
    }
    this.nativeStateRevision += 1;
    if (event.type === 'interaction_resolved' || event.type === 'interaction_invalidated') this.claimedInteractionIds.delete(event.requestId);
    this.applyingState = true;
    this.state.payload = reduceSessionState(this.state.payload, event, timestamp);
    if (event.type === 'runtime_updated') {
      this.state.payload.capabilities = this.effectiveCapabilities();
      this.settingChanges.observe(event.runtimeInfo, nativeObservation);
    }
    this.applyingState = false;
    this.emit({ type: 'agent_state', agentId: this.agentId, snapshot: this.snapshot(), cursor: this.timeline.cursor });
  }

  private isDuplicate(observation: ProviderObservation, domain: 'event' | 'usage' = 'event'): boolean {
    return this.seenProviderRecords.get(JSON.stringify([domain, observation.sourceKey]))?.has(observation.nativeRevision ?? null) ?? false;
  }

  private acceptNativeStateRevision(observation: ProviderObservation, domain: 'event' | 'usage' = 'event'): boolean {
    if (observation.nativeRevision === undefined) return true;
    const key = JSON.stringify([domain, observation.sourceKey]);
    const revision = this.nativeStateVersions.get(key);
    if (revision !== undefined && observation.nativeRevision <= revision) return false;
    this.nativeStateVersions.set(key, observation.nativeRevision);
    return true;
  }

  private acceptUsageObservation(observation: ProviderObservation): boolean {
    if (this.isDuplicate(observation, 'usage') || !this.acceptNativeStateRevision(observation, 'usage')) return false;
    this.remember(observation, 'usage');
    return true;
  }

  private remember(observation: ProviderObservation, domain: 'event' | 'usage' = 'event'): void {
    const key = JSON.stringify([domain, observation.sourceKey]);
    const revision = observation.nativeRevision ?? null;
    const revisions = this.seenProviderRecords.get(key);
    if (revisions) revisions.add(revision);
    else this.seenProviderRecords.set(key, new Set([revision]));
  }

  private emitStream(
    event: AgentStreamEvent,
    timestamp: string,
    row?: Extract<AgentManagerEvent, { type: 'agent_stream' }>['row'],
    delivery?: 'history' | 'live',
  ): void {
    this.emit({
      type: 'agent_stream',
      agentId: this.agentId,
      event,
      timestamp,
      ...(delivery === undefined ? {} : { delivery }),
      ...(row === undefined ? {} : { row }),
    });
  }

  private emit(event: AgentManagerEvent): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(structuredClone(event));
      } catch {
        this.listeners.delete(listener);
      }
    }
    for (const tap of [...this.taps]) {
      try {
        tap.event(structuredClone(event));
      } catch {
        this.taps.delete(tap);
        try { tap.closed(); } catch { /* A tap cannot keep the manager open. */ }
      }
    }
  }

  /** A journal-capable provider owes an identity to every timeline observation and every `interaction_resolved` one. */
  private checkIdentity(observation: ProviderObservation): void {
    if (!this.journalContract || this.identityBroken) return;
    const event = observation.event;
    if (event.type !== 'timeline' && event.type !== 'interaction_resolved') return;
    const key = observation.itemIdentity?.key;
    if (key !== undefined && key.length > 0 && key.length <= 4096 && !key.startsWith('controller:')) return;
    this.identityBroken = true;
    for (const tap of [...this.taps]) {
      try { tap.identityMissing?.(); } catch { /* A tap cannot keep the manager open. */ }
    }
  }
}

function providerReadLocator(observation: ProviderObservation, normalizedLocator: string): string | undefined {
  for (const reference of observation.resourceReferences ?? []) {
    if (!reference.readLocator || normalizeFileLocator(reference.locator) !== normalizedLocator) continue;
    return reference.readLocator;
  }
  return undefined;
}

/** The identity a resolved file is stored under: where it was read from (`local`, or an image scope), its source document and its locator. */
export function localResourceIdentity(origin: string, locator: string, sourceLocator?: string): string {
  return `${origin}:${sourceLocator?.length ?? 0}:${sourceLocator ?? ''}:${locator.length}:${locator}`;
}
