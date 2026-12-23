import { InputResourceError, type ResourceUploadDeclaration, type ResourceUploadChunk } from './resources/input-resource-store.js';
import type { ResourceUploadReceipt, ResourceMetadata } from '@orchardworks/agent-remote-protocol';
import { AgentOperationRejectedError } from '@orchardworks/agent-provider-sdk';
import { OperationCacheError } from './operation-cache.js';
import { isSessionMutation, runningBackgroundTasks, UNSUPPORTED, UNSUPPORTED_CONTROL_ACTION } from '@orchardworks/agent-remote-protocol';
import { SessionControlError, type SessionControlRegistry, type SessionControlLease } from './session-control.js';
import type { MessagePart, ImageUploadReceipt } from '@orchardworks/agent-remote-protocol';
import { InputImageError, type ImageUploadDeclaration, type ImageUploadChunk } from './resources/input-image-store.js';
import type { AgentGoalRequest, AgentSessionGoal, AgentCommandResult, AgentInteractionResponse, AgentMessageOptions, AgentInputAcceptance, AgentStreamEvent } from '@orchardworks/agent-provider-sdk';
import {
  PROTOCOL_VERSION,
  type AgentCommand,
  type SessionOperationKind,
  decodeClientMessage,
  encodeServerMessage,
  type AgentSnapshot,
  type AgentStatus,
  type TimelineCursor,
  type ClientMessage,
  type HistoryPage,
  type NativeSessionOwner,
  type ResourceResponse,
  type ResourceRangeResponse,
  type ResourceResolveResponse,
  type ServerMessage,
} from '@orchardworks/agent-remote-protocol';

import type { AgentManagerEvent } from './agent-manager-events.js';
import { AgentBusyError, UnsupportedAgentCapabilityError, type AgentManagerListener } from './agent-manager.js';
import type { TimelinePageRequest } from '@orchardworks/agent-timeline';

export interface HandoffAdmissionState {
  connected: boolean;
  synchronized: boolean;
  closed: boolean;
  status: AgentStatus;
  activeTurn: boolean;
  pendingInteractions: number;
  commandWork: number;
  settingWork: boolean;
}
/** Whether an input reached the CLI: its user row is in native history, it is not and cannot be any more, or that is not known. */
export type InputSettlement = 'delivered' | 'not_delivered' | 'unknown';

export interface SessionWireAgent {
  /** The active turn has begun answering and has not moved on to a tool. */
  isAnswering?(): boolean;
  handoffAdmissionState?(): HandoffAdmissionState;
  readonly agentId: string;
  runOperation?<T>(work: () => Promise<T>, beforeDispatch?: () => void, settingBeforeDispatch?: () => void): Promise<T>;
  validateOperation?(kind: SessionOperationKind): void;
  snapshot(): AgentSnapshot;
  timelineCursor?(): TimelineCursor;
  fetchTimeline(request: TimelinePageRequest): HistoryPage;
  loadTimeline?(request: TimelinePageRequest): Promise<HistoryPage>;
  subscribe(listener: AgentManagerListener): () => void;
  sendMessage(text: string, options?: AgentMessageOptions): Promise<AgentInputAcceptance | void>;
  /** Whether the input sent with this id reached the CLI, as native history read since shows; never sends anything (gap 5). */
  settleInput?(inputId: string): Promise<InputSettlement>;
  sendMessageContent?(parts: readonly MessagePart[], options?: AgentMessageOptions, scope?: string): Promise<AgentInputAcceptance | void>;
  validateMessageContent?(parts: readonly MessagePart[], options?: AgentMessageOptions, scope?: string): Promise<void>;
  beginResourceUpload?(input: ResourceUploadDeclaration, scope?: string): Promise<ResourceUploadReceipt>;
  chunkResourceUpload?(input: ResourceUploadChunk, scope?: string): Promise<ResourceUploadReceipt>;
  finishResourceUpload?(uploadId: string, scope?: string): Promise<ResourceUploadReceipt>;
  downloadResource?(resourceId: string, offset: number, scope?: string): Promise<ResourceMetadata & {offset:number;contentBase64:string}>;
  beginImageUpload?(input: ImageUploadDeclaration, scope?: string): Promise<ImageUploadReceipt>;
  chunkImageUpload?(input: ImageUploadChunk, scope?: string): Promise<ImageUploadReceipt>;
  finishImageUpload?(uploadId: string, scope?: string): Promise<ImageUploadReceipt>;
  validateInteractionResponse?(requestId: string, response: AgentInteractionResponse): Promise<void> | void;
  respondToInteraction(requestId: string, response: AgentInteractionResponse): Promise<void>;
  steer?(text: string): Promise<AgentInputAcceptance | void>;
  cancel?(): Promise<void>;
  /** Stops the session's background work (`AgentSession.stopBackground`); 0 where the adapter has none. */
  stopBackground?(): Promise<{ tasks: number }>;
  setPlanning?(active: boolean): Promise<void>;
  setSessionSetting?(id: string, value: string): Promise<void>;
  listCommands?(): Promise<AgentCommand[]>;
  executeCommand?(id: string, args: string): Promise<AgentCommandResult>;
  /** A bot's goal asked of the CLI's own goal (Codex), and the goal the Relay keeps for a CLI that has none, shown as the session's. */
  setGoal?(request: AgentGoalRequest): Promise<void>;
  setGoalOverlay?(goal: AgentSessionGoal | undefined): void;
  readResource?(requestId: string, resourceId: string, scope?: string): Promise<ResourceResponse>;
  resolveResource?(requestId: string, locator: string, sourceLocator?: string, scope?: string, allowFolder?: boolean): Promise<ResourceResolveResponse>;
  readResourceRange?(requestId: string, locator: string, sourceLocator: string | undefined, offset: number, length: number): Promise<ResourceRangeResponse>;
}

export interface SessionWire {
  receive(json: string): Promise<void>;
  close(): void;
}

export type SessionWireFailure =
  | { kind: 'manager_event_buffer_overflow'; error: Error }
  | { kind: 'manager_event_delivery'; error: Error };

export interface SessionWireOptions {
  /** A transport that is its own Relay leases control here. A Host behind a Relay passes none: the Relay owns the lease. */
  sessionControls?: SessionControlRegistry;
  /** Who holds the session natively; a mutation is refused while a terminal does, whatever lease the Relay granted. */
  nativeOwner?: (agentId: string) => NativeSessionOwner | undefined;
  imageScope?: () => string;
  authorize?: (action: 'read_resource' | 'resolve_resource' | 'image_upload' | 'resource_upload' | 'send_message') => boolean | Promise<boolean>;
  executeOperation?: SessionWireOperationExecutor;
  maxBufferedManagerEvents?: number;
  /** How long content bursts share one activity update; status changes are immediate. Defaults to 500 ms. */
  activityCoalesceMs?: number;
  onFailure?: (failure: SessionWireFailure) => void;
}

export interface SessionWireOperation {
  readonly operationId: string;
  readonly kind: 'send_message' | 'steer' | 'cancel' | 'set_planning' | 'set_session_setting' | 'interaction_response' | 'execute_command';
  readonly parameters: unknown;
  readonly maximumResultBytes: number;
}

export interface SessionWireOperationWork<T> {
  readonly validate?: () => Promise<void> | void;
  /** Synchronous, side-effect-free admission; may run again after queued preparation. */
  readonly beforeDispatch?: () => void;
  readonly dispatch: () => Promise<T>;
}

export interface SessionWireOperationExecutor {
  <T>(agent: SessionWireAgent, operation: SessionWireOperation, work: SessionWireOperationWork<T>): Promise<T>;
}

export function createSessionWire(
  agentOrResolver: SessionWireAgent | (() => SessionWireAgent),
  send: (json: string) => void,
  options: SessionWireOptions = {},
): SessionWire {
  const maxBufferedManagerEvents = options.maxBufferedManagerEvents ?? 1_024;
  const runOperation: SessionWireOperationExecutor = options.executeOperation
    ?? (async () => { throw new OperationCacheError('operation_settlement_unavailable', 'This session requires a runtime-owned operation settlement service.'); });
  if (!Number.isSafeInteger(maxBufferedManagerEvents) || maxBufferedManagerEvents < 1) {
    throw new RangeError('maxBufferedManagerEvents must be a positive safe integer.');
  }
  let control: SessionControlLease | undefined;
  let activityOnly = false;
  let lastActivity: AgentStatus | undefined;
  let lastActivityCursor: TimelineCursor | undefined;
  let activityStatus: AgentStatus | undefined;
  let activityCursor: TimelineCursor | undefined;
  let activityBackground: import('@orchardworks/agent-remote-protocol').BackgroundActivity | undefined;
  /**
   * How many of its CLI's background tasks run now; part of the status a change of which goes out at once (conversation-column V28). Sent only
   * to an observer that asked for it in `negotiate` (`backgroundTasks`): a reader built before it decodes the frame closed.
   */
  let activityTasks = 0, lastTasks = 0, tellsTasks = false;
  let lastBackground: string | undefined;
  let activityTimer: ReturnType<typeof setTimeout> | undefined;
  let rebuildingTimeline = false;
  let negotiated = false;
  let closed = false;
  let agent: SessionWireAgent | undefined;
  let unsubscribe: (() => void) | undefined;
  let bufferingSnapshotHandoff = false;
  let timelineSubscribed = false;
  let acknowledgingTimelineSubscription = false;
  const queuedDuringSnapshotHandoff: AgentManagerEvent[] = [];
  const queuedDuringSubscriptionAck: AgentManagerEvent[] = [];

  const receiveManagerEvent = (event: AgentManagerEvent): void => {
    if (closed || (activityOnly && !isActivityDelivery(event))) return;
    if (bufferingSnapshotHandoff) {
      enqueueManagerEvent(queuedDuringSnapshotHandoff, event);
      return;
    }
    if (acknowledgingTimelineSubscription && isTimelineDelivery(event)) {
      enqueueManagerEvent(queuedDuringSubscriptionAck, event);
      return;
    }
    sendManagerEvent(event);
  };

  function sendMessage(message: ServerMessage): void {
    const encoded = encodeServerMessage(message);
    if (encoded.status === 'rejected') {
      throw new Error(`Relay produced an invalid server message: ${encoded.issues.map(({ message: issue }) => issue).join(' ')}`);
    }
    send(encoded.json);
  }

  function sendManagerEvent(event: AgentManagerEvent): void {
    try {
      if (activityOnly) {
        if (event.type === 'agent_state') sendActivity(event.snapshot, event.cursor);
        else if (event.type === 'timeline_replacement') {
          rebuildingTimeline = true;
          clearTimeout(activityTimer); activityTimer = undefined;
        } else if (event.type === 'timeline_rebuilt') {
          rebuildingTimeline = false;
          activityCursor = requireBoundAgent().snapshot().payload.attention?.cursor ?? event.cursor;
          // Establish the replacement baseline before subsequent live content can advance it.
          const background = requireBoundAgent().snapshot().payload.attention?.background;
          activityBackground = background ? { id: background.id, kind: background.kind, status: background.status } : undefined;
          publishActivity();
        } else if (event.type === 'agent_stream' && event.row && !rebuildingTimeline) {
          const attention = requireBoundAgent().snapshot().payload.attention;
          advanceActivityCursor(attention?.cursor ?? { epoch: event.row.epoch, seq: event.row.seq });
          scheduleActivity();
        }
        return;
      }
      const message = managerEventToServerMessage(event, timelineSubscribed);
      if (message) sendMessage(message);
    } catch (error) {
      failSession({
        kind: 'manager_event_delivery',
        error: error instanceof Error ? error : new Error('Agent manager event delivery failed.'),
      });
    }
  }

  return {
    async receive(json: string): Promise<void> {
      if (closed) return;
      const decoded = decodeClientMessage(json);
      if (decoded.status === 'rejected') {
        const issue = decoded.issues[0];
        sendMessage(protocolError(
          issue?.code ?? 'invalid_shape',
          issue?.message ?? 'Client message was rejected.',
          negotiated,
        ));
        return;
      }
      const message = decoded.value;
      if (!negotiated) {
        if (message.type !== 'negotiate') {
          sendMessage(protocolError('negotiation_required', 'Protocol negotiation must be the first message.', false));
          return;
        }
        activityOnly = message.observation === 'activity';
        tellsTasks = activityOnly && message.backgroundTasks === true;
        bindAgent();
        if (closed) return;
        const boundAgent = requireBoundAgent();
        const snapshot = boundAgent.snapshot();
        const cursor = activityOnly ? boundAgent.timelineCursor?.() : undefined;
        sendMessage({ protocolVersion: PROTOCOL_VERSION, type: 'negotiated', ...(options.sessionControls || options.nativeOwner ? { sessionControl: true as const } : {}) });
        if (!activityOnly && options.sessionControls) {
          control = options.sessionControls.attach(boundAgent.agentId, state => {
              if (!closed) {
                try { sendMessage({ protocolVersion: PROTOCOL_VERSION, type: 'session_control', payload: state }); }
                catch (error) { failSession({ kind: 'manager_event_delivery', error: error instanceof Error ? error : new Error('Control state delivery failed.') }); }
              }
            });
        }
        if (closed) return;
        if (activityOnly) sendActivity(snapshot, cursor);
        else sendMessage(snapshot);
        if (closed) return;
        negotiated = true;
        if (control) sendMessage({ protocolVersion: PROTOCOL_VERSION, type: 'session_control', payload: control.state() });
        drainManagerEvents(queuedDuringSnapshotHandoff);
        bufferingSnapshotHandoff = false;
        return;
      }
      if (message.type === 'negotiate') {
        sendMessage(protocolError('already_negotiated', 'Protocol version has already been negotiated.', true));
        return;
      }
      if (activityOnly) {
        sendMessage(protocolError('activity_only', 'This connection observes activity only. Open the session to use content and controls.', false));
        return;
      }
      await handleClientMessage(message);
    },
    close(): void {
      closeSession();
    },
  };

  async function handleClientMessage(message: Exclude<ClientMessage, { type: 'negotiate' }>): Promise<void> {
    const boundAgent = requireBoundAgent();
    const requestId = message.type === 'interaction_response' ? message.payload.submissionId
      : 'payload' in message && 'requestId' in message.payload ? message.payload.requestId : undefined;
    if ('payload' in message && 'agentId' in message.payload && message.payload.agentId !== boundAgent.agentId) {
      sendMessage(protocolError('agent_identity_mismatch', 'Client message identifies a different Agent.', true, requestId));
      return;
    }
    const assertControl = () => {
      if (!isSessionMutation(message)) return;
      if (closed) throw new SessionControlError('session_read_only', 'This connection is closed. Reconnect before operating this session.');
      if (options.nativeOwner?.(boundAgent.agentId)) throw new SessionControlError('native_session_owned', 'The native client owns this session. Explicitly interrupt it before taking control.');
      control?.assert(message.controlToken);
    };
    const executeOperation: SessionWireOperationExecutor = async (agent, operation, work) => {
      assertControl();
      if (options.authorize && !await options.authorize('send_message')) {
        throw new OperationCacheError('forbidden', 'This connection cannot mutate the session.');
      }
      assertControl();
      return runOperation(agent, operation, {
      ...work,
      beforeDispatch: () => { assertControl(); agent.validateOperation?.(message.type === 'send_message' && message.payload.delivery === 'next_turn' ? 'queue_message' : operation.kind); work.beforeDispatch?.(); },
      dispatch: () => { assertControl(); return work.dispatch(); },
      });
    };
    try {
      assertControl();
      switch (message.type) {
        case 'session_control_request': {
          if (options.authorize && !await options.authorize('send_message')) {
            sendMessage(protocolError('forbidden', 'This connection may observe but cannot control the session.', true, requestId));
            return;
          }
          if (message.payload.action === UNSUPPORTED) {
            sendMessage(protocolError('unsupported_action', UNSUPPORTED_CONTROL_ACTION, true, requestId));
            return;
          }
          // Behind a Relay the Relay answers control requests and none arrives here.
          const state = control?.request(message.payload.revision);
          if (state) sendMessage({ protocolVersion: PROTOCOL_VERSION, type: 'session_control', payload: { ...state, requestId: message.payload.requestId } });
          return;
        }
        case 'list_commands': {
          if (!boundAgent.listCommands) throw new UnsupportedSessionCommandError('list_commands');
          const commands = await boundAgent.listCommands();
          sendMessage({ protocolVersion: PROTOCOL_VERSION, type: 'command_list', payload: { requestId: message.payload.requestId, agentId: boundAgent.agentId, commands } });
          return;
        }
        case 'execute_command': {
          if (!boundAgent.executeCommand) throw new UnsupportedSessionCommandError('execute_command');
          const result = await executeOperation(boundAgent, {
            operationId: message.payload.operationId, kind: 'execute_command',
            parameters: { commandId: message.payload.commandId, args: message.payload.args }, maximumResultBytes: 256 * 1024,
          }, { dispatch: () => boundAgent.executeCommand!(message.payload.commandId, message.payload.args) });
          sendMessage({ protocolVersion: PROTOCOL_VERSION, type: 'command_result', payload: { requestId: message.payload.requestId, agentId: boundAgent.agentId, result } });
          return;
        }
        case 'create_agent':
        case 'resume_agent':
          sendMessage(protocolError(
            'invalid_session_command',
            'Agent creation and resume are not valid on an attached Agent session.',
            true,
            message.payload.requestId,
          ));
          return;
        case 'resource_upload_begin':
        case 'resource_upload_chunk':
        case 'resource_upload_finish': {
          if (options.authorize && !await options.authorize('resource_upload')) {
            sendMessage(protocolError('forbidden', 'Resource uploads are not permitted for this session.', true, requestId));
            return;
          }
          const snapshot = boundAgent.snapshot();
          if (!snapshot.payload.capabilities.sendMessage || !snapshot.payload.capabilities.resourceInput) throw new UnsupportedSessionCommandError('resource_upload');
          const scope = options.imageScope?.();
          assertControl();
          let receipt: ResourceUploadReceipt;
          if (message.type === 'resource_upload_begin' && boundAgent.beginResourceUpload) receipt = await boundAgent.beginResourceUpload(message.payload, scope);
          else if (message.type === 'resource_upload_chunk' && boundAgent.chunkResourceUpload) receipt = await boundAgent.chunkResourceUpload(message.payload, scope);
          else if (message.type === 'resource_upload_finish' && boundAgent.finishResourceUpload) receipt = await boundAgent.finishResourceUpload(message.payload.uploadId, scope);
          else throw new UnsupportedSessionCommandError('resource_upload');
          sendMessage({ protocolVersion: PROTOCOL_VERSION, type: 'resource_upload_result', payload: { requestId: message.payload.requestId, agentId: boundAgent.agentId, ...receipt } });
          return;
        }
        case 'resource_download_request': {
          if (options.authorize && !await options.authorize('read_resource')) { sendMessage(protocolError('forbidden', 'Resource download is not permitted.', true, requestId)); return; }
          if (!boundAgent.downloadResource) throw new UnsupportedSessionCommandError('resource_download');
          const chunk = await boundAgent.downloadResource(message.payload.resourceId, message.payload.offset, options.imageScope?.());
          sendMessage({protocolVersion:PROTOCOL_VERSION,type:'resource_download_result',payload:{requestId:message.payload.requestId,agentId:boundAgent.agentId,...chunk}});
          return;
        }
        case 'image_upload_begin':
        case 'image_upload_chunk':
        case 'image_upload_finish': {
          if (options.authorize && !await options.authorize('image_upload')) {
            sendMessage(protocolError('forbidden', 'Image uploads are not permitted for this session.', true, requestId));
            return;
          }
          const snapshot = boundAgent.snapshot();
          if (!snapshot.payload.capabilities.sendMessage || !snapshot.payload.capabilities.imageInput) throw new UnsupportedSessionCommandError('image_upload');
          const scope = options.imageScope?.();
          assertControl();
          let receipt: ImageUploadReceipt;
          if (message.type === 'image_upload_begin' && boundAgent.beginImageUpload) receipt = await boundAgent.beginImageUpload(message.payload, scope);
          else if (message.type === 'image_upload_chunk' && boundAgent.chunkImageUpload) receipt = await boundAgent.chunkImageUpload(message.payload, scope);
          else if (message.type === 'image_upload_finish' && boundAgent.finishImageUpload) receipt = await boundAgent.finishImageUpload(message.payload.uploadId, scope);
          else throw new UnsupportedSessionCommandError('image_upload');
          sendMessage({ protocolVersion: PROTOCOL_VERSION, type: 'image_upload_result', payload: { requestId: message.payload.requestId, agentId: boundAgent.agentId, ...receipt } });
          return;
        }
        case 'send_message': {
          const payload = message.payload;
          // A settlement sends nothing: it answers from native history whether the operation's input arrived, and never sends it again.
          if (payload.settle) {
            const outcome = await boundAgent.settleInput?.(payload.operationId) ?? 'unknown';
            if (outcome === 'delivered') sendMessage(commandAcknowledgement(payload.requestId, boundAgent.agentId, 'send_message'));
            else if (outcome === 'not_delivered') sendMessage(protocolError('input_not_delivered', 'This message did not reach the native CLI, so it was not sent.', true, payload.requestId));
            else sendMessage(protocolError('operation_outcome_unknown', 'Whether this message reached the native CLI is not known yet.', true, payload.requestId));
            return;
          }
          if ('content' in payload && options.authorize && !await options.authorize('send_message')) {
            sendMessage(protocolError('forbidden', 'Messages with attachments are not permitted for this session.', true, requestId));
            return;
          }
          if ('content' in payload && !boundAgent.sendMessageContent) throw new UnsupportedSessionCommandError('send_message_content');
          // The operation id goes with the input, so a CLI that keeps client ids lets a later reread settle it (gap 5).
          const delivery = { ...(payload.delivery === undefined ? {} : { delivery: payload.delivery }), inputId: payload.operationId };
          const imageScope = 'content' in payload ? options.imageScope?.() : undefined;
          const result = await executeOperation(boundAgent, {
            operationId: payload.operationId, kind: 'send_message',
            parameters: { ...('content' in payload ? { content: payload.content } : { text: payload.text }), delivery: payload.delivery ?? null }, maximumResultBytes: 1_024,
          }, { validate: async () => {
            if ('content' in payload) {
              try { await boundAgent.validateMessageContent?.(payload.content, delivery, imageScope); }
              catch (error) {
                if (error instanceof InputResourceError) throw Object.assign(new Error(error.message), { code: 'invalid_resource_input' });
                if (error instanceof InputImageError) throw Object.assign(new Error(error.message), { code: 'invalid_image_input' });
                throw error;
              }
            }
          }, dispatch: async () => {
            const acceptance = 'content' in payload ? await boundAgent.sendMessageContent!(payload.content, delivery, imageScope)
              : await boundAgent.sendMessage(payload.text, delivery);
            return inputOperationResult(acceptance);
          } });
          sendMessage(commandAcknowledgement(payload.requestId, boundAgent.agentId, 'send_message', result.inputAcceptance, result.submittedTextSha256));
          return;
        }
        case 'steer': {
          if (!boundAgent.steer) throw new UnsupportedSessionCommandError('steer');
          const result = await executeOperation(boundAgent, {
            operationId: message.payload.operationId, kind: 'steer', parameters: { text: message.payload.text }, maximumResultBytes: 1_024,
          }, { dispatch: async () => inputOperationResult(await boundAgent.steer!(message.payload.text)) });
          sendMessage(commandAcknowledgement(message.payload.requestId, boundAgent.agentId, 'steer', result.inputAcceptance));
          return;
        }
        case 'cancel':
          if (!boundAgent.cancel) throw new UnsupportedSessionCommandError('cancel');
          await executeOperation(boundAgent, {
            operationId: message.payload.operationId, kind: 'cancel', parameters: {}, maximumResultBytes: 1_024,
          }, { dispatch: async () => { await boundAgent.cancel!(); return { accepted: true }; } });
          sendMessage(commandAcknowledgement(message.payload.requestId, boundAgent.agentId, 'cancel'));
          return;
        case 'set_session_setting':
          if (!boundAgent.setSessionSetting) throw new UnsupportedSessionCommandError('set_session_setting');
          await executeOperation(boundAgent, {
            operationId: message.payload.operationId, kind: 'set_session_setting',
            parameters: { settingId: message.payload.settingId, value: message.payload.value }, maximumResultBytes: 1_024,
          }, { dispatch: async () => { await boundAgent.setSessionSetting!(message.payload.settingId, message.payload.value); return { accepted: true }; } });
          sendMessage(commandAcknowledgement(message.payload.requestId, boundAgent.agentId, 'set_session_setting'));
          return;
        case 'set_planning':
          if (!boundAgent.setPlanning) throw new UnsupportedSessionCommandError('set_planning');
          await executeOperation(boundAgent, {
            operationId: message.payload.operationId, kind: 'set_planning', parameters: { active: message.payload.active }, maximumResultBytes: 1_024,
          }, { dispatch: async () => { await boundAgent.setPlanning!(message.payload.active); return { accepted: true }; } });
          sendMessage(commandAcknowledgement(message.payload.requestId, boundAgent.agentId, 'set_planning'));
          return;
        case 'timeline_subscription': {
          acknowledgingTimelineSubscription = true;
          const subscribedAgentIds = message.payload.agentIds.includes(boundAgent.agentId) ? [boundAgent.agentId] : [];
          try {
            sendMessage({
              protocolVersion: PROTOCOL_VERSION,
              type: 'timeline_subscribed',
              payload: { requestId: message.payload.requestId, agentIds: subscribedAgentIds },
            });
          } finally {
            acknowledgingTimelineSubscription = false;
          }
          if (closed) return;
          timelineSubscribed = subscribedAgentIds.length === 1;
          drainManagerEvents(queuedDuringSubscriptionAck);
          return;
        }
        case 'timeline_request':
          sendMessage(await (boundAgent.loadTimeline?.bind(boundAgent) ?? boundAgent.fetchTimeline.bind(boundAgent))({
            requestId: message.payload.requestId,
            agentId: message.payload.agentId,
            direction: message.payload.direction,
            ...(message.payload.cursor === undefined ? {} : { cursor: message.payload.cursor }),
            limit: message.payload.limit ?? 100,
          }));
          return;
        case 'interaction_response':
          await executeOperation(boundAgent, {
            operationId: message.payload.operationId, kind: 'interaction_response',
            parameters: { requestId: message.payload.requestId, response: message.payload.response }, maximumResultBytes: 1_024,
          }, {
            validate: boundAgent.validateInteractionResponse
              ? () => boundAgent.validateInteractionResponse!(message.payload.requestId, message.payload.response)
              : undefined,
            dispatch: async () => {
              await boundAgent.respondToInteraction(message.payload.requestId, message.payload.response);
              return { accepted: true };
            },
          });
          sendMessage(commandAcknowledgement(message.payload.submissionId, boundAgent.agentId, 'interaction_response'));
          return;
        case 'resource_request':
          if (options.authorize && !await options.authorize('read_resource')) {
            sendMessage(protocolError(
              'forbidden',
              'The authenticated principal is not authorized to read this resource.',
              true,
              message.payload.requestId,
            ));
            return;
          }
          if (!boundAgent.readResource) throw new UnsupportedSessionCommandError('resource_request');
          sendMessage(await boundAgent.readResource(message.payload.requestId, message.payload.resourceId, ...(options.imageScope ? [options.imageScope()] : [])));
          return;
        case 'resource_resolve_request':
          if (options.authorize && !await options.authorize('resolve_resource')) {
            sendMessage(protocolError(
              'forbidden',
              'The authenticated principal is not authorized to resolve local resources.',
              true,
              message.payload.requestId,
            ));
            return;
          }
          if (!boundAgent.resolveResource) throw new UnsupportedSessionCommandError('resource_resolve_request');
          sendMessage(await boundAgent.resolveResource(
            message.payload.requestId,
            message.payload.locator,
            message.payload.sourceLocator,
            ...(options.imageScope ? [options.imageScope()] : message.payload.allowFolder ? [undefined] : []),
            ...(message.payload.allowFolder ? [true] : []),
          ));
          return;
        case 'resource_range_request':
          // A ranged read names a Host file as resolving one does, so it needs the same permission.
          if (options.authorize && !await options.authorize('resolve_resource')) {
            sendMessage(protocolError('forbidden', 'The authenticated principal is not authorized to read local media.', true, message.payload.requestId));
            return;
          }
          if (!boundAgent.readResourceRange) throw new UnsupportedSessionCommandError('resource_range_request');
          sendMessage(await boundAgent.readResourceRange(message.payload.requestId, message.payload.locator, message.payload.sourceLocator,
            message.payload.offset, message.payload.length));
          return;
      }
    } catch (error) {
      if (error instanceof SessionControlError) {
        sendMessage(protocolError(error.code, error.message, true, requestId));
        return;
      }
      if (error instanceof AgentBusyError) {
        sendMessage(protocolError('agent_busy', error.message, true, requestId));
        return;
      }
      if (error instanceof UnsupportedSessionCommandError || error instanceof UnsupportedAgentCapabilityError) {
        const command = error instanceof UnsupportedAgentCapabilityError ? error.capability : error.command;
        sendMessage(protocolError('unsupported_command', `${command} is not supported by this Agent.`, true, requestId));
        return;
      }
      if (isInteractionResponseError(error)) {
        sendMessage(protocolError(error.code, error.message, true, requestId));
        return;
      }
      if (error instanceof OperationCacheError || error instanceof AgentOperationRejectedError || isOperationExecutionError(error)) {
        sendMessage(protocolError(error.code, error.message, ['operation_capacity_exceeded', 'unsupported_command', 'agent_busy'].includes(error.code), requestId));
        return;
      }
      const imageOperation = message.type.startsWith('resource_') || message.type.startsWith('image_upload_') || (message.type === 'send_message' && 'content' in message.payload);
      sendMessage(protocolError('command_failed', imageOperation && (error instanceof InputImageError || error instanceof InputResourceError) ? error.message : 'Agent command failed.', true, requestId));
    }
  }

  function sendActivity(snapshot: AgentSnapshot, cursor?: TimelineCursor): void {
    const agent = snapshot.payload;
    activityStatus = agent.status === 'closed' || agent.status === 'failed' ? agent.status
      : agent.pendingInteractions.length || agent.status === 'waiting' ? 'waiting'
      : agent.activeTurn || agent.status === 'running' ? 'running' : agent.status;
    const background = agent.attention?.background;
    activityBackground = background ? { id: background.id, kind: background.kind, status: background.status } : undefined;
    activityTasks = tellsTasks ? runningBackgroundTasks(agent.runtimeInfo.backgroundTasks, agent.runtimeInfo.childSessions) : 0;
    if (!rebuildingTimeline && (agent.attention?.cursor ?? cursor)) advanceActivityCursor((agent.attention?.cursor ?? cursor)!);
    if (lastActivity !== activityStatus || lastTasks !== activityTasks || lastBackground !== JSON.stringify(activityBackground)) publishActivity();
    else if (!rebuildingTimeline) scheduleActivity();
  }

  function advanceActivityCursor(cursor: TimelineCursor): void {
    if (activityCursor?.epoch === cursor.epoch && activityCursor.seq >= cursor.seq) return;
    activityCursor = cursor;
  }

  function scheduleActivity(): void {
    if (activityTimer || activityStatus === undefined || sameCursor(lastActivityCursor, activityCursor)) return;
    // Status remains immediate; content bursts share one bounded metadata update.
    activityTimer = setTimeout(() => {
      activityTimer = undefined;
      if (closed || rebuildingTimeline) return;
      try { publishActivity(); }
      catch (error) {
        failSession({ kind: 'manager_event_delivery', error: error instanceof Error ? error : new Error('Activity delivery failed.') });
      }
    }, options.activityCoalesceMs ?? 500);
  }

  function publishActivity(): void {
    clearTimeout(activityTimer); activityTimer = undefined;
    const cursor = rebuildingTimeline ? lastActivityCursor : activityCursor;
    if (activityStatus === undefined || (lastActivity === activityStatus && lastTasks === activityTasks && sameCursor(lastActivityCursor, cursor) && lastBackground === JSON.stringify(activityBackground))) return;
    lastBackground = JSON.stringify(activityBackground);
    lastActivity = activityStatus; lastTasks = activityTasks;
    lastActivityCursor = cursor;
    sendMessage({ protocolVersion: PROTOCOL_VERSION, type: 'agent_activity', payload: {
      agentId: requireBoundAgent().agentId, status: activityStatus, ...(cursor ? { cursor } : {}), ...(activityBackground ? { background: activityBackground } : {}),
      ...(activityTasks ? { backgroundTasks: activityTasks } : {}),
    } });
  }

  function bindAgent(): void {
    if (agent) return;
    const resolved = typeof agentOrResolver === 'function' ? agentOrResolver() : agentOrResolver;
    agent = resolved;
    bufferingSnapshotHandoff = true;
    const release = resolved.subscribe(receiveManagerEvent);
    if (closed) {
      release();
      return;
    }
    unsubscribe = release;
  }

  function requireBoundAgent(): SessionWireAgent {
    if (!agent) throw new Error('Agent session is not bound.');
    return agent;
  }

  function enqueueManagerEvent(queue: AgentManagerEvent[], event: AgentManagerEvent): void {
    if (queue.length >= maxBufferedManagerEvents) {
      failSession({
        kind: 'manager_event_buffer_overflow',
        error: new Error('Agent manager event buffer overflowed.'),
      });
      return;
    }
    queue.push(event);
  }

  function drainManagerEvents(queue: AgentManagerEvent[]): void {
    while (!closed && queue.length > 0) {
      sendManagerEvent(queue.shift() as AgentManagerEvent);
    }
  }

  function failSession(failure: SessionWireFailure): void {
    if (closed) return;
    closeSession();
    try {
      options.onFailure?.(failure);
    } catch {
      // A failure observer cannot restore the closed session.
    }
  }

  function closeSession(): void {
    control?.close();
    if (closed) return;
    closed = true;
    clearTimeout(activityTimer); activityTimer = undefined;
    const release = unsubscribe;
    unsubscribe = undefined;
    release?.();
    queuedDuringSnapshotHandoff.length = 0;
    queuedDuringSubscriptionAck.length = 0;
  }
}

function inputOperationResult(acceptance: AgentInputAcceptance | void): { accepted: true; inputAcceptance?: AgentInputAcceptance; submittedTextSha256?: string } {
  if (acceptance === undefined) return { accepted: true };
  // Invalid evidence after native dispatch cannot be settled as a confirmed rejection.
  if (!acceptance || !['started', 'queued', 'handled'].includes(acceptance.disposition)) {
    throw new Error('Provider returned invalid input acceptance.');
  }
  return { accepted: true, inputAcceptance: { disposition: acceptance.disposition } };
}

function commandAcknowledgement(
  requestId: string,
  agentId: string,
  command: 'send_message' | 'steer' | 'cancel' | 'set_planning' | 'set_session_setting' | 'interaction_response',
  inputAcceptance?: AgentInputAcceptance,
  submittedTextSha256?: string,
): Extract<ServerMessage, { type: 'command_acknowledged' }> {
  return {
    protocolVersion: PROTOCOL_VERSION,
    type: 'command_acknowledged',
    payload: { requestId, agentId, command, ...(inputAcceptance ? { inputAcceptance } : {}),
      ...(submittedTextSha256 === undefined ? {} : { submittedTextSha256 }) },
  };
}

function managerEventToServerMessage(
  managerEvent: AgentManagerEvent,
  timelineSubscribed: boolean,
): ServerMessage | undefined {
  switch (managerEvent.type) {
    case 'agent_state':
      return {
        protocolVersion: PROTOCOL_VERSION,
        type: 'agent_update',
        payload: structuredClone(managerEvent.snapshot.payload),
      };
    case 'timeline_replacement':
      return timelineSubscribed ? {
        protocolVersion: PROTOCOL_VERSION,
        type: 'timeline_replacement',
        payload: { agentId: managerEvent.agentId, epoch: managerEvent.epoch },
      } : undefined;
    case 'timeline_resource_binding_replaced':
      return timelineSubscribed ? {
        protocolVersion: PROTOCOL_VERSION,
        type: 'timeline_resource_binding_replaced',
        payload: {
          agentId: managerEvent.agentId,
          epoch: managerEvent.epoch,
          seq: managerEvent.seq,
          previous: structuredClone(managerEvent.previous),
          replacement: structuredClone(managerEvent.replacement),
        },
      } : undefined;
    case 'resource_update':
      return {
        protocolVersion: PROTOCOL_VERSION,
        type: 'resource_update',
        payload: {
          agentId: managerEvent.agentId,
          resourceId: managerEvent.resourceId,
          state: structuredClone(managerEvent.state),
        },
      };
    case 'interaction_requested':
      return {
        protocolVersion: PROTOCOL_VERSION,
        type: 'interaction_requested',
        payload: { agentId: managerEvent.agentId, request: structuredClone(managerEvent.request) },
      };
    case 'interaction_resolved':
      return {
        protocolVersion: PROTOCOL_VERSION,
        type: 'interaction_resolved',
        payload: {
          agentId: managerEvent.agentId,
          requestId: managerEvent.requestId,
          response: structuredClone(managerEvent.response),
        },
      };
    case 'interaction_invalidated':
      return {
        protocolVersion: PROTOCOL_VERSION,
        type: 'interaction_invalidated',
        payload: {
          agentId: managerEvent.agentId,
          requestId: managerEvent.requestId,
          reason: managerEvent.reason,
          ...(managerEvent.turnId === undefined ? {} : { turnId: managerEvent.turnId }),
        },
      };
    case 'agent_stream':
      if (
        managerEvent.event.type === 'interaction_requested'
        || managerEvent.event.type === 'interaction_resolved'
        || managerEvent.event.type === 'interaction_invalidated'
      ) {
        return undefined;
      }
      if (managerEvent.event.type === 'timeline') {
        if (!timelineSubscribed || !managerEvent.row) return undefined;
        return {
          protocolVersion: PROTOCOL_VERSION,
          type: 'agent_stream',
          payload: {
            agentId: managerEvent.agentId,
            epoch: managerEvent.row.epoch,
            seq: managerEvent.row.seq,
            timestamp: managerEvent.row.timestamp,
            event: publicTimelineEvent(managerEvent.event, managerEvent.row.resources),
          },
        };
      }
      return {
        protocolVersion: PROTOCOL_VERSION,
        type: 'agent_stream',
        payload: {
          agentId: managerEvent.agentId,
          timestamp: managerEvent.timestamp,
          event: publicStateEvent(managerEvent.event),
        },
      };
  }
}

function publicTimelineEvent(
  event: Extract<AgentStreamEvent, { type: 'timeline' }>,
  resources: NonNullable<Extract<AgentManagerEvent, { type: 'agent_stream' }>['row']>['resources'],
) {
  return {
    type: 'timeline' as const,
    providerId: event.provider,
    item: structuredClone(event.item),
    ...(event.turnId === undefined ? {} : { turnId: event.turnId }),
    resources: structuredClone(resources),
  };
}

function publicStateEvent(event: Exclude<AgentStreamEvent, {
  type: 'timeline' | 'interaction_requested' | 'interaction_resolved' | 'interaction_invalidated';
}>) {
  const { provider, ...payload } = event;
  return { ...structuredClone(payload), providerId: provider };
}

function protocolError(
  code: string,
  message: string,
  recoverable: boolean,
  requestId?: string,
): Extract<ServerMessage, { type: 'protocol_error' }> {
  return {
    protocolVersion: PROTOCOL_VERSION,
    type: 'protocol_error',
    payload: {
      ...(requestId === undefined ? {} : { requestId }),
      code,
      message,
      recoverable,
    },
  };
}

function isTimelineDelivery(event: AgentManagerEvent): boolean {
  return event.type === 'timeline_replacement'
    || event.type === 'timeline_resource_binding_replaced'
    || (event.type === 'agent_stream' && event.event.type === 'timeline');
}

function isActivityDelivery(event: AgentManagerEvent): boolean {
  return event.type === 'agent_state' || event.type === 'timeline_replacement' || event.type === 'timeline_rebuilt'
    || (event.type === 'agent_stream' && event.event.type === 'timeline' && event.row !== undefined);
}

function sameCursor(left: TimelineCursor | undefined, right: TimelineCursor | undefined): boolean {
  return left?.epoch === right?.epoch && left?.seq === right?.seq;
}

function isInteractionResponseError(error: unknown): error is Error & { code: string } {
  return error instanceof Error
    && 'code' in error
    && (error.code === 'stale_interaction' || error.code === 'invalid_interaction_response');
}

function isOperationExecutionError(error: unknown): error is Error & { code: string } {
  return error instanceof Error
    && 'code' in error
    && typeof error.code === 'string'
    && ['invalid_operation_id', 'invalid_operation_intent', 'operation_cache_closed', 'operation_capacity_exceeded',
      'session_read_only', 'operation_conflict', 'operation_outcome_unknown', 'operation_rejected', 'operation_result_too_large', 'invalid_image_input', 'invalid_resource_input'].includes(error.code);
}

class UnsupportedSessionCommandError extends Error {
  constructor(readonly command: string) {
    super(`${command} is not supported.`);
  }
}
