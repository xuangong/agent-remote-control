import { scanTimelineHistory, type TimelineSearchOptions, type TimelineSearchMatch } from './timeline-search.js';
import { timelineEntryKey } from '../replica/timeline-entry-key.js';
import { sessionHandoffScope, type SessionHandoffScope, type SessionHandoff, type SessionControlExtension, type SessionTakeControlOptions } from './session-control-extension.js';
import { remoteSessionState, type RemoteSessionState } from './session-state.js';
import { watchPageResume, pageHidden } from '../page-lifecycle.js';
import { equalJitter } from './reconnect-delay.js';
import { isSessionMutation, type SessionControlMessage, type SessionControlState } from '@orchardworks/agent-remote-protocol';
import {
  PROTOCOL_VERSION,
  type ImageUploadResult,
  type ResourceUploadResult,
  type ResourceDownloadResult,
  type MessagePart,
  type AgentInteractionResponse,
  type AgentMessageOptions,
  type ClientMessage,
  type CommandAcknowledgementMessage,
  type AgentCommand,
  type AgentCommandResult,
  type CommandListResponse,
  type CommandResultResponse,
  type HistoryPage,
  type InteractionResolvedMessage,
  type ResourceBinding,
  type ResourceRangeResponse,
  type ResourceRangeState,
  type ResourceResolveResponse,
  type ResourceResponse,
  type TimelineCursor,
  type TimelineDetail,
  type TimelineDirection,
  TIMELINE_DETAIL_MAX_ITEMS,
} from '@orchardworks/agent-remote-protocol';

import { uploadResource, downloadResource, checkResourceAborted, type ResourceTransferOptions, type ResourceUploadRequest } from './resource-upload.js';
import { uploadImage, checkUploadAborted, type ImageUploadOptions, type ImageUploadRequest } from './image-upload.js';
import { watchMessageEchoes } from './message-echo-sync.js';
import { anchorPosition } from '../replica/pending-messages.js';
import { canSettle, retriesSameOperation, transition, type SendState } from '../replica/send-state.js';
import type { AgentReplica } from '../replica/store.js';
import type { TimelineReduction } from '../replica/types.js';
import {
  NEW_ATTEMPT_SEND_CODES,
  RemoteOperationError,
  isUncertainSend,
  type RemoteAgentTransport,
  type RemoteConnection,
  type RemoteServerMessage,
} from './transport.js';
import { withMessageKey } from '../presentation/locale-choice.js';
import type { MessageKey } from '../presentation/messages.js';

/**
 * unavailable: the Relay refused the session; it is not retried until the page resumes or the session reopens, except while another native client
 * holds it, which the client checks again every `OWNED_RECHECK_MS` while the session is shown, without leaving the state.
 */
/**
 * Whether the page asks to be told that the Controller is preparing a session (`negotiate.preparing`). The page and the Relay deploy together, so only the instant of a deploy puts a new page
 * on an older Relay, which refuses the field and ends the channel with 1008; the channel pool then leaves the field out and negotiates again (`session-channel-transport.ts`).
 */
export const NEGOTIATES_PREPARING = true;
export type RemoteSessionStatus = 'idle' | 'connecting' | 'catching_up' | 'ready' | 'disconnected' | 'unavailable';

export interface RemoteSessionClientOptions {
  /** Share across transport replacement within one authority; defaults to the transport lifetime. */
  readonly handoffScope?: SessionHandoffScope;
  /** Stable native target identity when public bindings can change; defaults to agentId. */
  readonly handoffTarget?: string;
  readonly controlExtension?: SessionControlExtension;
  readonly requireSessionControl?: boolean;
  readonly observeOnly?: boolean;
  /** Pipeline recovery over the session wire; HTTP remains available for custom transports. */
  readonly timelineRecovery?: 'http' | 'websocket';
  readonly historyPageSize?: number;
  readonly connectionTimeoutMs?: number;
  readonly operationTimeoutMs?: number;
  readonly reconnectInitialDelayMs?: number;
  readonly reconnectMaxDelayMs?: number;
  readonly scheduleReconnect?: (delayMs: number, reconnect: () => void) => () => void;
  /** Random source in [0, 1] that spreads each reconnect delay over its upper half. */
  readonly reconnectJitter?: () => number;
  readonly requestId?: () => string;
  readonly operationId?: () => string;
}

type RemoteOperationResult = HistoryPage | TimelineDetail | SessionControlMessage | ImageUploadResult | ResourceUploadResult | ResourceDownloadResult | CommandAcknowledgementMessage | InteractionResolvedMessage | ResourceResponse | ResourceResolveResponse | ResourceRangeResponse | CommandListResponse | CommandResultResponse;

interface PendingOperation {
  readonly matches: (message: RemoteServerMessage) => message is RemoteOperationResult;
  readonly resolve: (message: RemoteOperationResult) => void;
  readonly reject: (error: RemoteOperationError) => void;
  readonly timeout: ReturnType<typeof setTimeout> | undefined;
}

const TAIL_LIMIT_MAX = 200;
/** How often a shown session another native client holds is checked again: it returns within this long of that client ending. */
export const OWNED_RECHECK_MS = 2_000;
/** How many connections may ask whether one unconfirmed message arrived, so a connection that drops on the question cannot loop. */
const SETTLEMENT_ASKS = 3;

export class RemoteSessionClient {
  private control?: SessionControlState;
  private readonly controlExtension?: SessionControlExtension;
  private nativeTakeover?: AbortController;
  private readonly handoff: SessionHandoff;
  private controlSupported = false;
  /** The Relay echoed `itemDetail`: it marks detail-less entries and answers `timeline_detail_request`. */
  private itemDetailSupported = false;
  private controlRequested = false;
  private controlAcquiring = false;
  private controlReady?: Promise<void>;
  private resolveControlReady?: () => void;
  private readonly requireSessionControl: boolean;
  private readonly observeOnly: boolean;
  private readonly historyPageSize: number;
  private readonly timelineRecovery: 'http' | 'websocket';
  private subscriptionReady?: Promise<void>;
  private resolveSubscriptionReady?: () => void;
  private readonly connectionTimeoutMs: number;
  private connectionDeadline?: ReturnType<typeof setTimeout>;
  private pageHidden = false;
  private connectionOpen = false;
  /** Reads waiting for the connection to open: a file read made while the session connects goes once it opens. */
  private readonly openWaiters = new Set<() => void>();
  private readonly operationTimeoutMs: number;
  private readonly reconnectInitialDelayMs: number;
  private readonly reconnectMaxDelayMs: number;
  private readonly scheduleReconnectTask: (delayMs: number, reconnect: () => void) => () => void;
  private readonly reconnectJitter: () => number;
  private readonly createRequestId: () => string;
  private readonly createOperationId: () => string;
  private readonly statusListeners = new Set<(status: RemoteSessionStatus) => void>();
  private readonly pendingOperations = new Map<string, Map<string, PendingOperation>>();
  private connection: RemoteConnection | undefined;
  private unsubscribeDiagnostic: (() => void) | undefined;
  private stopMessageEchoSync?: () => void;
  private recovery: AbortController | undefined;
  private olderHistory?: { controller: AbortController; promise: Promise<void> };
  private generation = 0;
  private uploadQueue: Promise<unknown> = Promise.resolve();
  private readonly imageDigests = new Map<string, string>();
  private requestCounter = 0;
  /** Makes this client's default request ids differ from every other client's. */
  private readonly clientToken = Math.random().toString(36).slice(2, 10) || 'x';
  private reconnectAttempt = 0;
  private unwatchResume?: () => void;
  private cancelReconnect: (() => void) | undefined;
  private subscriptionRequestId: string | undefined;
  private currentStatus: RemoteSessionStatus = 'idle';
  /** A view shows the session; the Relay gives streams to sessions in use first. */
  private active = true;
  private inactiveSince?: number;
  /** The Relay closed the subscription for one in more recent use; it reconnects when it is in use again. */
  private paused = false;
  /** The session is unavailable because another native client holds it, so it is checked again. */
  private ownedRefusal = false;
  /** Unconfirmed messages whose settlement is being asked, and how often each was asked, by message id. */
  private readonly settling = new Set<string>();
  private readonly settlementAsks = new Map<string, number>();

  constructor(
    private readonly agentId: string,
    private readonly transport: RemoteAgentTransport,
    private readonly replica: AgentReplica,
    options: RemoteSessionClientOptions = {},
  ) {
    this.controlExtension = options.controlExtension;
    this.handoff = (options.handoffScope ?? sessionHandoffScope(transport)).forTarget(options.handoffTarget ?? agentId);
    this.observeOnly = options.observeOnly ?? false;
    this.requireSessionControl = options.requireSessionControl ?? false;
    this.connectionTimeoutMs = options.connectionTimeoutMs ?? 20_000;
    this.historyPageSize = options.historyPageSize ?? 100;
    this.timelineRecovery = options.timelineRecovery ?? transport.timelineRecovery ?? 'http';
    this.operationTimeoutMs = options.operationTimeoutMs ?? 10_000;
    this.reconnectInitialDelayMs = options.reconnectInitialDelayMs ?? 250;
    this.reconnectMaxDelayMs = options.reconnectMaxDelayMs ?? 5_000;
    this.scheduleReconnectTask = options.scheduleReconnect ?? scheduleReconnect;
    this.reconnectJitter = options.reconnectJitter ?? Math.random;
    this.createRequestId = options.requestId ?? (() => `remote-web-${this.clientToken}-${++this.requestCounter}`);
    this.createOperationId = options.operationId ?? (() => crypto.randomUUID());
  }

  start(): void {
    this.unwatchResume?.();
    this.pageHidden = pageHidden();
    this.unwatchResume = watchPageResume(() => {
      this.pageHidden = false;
      queueMicrotask(() => {
        if (this.pageHidden) return;
        if (this.paused) { if (this.active) this.resume(); }
        else if (this.cancelReconnect || this.currentStatus === 'unavailable') {
          this.reconnectAttempt = 0;
          this.connect();
        } else if (this.currentStatus === 'connecting' || this.currentStatus === 'catching_up') this.armConnectionDeadline(this.generation);
      });
    }, () => {
      this.pageHidden = true;
      clearTimeout(this.connectionDeadline);
      this.connectionDeadline = undefined;
    });
    this.reconnectAttempt = 0;
    this.paused = false;
    this.connect();
  }

  /** Views report whether they show the session, so an unused one yields its stream first. */
  setActive(active: boolean): void {
    if (active === this.active) return;
    this.active = active;
    this.inactiveSince = active ? undefined : Date.now();
    this.connection?.setActive?.(active, this.inactiveSince);
    if (active && this.paused && !this.pageHidden) this.resume();
  }

  private resume(): void {
    if (!this.paused) return;
    this.paused = false;
    this.reconnectAttempt = 0;
    this.connect();
  }

  /** `quiet`: a check of a session another native client holds, which keeps the page's state until the Relay admits the session. */
  private connect(quiet = false): void {
    const generation = ++this.generation;
    if (this.connection) {
      this.rejectPendingOperations(
        'connection_disconnected',
        'Remote session connection disconnected.',
        true,
        'client.error.sessionDisconnected',
      );
    }
    this.stopConnection();
    this.control = undefined;
    this.controlSupported = false;
    this.itemDetailSupported = false;
    this.controlRequested = false;
    this.controlAcquiring = false;
    if (!quiet) {
      this.ownedRefusal = false;
      if (this.requireSessionControl) this.replica.setSessionControl({ access: 'checking', available: false });
      this.setStatus('connecting');
    }
    this.armConnectionDeadline(generation);
    this.unsubscribeDiagnostic = this.transport.onDiagnostic((diagnostic) => {
      if (generation !== this.generation) return;
      this.replica.reportDiagnostic(diagnostic.code, diagnostic.message, diagnostic.recoverable);
    });
    this.connection = this.transport.connect(this.agentId, {
      onOpen: () => {
        if (generation !== this.generation) return;
        this.connectionOpen = true;
        this.send({ protocolVersion: PROTOCOL_VERSION, type: 'negotiate', itemKeys: true, itemDetail: true, ...(NEGOTIATES_PREPARING ? { preparing: true as const } : {}) });
        for (const opened of [...this.openWaiters]) opened();
      },
      onMessage: (message) => this.receive(generation, message),
      onDisconnect: (closure) => {
        if (generation !== this.generation) return;
        if (closure?.permanent) this.refuseDisconnected(generation, closure.reason, closure.owned === true);
        // A session nobody uses waits for its next use instead of competing for a stream.
        else if (closure?.preempted || closure?.capacity && (!this.active || this.pageHidden)) this.pauseDisconnected(generation, closure.reason);
        else {
          if (closure?.capacity) this.replica.reportDiagnostic('session_capacity', closure.reason, true);
          this.restartDisconnected(generation);
        }
      },
    });
    if (!this.active) this.connection.setActive?.(false, this.inactiveSince);
  }

  stop(): void {
    this.nativeTakeover?.abort();
    this.unwatchResume?.(); this.unwatchResume = undefined;
    this.paused = false;
    this.generation += 1;
    this.rejectPendingOperations('operation_stopped', 'Remote session client was stopped.', false, 'client.error.sessionStopped');
    this.stopConnection();
    this.setStatus('idle');
  }

  subscribeStatus(listener: (status: RemoteSessionStatus) => void): () => void {
    this.statusListeners.add(listener);
    listener(this.currentStatus);
    return () => this.statusListeners.delete(listener);
  }

  getSessionState(): RemoteSessionState {
    return { ...remoteSessionState(this.replica.getState(), this.currentStatus), handoff: this.handoff.getState(this.control?.nativeOwner?.generation) };
  }

  subscribeSessionState(listener: (state: RemoteSessionState) => void): () => void {
    const notify = () => listener(this.getSessionState());
    const stopHandoff = this.handoff.subscribe(notify);
    const stopReplica = this.replica.subscribe(notify);
    const stopStatus = this.subscribeStatus(notify);
    return () => { stopHandoff(); stopReplica(); stopStatus(); };
  }

  async takeControl(options: SessionTakeControlOptions = {}): Promise<void> {
    if (!this.control) throw new RemoteOperationError('session_read_only', 'Session control is not available yet.', true, undefined, 'client.error.sessionControlPending');
    if (this.observeOnly) throw new RemoteOperationError('session_read_only', 'This client only observes the session.', false, undefined, 'client.error.observeOnly');
    const owner = this.control.nativeOwner;
    if (owner) {
      if (!this.controlExtension) throw new RemoteOperationError('native_control_unavailable', 'This connection cannot resume a native-owned session.', false, undefined, 'client.error.nativeControlUnavailable');
      if (this.nativeTakeover) throw new RemoteOperationError('native_control_in_progress', 'Native control is already being requested.', false, undefined, 'client.error.nativeControlInProgress');
      const controller = new AbortController();
      this.nativeTakeover = controller;
      const deadline = setTimeout(() => controller.abort(), this.connectionTimeoutMs);
      try {
        await this.handoff.run(owner.generation, async handoff => {
          await this.controlExtension!.resumeNative(owner, { checkOnly: handoff.checkOnly, signal: controller.signal });
          handoff.onRestoring();
        }, options);
        // The stream's Controller session is the one the terminal closed: a new stream opens the resumed session and acquires on its own.
        this.restartDisconnected(this.generation);
        await this.waitForNativeControl(controller.signal);
        return;
      } finally {
        clearTimeout(deadline);
        if (this.nativeTakeover === controller) this.nativeTakeover = undefined;
      }
    }
    await this.requestControl();
  }

  async takeControlAfterNativeResume(): Promise<void> {
    if (this.observeOnly) throw new RemoteOperationError('session_read_only', 'This client only observes the session.', false, undefined, 'client.error.observeOnly');
    if (this.nativeTakeover) throw new RemoteOperationError('native_control_in_progress', 'Native control is already being requested.', false, undefined, 'client.error.nativeControlInProgress');
    const controller = new AbortController();
    this.nativeTakeover = controller;
    const deadline = setTimeout(() => controller.abort(), this.connectionTimeoutMs);
    try { await this.waitForNativeControl(controller.signal); await this.takeControl(); }
    finally { clearTimeout(deadline); if (this.nativeTakeover === controller) this.nativeTakeover = undefined; }
  }

  private waitForNativeControl(signal: AbortSignal, ownerGeneration?: string): Promise<void> {
    return new Promise((resolve, reject) => {
      let done = false;
      let unwatch = () => {};
      const finish = (error?: Error) => {
        if (done) return;
        done = true; unwatch(); signal.removeEventListener('abort', aborted);
        error ? reject(error) : resolve();
      };
      const aborted = () => finish(new RemoteOperationError('native_handoff_unknown', 'Native resume has not synchronized. Check the session before retrying.', false, undefined, 'client.error.nativeHandoffUnknown'));
      const check = () => {
        if (signal.aborted) return aborted();
        const owner = this.control?.nativeOwner;
        if (owner && ownerGeneration !== undefined && owner.generation !== ownerGeneration) return finish(new RemoteOperationError('native_owner_changed', 'Native ownership changed before control was acquired.', false, undefined, 'client.error.nativeOwnerChanged'));
        if (this.currentStatus === 'ready' && this.control && !owner) finish();
      };
      signal.addEventListener('abort', aborted, { once: true });
      unwatch = this.subscribeSessionState(() => queueMicrotask(check));
      check();
    });
  }

  private requestControl(automatic = false): Promise<SessionControlMessage> {
    return this.sendOperation({ protocolVersion: PROTOCOL_VERSION, type: 'session_control_request', payload: {
      requestId: this.createRequestId(), agentId: this.agentId, action: 'acquire', revision: this.control!.revision,
    } }, 'session_control', (message): message is SessionControlMessage => message.type === 'session_control' && message.payload.agentId === this.agentId,
    // Automatic acquisition is part of synchronization and shares its foreground deadline.
    automatic ? null : this.operationTimeoutMs);
  }

  searchTimeline(query: string, options: TimelineSearchOptions = {}) {
    const timeline = this.replica.getState().timeline;
    const epoch = timeline.epoch;
    const generation = this.generation;
    if (!timeline.initialized || !epoch) return Promise.reject(withMessageKey(new Error('Wait for the conversation to synchronize before searching.'), 'client.error.searchNotReady'));
    return scanTimelineHistory({ ...options, epoch, entries: timeline.entries, hasOlder: timeline.hasOlder, query,
      assertCurrent: () => {
        if (generation !== this.generation || epoch !== this.replica.getState().timeline.epoch) throw withMessageKey(new Error('Conversation changed. Search again.'), 'client.error.conversationChanged');
      },
      fetchBefore: seq => this.readTimeline('before', { epoch, seq }, options.signal ?? new AbortController().signal),
    });
  }

  /** Load contiguous history only when a reader chooses a search result. */
  async loadSearchMatch(match: TimelineSearchMatch, options: { signal?: AbortSignal } = {}): Promise<void> {
    const generation = this.generation;
    while (true) {
      options.signal?.throwIfAborted();
      const timeline = this.replica.getState().timeline;
      if (generation !== this.generation || timeline.epoch !== match.epoch) throw withMessageKey(new Error('Conversation changed. Search again.'), 'client.error.conversationChanged');
      if (timeline.entries.some(entry => timelineEntryKey(entry) === match.key)) return;
      const before = timeline.entries[0]?.seqStart;
      if (!timeline.hasOlder || !before || before <= match.seq) throw withMessageKey(new Error('This search result is no longer available. Search again.'), 'client.error.searchResultGone');
      await this.loadOlder();
      if (this.replica.getState().timeline.entries[0]?.seqStart === before) throw withMessageKey(new Error('Earlier activity could not be loaded. Retry the jump.'), 'client.error.earlierRetryJump');
      await new Promise(resolve => setTimeout(resolve, 0));
    }
  }

  loadOlder(): Promise<void> {
    const state = this.replica.getState().timeline;
    // The rows above are those of the epoch being replaced: wait for the tail instead of asking for them.
    if (state.pendingEpoch !== undefined) {
      return new Promise<void>(resolve => {
        const stop = this.replica.subscribe(() => { if (this.replica.getState().timeline.pendingEpoch === undefined) { stop(); resolve(); } });
      }).then(() => this.loadOlder());
    }
    const first = state.entries[0];
    if (!state.initialized || !state.epoch || !state.hasOlder) return Promise.resolve();
    if (this.olderHistory) return this.olderHistory.promise;
    const generation = this.generation;
    const controller = new AbortController();
    const promise = this.readTimeline('before', { epoch: state.epoch, seq: first?.seqStart ?? 1 }, controller.signal).then((page) => {
      if (generation !== this.generation || controller.signal.aborted) return;
      if (page.payload.epoch !== this.replica.getState().timeline.epoch || page.payload.reset || page.payload.staleCursor || page.payload.gap) {
        throw withMessageKey(new Error('Earlier activity changed. Retry loading history.'), 'client.error.earlierChanged');
      }
      if (page.payload.error) throw new Error(page.payload.error);
      const result = this.replica.applyHistory(page);
      if (result.status !== 'applied' && result.status !== 'duplicate') throw withMessageKey(new Error('Earlier activity could not be loaded.'), 'client.error.earlierNotLoaded');
    }).finally(() => {
      if (this.olderHistory?.controller === controller) this.olderHistory = undefined;
    });
    this.olderHistory = { controller, promise };
    return promise;
  }

  sendMessage(text: string, options?: AgentMessageOptions & { operationId?: string }): Promise<CommandAcknowledgementMessage> {
    const operationId = options?.operationId ?? this.createOperationId();
    const outgoingId = this.replica.beginMessage(this.agentId, text, options?.delivery, operationId);
    return this.sendOutgoingMessage(outgoingId, operationId, text, options);
  }

  sendMessageContent(content: readonly MessagePart[], options?: AgentMessageOptions & { operationId?: string; imageDigests?: Readonly<Record<string, string>> }): Promise<CommandAcknowledgementMessage> {
    const parts = content.map(part => ({ ...part }));
    const operationId = options?.operationId ?? this.createOperationId();
    const text = parts.map(part => part.type === 'text' ? part.text : part.label).join('');
    const imageDigests: Record<string, string> = {};
    for (const part of parts) if (part.type === 'image') {
      const digest = options?.imageDigests?.[part.attachmentId] ?? this.imageDigests.get(part.attachmentId);
      if (digest) imageDigests[part.attachmentId] = digest;
    }
    const outgoingId = this.replica.beginMessage(this.agentId, text, options?.delivery, operationId, { content: parts, imageDigests });
    return this.sendOutgoingMessage(outgoingId, operationId, text, options, parts);
  }

  uploadImage(file: Blob, uploadId: string, options: ImageUploadOptions = {}) {
    const generation = this.generation;
    const assertActive = () => {
      checkUploadAborted(options.signal);
      if (generation !== this.generation || this.currentStatus !== 'ready') throw withMessageKey(new Error('Image upload paused. Wait for the session to reconnect, then retry.'), 'client.error.imageUploadPausedRetry');
    };
    const request = async (input: ImageUploadRequest) => {
      assertActive();
      const requestId = this.createRequestId();
      const { type, ...payload } = input;
      const operation = this.sendOperation<ImageUploadResult>({ protocolVersion: PROTOCOL_VERSION, type,
        payload: { ...payload, requestId, agentId: this.agentId, uploadId } } as Extract<ClientMessage, { type: ImageUploadRequest['type'] }>,
      'image_upload_result', (response): response is ImageUploadResult => response.type === 'image_upload_result' && response.payload.agentId === this.agentId && response.payload.uploadId === uploadId);
      const abort = () => this.rejectPendingOperation(requestId, 'image_upload_result', new RemoteOperationError('upload_paused', 'Image upload paused.', true, requestId, 'client.error.imageUploadPaused'));
      options.signal?.addEventListener('abort', abort, { once: true });
      if (options.signal?.aborted) abort();
      try {
        const result = await operation;
        assertActive();
        return result.payload;
      } finally { options.signal?.removeEventListener('abort', abort); }
    };
    const result = this.uploadQueue.catch(() => undefined).then(async () => {
      assertActive();
      const attachment = await uploadImage(file, uploadId, request, options);
      assertActive();
      this.imageDigests.set(attachment.attachmentId, attachment.sha256);
      return attachment;
    });
    this.uploadQueue = result;
    return result;
  }

  uploadResource(file: Blob, name: string, uploadId: string, options: ResourceTransferOptions = {}) {
    const generation = this.generation;
    const active = () => {
      checkResourceAborted(options.signal);
      if (generation !== this.generation || this.currentStatus !== 'ready') throw withMessageKey(new Error('Resource upload paused. Wait for the session to reconnect, then retry.'), 'client.error.resourceUploadPausedRetry');
    };
    const request = async (input: ResourceUploadRequest) => {
      active(); const requestId = this.createRequestId(); const { type, ...payload } = input;
      const operation = this.sendOperation<ResourceUploadResult>({ protocolVersion: PROTOCOL_VERSION, type,
        payload: { ...payload, requestId, agentId: this.agentId, uploadId } } as Extract<ClientMessage, { type: ResourceUploadRequest['type'] }>,
        'resource_upload_result', (response): response is ResourceUploadResult => response.type === 'resource_upload_result' && response.payload.agentId === this.agentId && response.payload.uploadId === uploadId);
      const abort = () => this.rejectPendingOperation(requestId, 'resource_upload_result', new RemoteOperationError('upload_paused', 'Resource upload paused.', true, requestId, 'client.error.resourceUploadPaused'));
      options.signal?.addEventListener('abort', abort, { once: true });
      if (options.signal?.aborted) abort();
      try { const result = await operation; active(); return result.payload; }
      finally { options.signal?.removeEventListener('abort', abort); }
    };
    const result = this.uploadQueue.catch(() => undefined).then(() => { active(); return uploadResource(file, name, uploadId, request, options); });
    this.uploadQueue = result; return result;
  }

  downloadResource(resourceId: string, options: ResourceTransferOptions = {}) {
    const generation = this.generation;
    return downloadResource(resourceId, async offset => {
      checkResourceAborted(options.signal);
      if (generation !== this.generation || this.currentStatus !== 'ready') throw withMessageKey(new Error('Wait for the session to reconnect, then retry the download.'), 'client.error.downloadPausedRetry');
      const requestId = this.createRequestId();
      const operation = this.sendOperation<ResourceDownloadResult>({ protocolVersion: PROTOCOL_VERSION, type: 'resource_download_request',
        payload: { requestId, agentId: this.agentId, resourceId, offset } }, 'resource_download_result',
        (response): response is ResourceDownloadResult => response.type === 'resource_download_result' && response.payload.agentId === this.agentId && response.payload.resourceId === resourceId);
      const abort = () => this.rejectPendingOperation(requestId, 'resource_download_result', new RemoteOperationError('download_paused', 'Resource download paused.', true, requestId, 'client.error.downloadPaused'));
      options.signal?.addEventListener('abort', abort, { once: true });
      if (options.signal?.aborted) abort();
      try { const result = await operation; return result.payload; }
      finally { options.signal?.removeEventListener('abort', abort); }
    }, options);
  }

  retryMessage(id: string): Promise<CommandAcknowledgementMessage> {
    const state = this.replica.getState();
    const message = state.outgoingMessages?.find(item => item.id === id && item.agentId === this.agentId);
    if (!message || !canSettle(message.status)) return Promise.reject(withMessageKey(new Error('This message is not available to retry.'), 'client.error.messageNotRetryable'));
    if (!this.connectionOpen) return Promise.reject(new RemoteOperationError('connection_not_ready', 'Wait for the session to reconnect, then retry.', true, undefined, 'client.error.reconnectRetry'));
    const operationId = message.operationId && retriesSameOperation({ state: message.status, ...(message.retryRequiresNewOperation === undefined ? {} : { retryRequiresNewOperation: message.retryRequiresNewOperation }),
      placeHeld: message.afterKey !== undefined && anchorPosition(state, message.afterKey) !== undefined, hasOperation: true })
      ? message.operationId : this.createOperationId();
    this.replica.retryMessage(id, operationId);
    return this.sendOutgoingMessage(id, operationId, message.text, { delivery: message.delivery }, message.content);
  }

  deleteMessage(id: string): void {
    const message = this.replica.getState().outgoingMessages?.find(item => item.id === id && item.agentId === this.agentId);
    if (message && canSettle(message.status)) this.replica.deleteMessage(id);
  }

  private sendOutgoingMessage(outgoingId: string, operationId: string, text: string, options?: AgentMessageOptions, content?: readonly MessagePart[]): Promise<CommandAcknowledgementMessage> {
    const message = {
      protocolVersion: PROTOCOL_VERSION,
      type: 'send_message',
      payload: { requestId: this.createRequestId(), operationId, agentId: this.agentId, ...(content ? { content: [...content] } : { text }),
        ...(options?.delivery === undefined ? {} : { delivery: options.delivery }) },
    } as const;
    // Native compaction can delay acceptance. Connection teardown and native errors
    // still settle the operation; elapsed processing time does not prove failure.
    const operation = this.sendOperation(message, 'command_acknowledged:send_message', (response): response is CommandAcknowledgementMessage => (
      response.type === 'command_acknowledged' && response.payload.command === 'send_message'
    ), null);
    const isCurrentAttempt = () => this.replica.getState().outgoingMessages?.some(item => item.id === outgoingId && item.operationId === operationId);
    // A failure names the operation, which the ledger's message carries, before the caller sees it.
    void operation.catch(error => { if (error instanceof RemoteOperationError) error.operationId ??= operationId; });
    void operation.then(acknowledgement => {
      if (!isCurrentAttempt()) return;
      this.replica.acknowledgeMessage(outgoingId, acknowledgement.payload.inputAcceptance, acknowledgement.payload.submittedTextSha256);
    }, error => {
      if (!isCurrentAttempt()) return;
      const step = transition('sending', { type: 'send_failed', uncertain: isUncertainSend(error), newAttempt: error instanceof RemoteOperationError && NEW_ATTEMPT_SEND_CODES.includes(error.code),
        reason: error instanceof Error ? error.message : 'The message could not be sent.' });
      this.replica.updateMessage(outgoingId, step.state as SendState, step.error ?? undefined, step.retryRequiresNewOperation);
    });
    return operation;
  }

  steer(text: string, operationId = this.createOperationId()): Promise<CommandAcknowledgementMessage> {
    const message = {
      protocolVersion: PROTOCOL_VERSION,
      type: 'steer',
      payload: { requestId: this.createRequestId(), operationId, agentId: this.agentId, text },
    } as const;
    return this.sendOperation(message, 'command_acknowledged:steer', (response): response is CommandAcknowledgementMessage => (
      response.type === 'command_acknowledged' && response.payload.command === 'steer'
    ));
  }

  cancel(operationId = this.createOperationId()): Promise<CommandAcknowledgementMessage> {
    const message = {
      protocolVersion: PROTOCOL_VERSION,
      type: 'cancel',
      payload: { requestId: this.createRequestId(), operationId, agentId: this.agentId },
    } as const;
    return this.sendOperation(message, 'command_acknowledged:cancel', (response): response is CommandAcknowledgementMessage => (
      response.type === 'command_acknowledged' && response.payload.command === 'cancel'
    ));
  }

  setSessionSetting(settingId: string, value: string, operationId = this.createOperationId()): Promise<CommandAcknowledgementMessage> {
    const message = {
      protocolVersion: PROTOCOL_VERSION,
      type: 'set_session_setting',
      payload: { requestId: this.createRequestId(), operationId, agentId: this.agentId, settingId, value },
    } as const;
    return this.sendOperation(message, 'command_acknowledged:set_session_setting', (response): response is CommandAcknowledgementMessage => (
      response.type === 'command_acknowledged' && response.payload.command === 'set_session_setting'
    ));
  }

  setPlanning(active: boolean, operationId = this.createOperationId()): Promise<CommandAcknowledgementMessage> {
    const message = {
      protocolVersion: PROTOCOL_VERSION,
      type: 'set_planning',
      payload: { requestId: this.createRequestId(), operationId, agentId: this.agentId, active },
    } as const;
    return this.sendOperation(message, 'command_acknowledged:set_planning', (response): response is CommandAcknowledgementMessage => (
      response.type === 'command_acknowledged' && response.payload.command === 'set_planning'
    ));
  }

  respondToInteraction(requestId: string, response: AgentInteractionResponse, operationId?: string): Promise<CommandAcknowledgementMessage> {
    const held = this.replica.getState().pendingInteractions.map((request) => request.requestId);
    if (!operationId && !held.includes(requestId)) {
      return this.observeRejection(Promise.reject(Object.assign(new RemoteOperationError(
        'stale_interaction', 'This interaction is no longer pending.', false, requestId, 'client.error.staleInteraction'), { held })));
    }
    const message = {
      protocolVersion: PROTOCOL_VERSION,
      type: 'interaction_response',
      payload: { agentId: this.agentId, requestId, submissionId: this.createRequestId(), operationId: operationId ?? this.createOperationId(), response },
    } as const;
    return this.sendOperation(message, 'command_acknowledged:interaction_response', (result): result is CommandAcknowledgementMessage => (
      result.type === 'command_acknowledged' && result.payload.command === 'interaction_response'
    ), this.operationTimeoutMs, message.payload.submissionId);
  }

  async requestResource(resourceId: string): Promise<ResourceResponse> {
    if (!this.connectionOpen) await this.whenOpen();
    const message = {
      protocolVersion: PROTOCOL_VERSION,
      type: 'resource_request',
      payload: { requestId: this.createRequestId(), agentId: this.agentId, resourceId },
    } as const;
    return this.sendOperation(message, 'resource_response', (result): result is ResourceResponse => result.type === 'resource_response');
  }

  /** Reads part of an audio or video file on the Host, for a player that streams it. The replica keeps nothing of it. */
  async readResourceRange(locator: string, sourceLocator: string | undefined, offset: number, length: number): Promise<ResourceRangeState> {
    if (!this.connectionOpen) await this.whenOpen();
    const response = await this.sendOperation({ protocolVersion: PROTOCOL_VERSION, type: 'resource_range_request', payload: {
      requestId: this.createRequestId(), agentId: this.agentId, locator, ...(sourceLocator === undefined ? {} : { sourceLocator }), offset, length,
    } }, 'resource_range_response', (result): result is ResourceRangeResponse => result.type === 'resource_range_response');
    return response.payload.state;
  }

  /** `allowFolder`: the Host owner allows the folder that holds the file on that Host, and the file is read again. */
  async resolveResource(locator: string, sourceLocator?: string, options: { readonly allowFolder?: true } = {}): Promise<ResourceBinding> {
    if (!this.connectionOpen) await this.whenOpen();
    const message = {
      protocolVersion: PROTOCOL_VERSION,
      type: 'resource_resolve_request',
      payload: {
        requestId: this.createRequestId(), agentId: this.agentId, locator,
        ...(sourceLocator === undefined ? {} : { sourceLocator }),
        ...(options.allowFolder ? { allowFolder: true as const } : {}),
      },
    } as const;
    const response = await this.sendOperation(
      message,
      'resource_resolve_response',
      (result): result is ResourceResolveResponse => result.type === 'resource_resolve_response',
    );
    return response.payload.binding;
  }

  /**
   * Reads the detail of entries whose detail stays on the computer. Entries read whole replace their rows in the replica; the
   * answer names the keys whose detail could not be reached (`onHost`). A Relay that did not echo `itemDetail` is never asked:
   * every key is reported as on the computer.
   */
  async readDetail(itemKeys: readonly string[]): Promise<{ readonly onHost: readonly string[] }> {
    if (!this.itemDetailSupported) return { onHost: [...itemKeys] };
    const onHost: string[] = [];
    for (let start = 0; start < itemKeys.length; start += TIMELINE_DETAIL_MAX_ITEMS) {
      const { payload } = await this.sendOperation({ protocolVersion: PROTOCOL_VERSION, type: 'timeline_detail_request', payload: {
        requestId: this.createRequestId(), agentId: this.agentId, itemKeys: itemKeys.slice(start, start + TIMELINE_DETAIL_MAX_ITEMS),
      } }, 'timeline_detail', (message): message is TimelineDetail => message.type === 'timeline_detail');
      onHost.push(...payload.onHost);
    }
    return { onHost };
  }

  async listCommands(): Promise<AgentCommand[]> {
    const response = await this.sendOperation({ protocolVersion: PROTOCOL_VERSION, type: 'list_commands', payload: { requestId: this.createRequestId(), agentId: this.agentId } }, 'command_list', (message): message is CommandListResponse => message.type === 'command_list' && message.payload.agentId === this.agentId);
    return response.payload.commands;
  }

  async executeCommand(commandId: string, args: string, operationId = this.createOperationId()): Promise<AgentCommandResult> {
    // Native commands may wait for user interactions; connection teardown still rejects pending work.
    const response = await this.sendOperation({ protocolVersion: PROTOCOL_VERSION, type: 'execute_command', payload: { requestId: this.createRequestId(), operationId, agentId: this.agentId, commandId, args } }, 'command_result', (message): message is CommandResultResponse => message.type === 'command_result' && message.payload.agentId === this.agentId, null);
    return response.payload.result;
  }

  private publishControl(): void {
    if (!this.control) return;
    const { access, available, revision, nativeOwner, nativeRefusal, preparing } = this.control;
    this.replica.setSessionControl({ access, available, revision, nativeOwner, ...(nativeRefusal ? { nativeRefusal } : {}), ...(preparing ? { preparing } : {}) });
  }

  private receive(generation: number, message: RemoteServerMessage): void {
    if (generation !== this.generation) return;
    switch (message.type) {
      case 'negotiated':
        this.controlSupported = message.sessionControl === true;
        this.itemDetailSupported = message.itemDetail === true;
        if (this.controlSupported) {
          this.controlReady = new Promise(resolve => { this.resolveControlReady = resolve; });
          this.replica.setSessionControl({ access: 'checking', available: false });
        }
        this.setStatus('catching_up');
        return;
      case 'session_control': {
        if (message.payload.agentId !== this.agentId || !this.controlSupported) return;
        const nativeReleased = !!this.control?.nativeOwner && !message.payload.nativeOwner;
        this.control = message.payload;
        if (!this.controlAcquiring && (this.controlRequested || this.observeOnly)) this.publishControl();
        if (message.payload.requestId) this.resolvePendingOperation(message.payload.requestId, message);
        // The Controller session of the stream is the one the terminal closed; a new stream opens it again.
        if (nativeReleased) { this.restartDisconnected(this.generation); return; }
        if (!this.controlRequested && !this.observeOnly) {
          this.controlRequested = true;
          this.controlAcquiring = true;
          const ready = this.resolveControlReady;
          // Initial read-only state precedes automatic acquisition, including shared sessions.
          // Publish ownership only after that handshake settles so drafts survive reconnects.
          void this.requestControl(true).catch(error => {
            if (generation !== this.generation) return;
            if (!this.control?.nativeOwner && !(error instanceof RemoteOperationError && error.code === 'session_control_changed')) {
              this.restartDisconnected(generation);
            }
          }).finally(() => {
            if (generation === this.generation) {
              this.controlAcquiring = false;
              this.publishControl();
            }
            ready?.();
          });
          this.beginSocketRecovery(generation);
        } else if (this.observeOnly) {
          this.resolveControlReady?.();
        }
        return;
      }
      case 'provider_list':
      case 'agent_session':
        return;
      case 'timeline_page':
        this.resolvePendingOperation(message.payload.requestId, message);
        return;
      case 'timeline_detail':
        if (message.payload.agentId === this.agentId) void this.replica.applyDetail(message.payload.entries).then(() => this.resolvePendingOperation(message.payload.requestId, message));
        return;
      case 'command_acknowledged':
      case 'command_list':
      case 'resource_upload_result':
      case 'resource_download_result':
      case 'image_upload_result':
      case 'command_result':
        this.resolvePendingOperation(message.payload.requestId, message);
        return;
      case 'agent_snapshot':
        this.replica.applySnapshot(message);
        this.subscriptionRequestId = this.createRequestId();
        this.subscriptionReady = new Promise(resolve => { this.resolveSubscriptionReady = resolve; });
        this.send({
          protocolVersion: PROTOCOL_VERSION,
          type: 'timeline_subscription',
          payload: { requestId: this.subscriptionRequestId, agentIds: [this.agentId] },
        });
        this.beginSocketRecovery(generation);
        return;
      case 'agent_update':
        this.replica.applySnapshot(message);
        return;
      case 'timeline_subscribed':
        if (message.payload.requestId !== this.subscriptionRequestId) return;
        if (!message.payload.agentIds.includes(this.agentId)) { this.restartDisconnected(generation); return; }
        this.resolveSubscriptionReady?.();
        if (this.timelineRecovery === 'http') this.catchUpAfterSubscription(generation);
        return;
      case 'timeline_replacement':
        this.replica.replaceTimeline(message.payload.epoch);
        this.retireRecovery();
        void this.fetchTimeline(generation, 'tail');
        return;
      case 'agent_stream':
        this.handleTimelineReduction(generation, this.replica.applyStream(message));
        return;
      case 'interaction_requested':
        this.replica.applyInteractionRequested(message);
        return;
      case 'interaction_resolved':
        this.replica.applyInteractionResolved(message);
        this.resolvePendingOperation(message.payload.requestId, message);
        return;
      case 'interaction_invalidated':
        this.replica.applyInteractionInvalidated(message);
        return;
      case 'resource_response':
        this.replica.applyResource(message);
        this.resolvePendingOperation(message.payload.requestId, message);
        return;
      case 'resource_resolve_response':
        if (message.payload.state) this.replica.applyResource({
          protocolVersion: PROTOCOL_VERSION, type: 'resource_update',
          payload: { agentId: message.payload.agentId, resourceId: message.payload.binding.resourceId, state: message.payload.state },
        });
        this.resolvePendingOperation(message.payload.requestId, message);
        return;
      case 'resource_range_response':
        this.resolvePendingOperation(message.payload.requestId, message);
        return;
      case 'resource_update':
        this.replica.applyResource(message);
        return;
      case 'timeline_resource_binding_replaced':
        this.replica.replaceTimelineResourceBinding(message);
        return;
      case 'protocol_error':
        this.replica.reportDiagnostic(message.payload.code, message.payload.message, message.payload.recoverable);
        if (message.payload.requestId) {
          this.rejectPendingOperationsForRequestId(message.payload.requestId, new RemoteOperationError(
            message.payload.code, message.payload.message, message.payload.recoverable, message.payload.requestId,
          ));
        }
        return;
    }
  }

  private beginSocketRecovery(generation: number): void {
    if (this.timelineRecovery !== 'websocket' || !this.subscriptionRequestId) return;
    // Queue control acquisition first: a slow history load must not delay that request.
    if (this.controlSupported && !this.observeOnly && !this.controlRequested) return;
    this.catchUpAfterSubscription(generation);
  }

  private catchUpAfterSubscription(generation: number): void {
    const timeline = this.replica.getState().timeline;
    if (timeline.initialized && timeline.epoch) {
      void this.fetchTimeline(generation, 'after', { epoch: timeline.epoch, seq: timeline.nextSeq - 1 });
    } else {
      void this.fetchTimeline(generation, 'tail');
    }
  }

  private handleTimelineReduction(generation: number, reduction: TimelineReduction): void {
    if (reduction.status === 'gap') {
      const timeline = reduction.state.timeline;
      if (timeline.epoch) {
        void this.fetchTimeline(generation, 'after', { epoch: timeline.epoch, seq: reduction.expectedSeq - 1 });
      }
    } else if (reduction.status === 'replaced') {
      this.retireRecovery();
      void this.fetchTimeline(generation, 'tail');
    }
  }

  private async fetchTimeline(
    generation: number,
    direction: TimelineDirection,
    cursor?: TimelineCursor,
  ): Promise<void> {
    if (generation !== this.generation || this.recovery) return;
    const controller = new AbortController();
    this.recovery = controller;
    this.setStatus('catching_up');
    this.armConnectionDeadline(generation);
    let nextCursor = cursor;
    try {
      while (true) {
        const page = await this.readTimeline(direction, nextCursor, controller.signal);
        if (generation !== this.generation || this.recovery !== controller) return;
        const continuation = direction === 'after' && page.payload.hasNewer && page.payload.epoch === nextCursor?.epoch
          ? this.afterContinuation(page, nextCursor)
          : undefined;
        const result = this.replica.applyHistory(page);
        if (generation !== this.generation || this.recovery !== controller) return;
        if (result.status !== 'applied' && result.status !== 'duplicate') {
          this.recovery = undefined;
          this.handleTimelineReduction(generation, result);
          return;
        }
        if (!continuation) {
          if (this.subscriptionReady) await this.subscriptionReady;
          if (this.controlReady) await this.controlReady;
          if (generation !== this.generation || this.recovery !== controller) return;
          this.recovery = undefined;
          this.reconnectAttempt = 0;
          clearTimeout(this.connectionDeadline);
          this.connectionDeadline = undefined;
          this.setStatus('ready');
          return;
        }
        nextCursor = continuation;
        this.armConnectionDeadline(generation);
      }
    } catch {
      if (generation !== this.generation || this.recovery !== controller) return;
      this.recovery = undefined;
      this.replica.reportDiagnostic('timeline_recovery_failed', 'Timeline recovery failed.', true);
      this.restartDisconnected(generation);
    }
  }

  /** A tail is as long as the rows held (at most 200), so held rows inside the window are not dropped for lack of room. */
  private pageLimit(direction: TimelineDirection): number {
    return direction === 'tail' ? Math.min(TAIL_LIMIT_MAX, Math.max(this.historyPageSize, this.replica.getState().timeline.entries.length)) : this.historyPageSize;
  }

  /** A page of the timeline: over the session wire for a transport that recovers over it, so a journal-served session reads without its Controller; HTTP otherwise. */
  private readTimeline(direction: TimelineDirection, cursor: TimelineCursor | undefined, signal: AbortSignal): Promise<HistoryPage> {
    return this.timelineRecovery === 'websocket'
      ? this.fetchSocketTimeline(direction, cursor, signal)
      : this.transport.fetchTimeline(this.agentId, direction, cursor, this.pageLimit(direction), { signal });
  }

  private async fetchSocketTimeline(direction: TimelineDirection, cursor: TimelineCursor | undefined, signal: AbortSignal): Promise<HistoryPage> {
    const requestId = this.createRequestId();
    const pending = this.sendOperation({ protocolVersion: PROTOCOL_VERSION, type: 'timeline_request', payload: {
      requestId, agentId: this.agentId, direction, limit: this.pageLimit(direction), ...(cursor ? {cursor} : {}),
    } }, 'timeline_page', (message): message is HistoryPage => message.type === 'timeline_page'
      && message.payload.agentId === this.agentId && message.payload.direction === direction, null);
    const abort = () => this.rejectPendingOperation(requestId, 'timeline_page', new RemoteOperationError(
      'recovery_retired', 'This timeline recovery has been superseded.', true, requestId, 'client.error.recoverySuperseded'));
    signal.addEventListener('abort', abort, {once: true});
    if (signal.aborted) abort();
    try { return await pending; }
    finally { signal.removeEventListener('abort', abort); }
  }

  private afterContinuation(page: HistoryPage, cursor: TimelineCursor): TimelineCursor {
    const continuation = page.payload.endCursor;
    if (
      !continuation
      || continuation.epoch !== page.payload.epoch
      || continuation.seq <= cursor.seq
    ) throw withMessageKey(new Error('Timeline recovery did not advance.'), 'client.error.recoveryStalled');
    return continuation;
  }

  private armConnectionDeadline(generation: number): void {
    clearTimeout(this.connectionDeadline);
    this.connectionDeadline = undefined;
    if (this.pageHidden) return;
    this.connectionDeadline = setTimeout(() => {
      if (generation !== this.generation) return;
      this.replica.reportDiagnostic('connection_timeout', 'Session synchronization timed out. Reconnecting.', true);
      this.restartDisconnected(generation);
    }, this.connectionTimeoutMs);
    if (typeof this.connectionDeadline === 'object') this.connectionDeadline.unref?.();
  }

  private restartDisconnected(generation: number): void {
    if (generation !== this.generation) return;
    this.generation += 1;
    this.rejectPendingOperations('connection_disconnected', 'Remote session connection disconnected.', true, 'client.error.sessionDisconnected');
    this.stopConnection();
    const nextGeneration = this.generation;
    this.setStatus('disconnected');
    this.scheduleRestart(nextGeneration);
  }

  private pauseDisconnected(generation: number, reason: string): void {
    if (generation !== this.generation) return;
    this.generation += 1;
    this.rejectPendingOperations('connection_disconnected', 'Remote session connection disconnected.', true, 'client.error.sessionDisconnected');
    this.stopConnection();
    this.paused = true;
    this.replica.reportDiagnostic('session_paused', reason, true);
    this.setStatus('disconnected');
    // The session came into use while the Relay was closing its subscription.
    if (this.active && !this.pageHidden) queueMicrotask(() => { if (this.active && !this.pageHidden) this.resume(); });
  }

  private refuseDisconnected(generation: number, reason: string, owned = false): void {
    if (generation !== this.generation) return;
    // A check that finds the native client still there says nothing new.
    const again = owned && this.ownedRefusal && this.currentStatus === 'unavailable';
    this.generation += 1;
    this.rejectPendingOperations('session_unavailable', reason || 'The session is unavailable.', false, reason ? undefined : 'client.error.sessionUnavailable');
    this.stopConnection();
    if (!again) this.replica.reportDiagnostic('session_unavailable', reason || 'The session is unavailable.', false);
    this.ownedRefusal = owned;
    this.setStatus('unavailable');
    if (owned) this.recheckOwned(this.generation);
  }

  /** Checks again, while the session is shown, whether the native client that held it is gone. */
  private recheckOwned(generation: number): void {
    this.cancelReconnect = this.scheduleReconnectTask(OWNED_RECHECK_MS, () => {
      this.cancelReconnect = undefined;
      if (generation !== this.generation) return;
      if (this.active && !this.pageHidden) this.connect(true); else this.recheckOwned(generation);
    });
  }

  private scheduleRestart(generation: number): void {
    if (generation !== this.generation || this.cancelReconnect) return;
    const exponent = Math.min(this.reconnectAttempt, 30);
    const delayMs = equalJitter(Math.min(this.reconnectMaxDelayMs, this.reconnectInitialDelayMs * (2 ** exponent)), this.reconnectJitter);
    this.reconnectAttempt += 1;
    this.cancelReconnect = this.scheduleReconnectTask(delayMs, () => {
      this.cancelReconnect = undefined;
      if (generation === this.generation) this.connect();
    });
  }

  private send(message: ClientMessage): void {
    if (!this.connection) throw withMessageKey(new Error('Remote session is not connected.'), 'client.error.notConnected');
    this.connection.send(message);
  }

  /**
   * Resolves once the connection is open, or after the operation deadline: a read made while the session connects then goes as
   * soon as it can, and one made while it stays closed fails as any operation on a closed connection does.
   */
  private whenOpen(): Promise<void> {
    if (this.connectionOpen) return Promise.resolve();
    return new Promise(resolve => {
      const opened = () => { clearTimeout(deadline); this.openWaiters.delete(opened); resolve(); };
      const deadline = setTimeout(opened, this.operationTimeoutMs);
      this.openWaiters.add(opened);
    });
  }

  private sendOperation<T extends RemoteOperationResult>(
    message: Extract<ClientMessage, { payload: { requestId: string } }>,
    operationType: string,
    matches: (response: RemoteServerMessage) => response is T,
    timeoutMs: number | null = this.operationTimeoutMs,
    correlationId = message.payload.requestId,
  ): Promise<T> {
    const requestId = correlationId;
    if (isSessionMutation(message) && (this.controlSupported || this.requireSessionControl)) {
      if (this.control?.access !== 'control' || !this.control.token) return this.observeRejection(Promise.reject(new RemoteOperationError(
        'session_read_only', 'This page is read-only. Take control before operating this session.', true, requestId, 'client.error.readOnlyPage')));
      message = { ...message, controlToken: this.control.token };
    }
    if (!this.connectionOpen) return this.observeRejection(Promise.reject(new RemoteOperationError(
      'connection_not_ready', 'Not sent. Wait for the session to reconnect, then retry.', true, requestId, 'client.error.notSentReconnect')));
    const operations = this.pendingOperations.get(requestId) ?? new Map<string, PendingOperation>();
    if (operations.has(operationType)) {
      return this.observeRejection(Promise.reject(new RemoteOperationError(
        'duplicate_request_id',
        'A matching remote operation is already pending.',
        true,
        requestId, 'client.error.duplicateOperation')));
    }
    this.pendingOperations.set(requestId, operations);
    const operation = new Promise<T>((resolve, reject) => {
      const generation = this.generation;
      const timeout = timeoutMs === null ? undefined : setTimeout(() => {
        this.rejectPendingOperation(requestId, operationType, new RemoteOperationError(
          'operation_timeout',
          'Remote operation timed out waiting for a relay response.',
          true,
          requestId, 'client.error.operationTimedOut'));
        this.restartDisconnected(generation);
      }, timeoutMs);
      operations.set(operationType, {
        matches: matches as PendingOperation['matches'],
        resolve: resolve as PendingOperation['resolve'],
        reject,
        timeout,
      });
      try {
        this.send(message);
      } catch {
        this.rejectPendingOperation(requestId, operationType, new RemoteOperationError(
          'operation_send_failed',
          'Remote operation could not be sent.',
          true,
          requestId, 'client.error.operationNotSent'));
        this.restartDisconnected(generation);
      }
    });
    return this.observeRejection(operation);
  }

  private resolvePendingOperation(requestId: string, message: RemoteServerMessage): void {
    const operations = this.pendingOperations.get(requestId);
    if (!operations) return;
    for (const [operationType, pending] of operations) {
      if (!pending.matches(message)) continue;
      this.removePendingOperation(requestId, operationType);
      clearTimeout(pending.timeout);
      pending.resolve(message);
    }
  }

  private rejectPendingOperation(requestId: string, operationType: string, error: RemoteOperationError): void {
    const pending = this.pendingOperations.get(requestId)?.get(operationType);
    if (!pending) return;
    this.removePendingOperation(requestId, operationType);
    clearTimeout(pending.timeout);
    pending.reject(error);
  }

  private rejectPendingOperationsForRequestId(requestId: string, error: RemoteOperationError): void {
    for (const operationType of [...(this.pendingOperations.get(requestId)?.keys() ?? [])]) {
      this.rejectPendingOperation(requestId, operationType, error);
    }
  }

  private rejectPendingOperations(code: string, message: string, recoverable: boolean, messageKey?: MessageKey): void {
    for (const requestId of [...this.pendingOperations.keys()]) {
      this.rejectPendingOperationsForRequestId(
        requestId,
        new RemoteOperationError(code, message, recoverable, requestId, messageKey),
      );
    }
  }

  private removePendingOperation(requestId: string, operationType: string): void {
    const operations = this.pendingOperations.get(requestId);
    if (!operations) return;
    operations.delete(operationType);
    if (operations.size === 0) this.pendingOperations.delete(requestId);
  }

  private observeRejection<T>(operation: Promise<T>): Promise<T> {
    void operation.catch(() => undefined);
    return operation;
  }

  private stopConnection(): void {
    this.resolveSubscriptionReady?.();
    this.resolveSubscriptionReady = undefined; this.subscriptionReady = undefined;
    this.stopMessageEchoSync?.();
    this.stopMessageEchoSync = undefined;
    this.resolveControlReady?.();
    this.resolveControlReady = undefined;
    this.controlReady = undefined;
    this.connectionOpen = false;
    clearTimeout(this.connectionDeadline);
    this.connectionDeadline = undefined;
    this.olderHistory?.controller.abort();
    this.olderHistory = undefined;
    this.cancelReconnect?.();
    this.cancelReconnect = undefined;
    this.retireRecovery();
    this.connection?.close();
    this.connection = undefined;
    this.unsubscribeDiagnostic?.();
    this.unsubscribeDiagnostic = undefined;
    this.subscriptionRequestId = undefined;
  }

  private retireRecovery(): void {
    this.recovery?.abort();
    this.recovery = undefined;
  }

  private setStatus(status: RemoteSessionStatus): void {
    if (status === this.currentStatus) return;
    this.currentStatus = status;
    // A capacity refusal explains only the wait it caused; later interruptions get the ordinary notice.
    if ((status === 'catching_up' || status === 'ready') && ['session_capacity', 'session_paused'].includes(this.replica.getState().diagnostics.at(-1)?.code ?? '')) {
      this.replica.reportDiagnostic('session_capacity_released', 'The Relay admitted this session again.', true);
    }
    this.stopMessageEchoSync?.();
    this.stopMessageEchoSync = status === 'ready'
      ? watchMessageEchoes(this.agentId, this.transport, this.replica, this.historyPageSize) : undefined;
    if (status === 'ready') this.settleUnconfirmed();
    for (const listener of this.statusListeners) listener(status);
  }

  /**
   * Settles the messages whose delivery is unknown once the session is ready again (gap 5): for each, it asks the Host whether the
   * message's operation reached the native CLI, which the Host answers from native history and sends nothing. One that arrived waits for
   * its echo; one that never did is Not sent, for the reader to retry as a new message; any other answer leaves it unknown until the next
   * connection, at most `SETTLEMENT_ASKS` times. A message is never sent again to settle it.
   */
  private settleUnconfirmed(): void {
    for (const message of this.replica.getState().outgoingMessages ?? []) {
      if (message.agentId !== this.agentId || message.status !== 'unconfirmed' || !message.operationId || this.settling.has(message.id)) continue;
      const { id, operationId } = message;
      const asks = this.settlementAsks.get(id) ?? 0;
      if (asks >= SETTLEMENT_ASKS) continue;
      this.settlementAsks.set(id, asks + 1);
      this.settling.add(id);
      const unsettled = () => this.replica.getState().outgoingMessages?.some(item => item.id === id && item.operationId === operationId && item.status === 'unconfirmed');
      void this.sendOperation({ protocolVersion: PROTOCOL_VERSION, type: 'send_message', payload: { requestId: this.createRequestId(), operationId, agentId: this.agentId,
        ...(message.content ? { content: [...message.content] } : { text: message.text }), ...(message.delivery === undefined ? {} : { delivery: message.delivery }), settle: true } },
      'command_acknowledged:send_message', (response): response is CommandAcknowledgementMessage => response.type === 'command_acknowledged' && response.payload.command === 'send_message')
        .then(() => { if (unsettled()) this.replica.settleMessage(id, true); },
          error => { if (unsettled() && error instanceof RemoteOperationError && error.code === 'input_not_delivered') this.replica.settleMessage(id, false); })
        .finally(() => { this.settling.delete(id); });
    }
  }
}

function scheduleReconnect(delayMs: number, reconnect: () => void): () => void {
  const timeout = setTimeout(reconnect, delayMs);
  return () => clearTimeout(timeout);
}
