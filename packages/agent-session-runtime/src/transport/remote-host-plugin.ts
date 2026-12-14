import {
  decodeRemoteHostUplinkMessage, encodeRemoteHostUplinkMessage,
  REMOTE_HOST_UPLINK_VERSION, UNSUPPORTED, UPLINK_MAX_FRAME_BYTES, UPLINK_MAX_PUBLIC_REQUEST_BYTES,
  type RemoteHostUplinkMessage,
} from '@orchardworks/agent-remote-protocol';

import type { AgentRemoteRelay } from '../relay.js';
import { createSessionWire, type SessionWire, type SessionWireAgent, type SessionWireOperationExecutor } from '../session-wire.js';
import { agentRemoteHttpError, agentRemoteHttpFailure, executeAgentRemoteHttpRequest, unsupportedMethod, type AgentRemoteHttpResult } from './http-executor.js';

export interface RemoteHostControlRequest {
  readonly requestId?: string;
  readonly method: 'GET' | 'POST';
  readonly path: string;
  readonly sessionId?: string;
  readonly body?: string;
  readonly operationScope?: string;
}

export interface RemoteHostPluginHost {
  receive(json: string): void;
  close(): void;
}

export interface RemoteHostSessionLease {
  readonly agent: SessionWireAgent;
  release(): void;
}

export interface RemoteHostPluginHostOptions {
  /** False while the Relay has not acknowledged session control; streams are then refused. */
  sessionsAvailable?(): boolean;
  acquireSession?(sessionId: string): Promise<RemoteHostSessionLease | undefined>;
  resolveSession(sessionId: string): SessionWireAgent | undefined;
  control(request: RemoteHostControlRequest): Promise<AgentRemoteHttpResult> | AgentRemoteHttpResult;
  send(json: string): void;
  onFailure(error: Error): void;
  executeOperation?: SessionWireOperationExecutor;
  imageScope?: () => string;
  maxPendingRpcs?: number;
  maxStreams?: number;
  maxPendingPerStream?: number;
  maxPendingStreamBytes?: number;
}

interface VirtualStream {
  wire?: SessionWire;
  lease?: RemoteHostSessionLease;
  receiving: Promise<void>;
  pending: number;
  bytes: number;
}

export function createRemoteHostPluginHost(
  relay: AgentRemoteRelay,
  options: RemoteHostPluginHostOptions,
): RemoteHostPluginHost {
  const maxRpcs = positiveLimit(options.maxPendingRpcs ?? 128);
  const maxStreams = positiveLimit(options.maxStreams ?? 64);
  const maxReceives = positiveLimit(options.maxPendingPerStream ?? 64);
  const maxReceiveBytes = positiveLimit(options.maxPendingStreamBytes ?? 4 * 1024 * 1024);
  const streams = new Map<string, VirtualStream>();
  const pending = new Map<string, { cancelled: boolean }>();
  let closed = false;

  function close(): void {
    if (closed) return;
    closed = true;
    for (const stream of streams.values()) retireStream(stream);
    streams.clear();
    for (const request of pending.values()) request.cancelled = true;
    pending.clear();
  }

  function fail(error: Error): void {
    if (closed) return;
    close();
    options.onFailure(error);
  }

  function emit(message: RemoteHostUplinkMessage): void {
    if (closed) return;
    try {
      const encoded = encodeRemoteHostUplinkMessage(message);
      if (encoded.status !== 'ok' || Buffer.byteLength(encoded.json) > UPLINK_MAX_FRAME_BYTES) {
        throw new Error('Remote Host uplink response exceeds its transport contract.');
      }
      options.send(encoded.json);
    } catch (error) {
      fail(error instanceof Error ? error : new Error('Remote Host uplink delivery failed.'));
    }
  }

  function retireStream(stream: VirtualStream): void {
    stream.wire?.close();
    void stream.receiving.finally(() => stream.lease?.release()).catch(() => undefined);
  }

  function closeStream(streamId: string, code: number, reason: string, notify = true): void {
    const stream = streams.get(streamId);
    if (stream) retireStream(stream);
    streams.delete(streamId);
    if (notify) emit({ uplinkVersion: REMOTE_HOST_UPLINK_VERSION, type: 'stream_close', streamId, code, reason });
  }

  function openStream(streamId: string, sessionId: string): void {
    if (streams.has(streamId)) { fail(new Error('Duplicate Remote Host stream identity.')); return; }
    if (options.sessionsAvailable && !options.sessionsAvailable()) { closeStream(streamId, 1008, 'Update the Relay to open sessions.'); return; }
    if (streams.size >= maxStreams) { closeStream(streamId, 1013, 'Remote Host stream capacity exceeded.'); return; }
    const stream: VirtualStream = { receiving: Promise.resolve(), pending: 0, bytes: 0 };
    streams.set(streamId, stream);
    const initialize = (lease: RemoteHostSessionLease | undefined) => {
      if (closed || streams.get(streamId) !== stream) { lease?.release(); return; }
      if (!lease) { closeStream(streamId, 1008, 'Remote Session is unavailable.'); return; }
      stream.lease = lease;
      stream.wire = createSessionWire(lease.agent, message => {
        if (streams.get(streamId) === stream) emit({ uplinkVersion: REMOTE_HOST_UPLINK_VERSION, type: 'stream_message', streamId, message });
      }, {
        nativeOwner: agentId => relay.sessionControls?.nativeOwnerOf(agentId),
        authorize: () => true,
        ...(options.imageScope ? { imageScope: options.imageScope } : {}),
        executeOperation: options.executeOperation ?? relay.executeOperation('local'),
        onFailure: () => { if (streams.get(streamId) === stream) closeStream(streamId, 1011, 'Remote Session delivery failed.'); },
      });
      emit({ uplinkVersion: REMOTE_HOST_UPLINK_VERSION, type: 'stream_opened', streamId });
    };
    if (options.acquireSession) {
      stream.receiving = options.acquireSession(sessionId).then(initialize).catch(() => {
        if (streams.get(streamId) === stream) closeStream(streamId, 1011, 'Remote Session restoration failed.');
      });
    } else {
      const agent = options.resolveSession(sessionId);
      initialize(agent ? { agent, release() {} } : undefined);
    }
  }

  function receiveStream(streamId: string, message: string): void {
    const stream = streams.get(streamId);
    if (!stream) return;
    const bytes = Buffer.byteLength(message);
    if (bytes > UPLINK_MAX_PUBLIC_REQUEST_BYTES) { closeStream(streamId, 1009, 'Public message is too large.'); return; }
    if (stream.pending >= maxReceives || stream.bytes + bytes > maxReceiveBytes) {
      closeStream(streamId, 1013, 'Remote Session input capacity exceeded.');
      return;
    }
    stream.pending += 1;
    stream.bytes += bytes;
    stream.receiving = stream.receiving.then(async () => {
      if (!closed && streams.get(streamId) === stream) await stream.wire?.receive(message);
    }).catch(() => { if (streams.get(streamId) === stream) closeStream(streamId, 1011, 'Remote Session failed.'); }).finally(() => {
      stream.pending -= 1;
      stream.bytes -= bytes;
    });
  }

  async function dispatch(request: Extract<RemoteHostUplinkMessage, { type: 'rpc_request' }>): Promise<AgentRemoteHttpResult> {
    // A method this Controller does not know is refused and nothing runs (protocol.md, "Enumerated values").
    if (request.method === UNSUPPORTED) return unsupportedMethod();
    if (request.path.startsWith('/remote/')) {
      return options.control({ requestId: request.requestId, method: request.method, path: request.path,
        ...(request.sessionId === undefined ? {} : { sessionId: request.sessionId }),
        ...(request.body === undefined ? {} : { body: request.body }) });
    }
    const url = new URL(request.path, 'http://remote-host.local');
    const providerList = url.pathname === '/v1/providers';
    const match = /^\/v1\/sessions\/([^/]+)\/(snapshot|timeline)$/.exec(url.pathname);
    if (providerList) {
      if (request.method !== 'GET' || request.sessionId === undefined) {
        return agentRemoteHttpError(404, 'route_not_found', 'Remote Host route was not found.', true);
      }
      return executeLeasedRequest(request);
    }
    if (!match || request.method !== 'GET' || request.sessionId === undefined) {
      return agentRemoteHttpError(404, 'route_not_found', 'Remote Host route was not found.', true);
    }
    let pathSessionId: string;
    try { pathSessionId = decodeURIComponent(match[1]!); } catch {
      return agentRemoteHttpError(400, 'invalid_request', 'Remote Session path is invalid.', true);
    }
    if (pathSessionId !== request.sessionId) {
      return agentRemoteHttpError(403, 'forbidden', 'Remote Session target is unavailable.', false);
    }
    return executeLeasedRequest(request);
  }

  async function executeLeasedRequest(request: Extract<RemoteHostUplinkMessage, { type: 'rpc_request' }>): Promise<AgentRemoteHttpResult> {
    const id = request.sessionId!;
    const lease = options.acquireSession ? await options.acquireSession(id) : undefined;
    try {
      if (options.acquireSession ? !lease : !options.resolveSession(id)) {
        return agentRemoteHttpError(403, 'forbidden', 'Remote Session target is unavailable.', false);
      }
      return await executeAgentRemoteHttpRequest(relay, request);
    } finally { lease?.release(); }
  }

  function receiveRpc(message: Extract<RemoteHostUplinkMessage, { type: 'rpc_request' }>): void {
    if (pending.has(message.requestId)) { fail(new Error('Duplicate Remote Host RPC identity.')); return; }
    if (pending.size >= maxRpcs) { fail(new Error('Remote Host RPC capacity exceeded.')); return; }
    const token = { cancelled: false };
    pending.set(message.requestId, token);
    void dispatch(message).catch(agentRemoteHttpFailure).then((result) => {
      if (!token.cancelled && !closed) {
        emit({ uplinkVersion: REMOTE_HOST_UPLINK_VERSION, type: 'rpc_response', requestId: message.requestId, ...result });
      }
    }).finally(() => {
      if (pending.get(message.requestId) === token) pending.delete(message.requestId);
    });
  }

  return {
    receive(json: string): void {
      if (closed) return;
      if (Buffer.byteLength(json) > UPLINK_MAX_FRAME_BYTES) { fail(new Error('Remote Host uplink frame is too large.')); return; }
      const decoded = decodeRemoteHostUplinkMessage(json);
      if (decoded.status !== 'ok') { fail(new Error('Invalid Remote Host uplink envelope.')); return; }
      const message = decoded.value;
      switch (message.type) {
        case 'rpc_request': receiveRpc(message); return;
        case 'rpc_cancel': { const request = pending.get(message.requestId); if (request) request.cancelled = true; return; }
        case 'stream_open': openStream(message.streamId, message.sessionId); return;
        case 'stream_message': receiveStream(message.streamId, message.message); return;
        case 'stream_close': closeStream(message.streamId, message.code, message.reason, false); return;
        default: fail(new Error('Unexpected Remote Host broker message.'));
      }
    },
    close,
  };
}

function positiveLimit(value: number): number {
  if (!Number.isSafeInteger(value) || value < 1) throw new RangeError('Remote Host transport limits must be positive integers.');
  return value;
}
