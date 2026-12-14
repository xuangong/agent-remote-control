import { type Static, Type } from '@sinclair/typebox';
import { ProtocolVersionSchema } from './version.js';
import type { ClientMessage } from './messages.js';
import { withFallback, actionSet } from './tolerant-read.js';

const Id = Type.String({ minLength: 1, maxLength: 256 });
const Strict = <T extends Parameters<typeof Type.Object>[0]>(properties: T) => Type.Object(properties, { additionalProperties: false });
export const SessionControlClientKind = withFallback(Type.Union([Type.Literal('web'), Type.Literal('headless'), Type.Literal('unknown')]), 'unknown');
export type SessionControlClientKind = Static<typeof SessionControlClientKind>;

export const NativeSessionOwner = Strict({ kind: withFallback(Type.Union([Type.Literal('native_cli'), Type.Literal('controller')]), 'native_cli'), generation: Id });
export type NativeSessionOwner = Static<typeof NativeSessionOwner>;
/**
 * The CLI refused the Controller as a client of the session, for its own reason: another process is the session's writer
 * (`writer_elsewhere`), or a turn runs (`turn_running`). The session is read-only until a retry succeeds; nothing can take it over.
 */
export const NativeRefusal = Strict({ reason: withFallback(Type.Union([Type.Literal('writer_elsewhere'), Type.Literal('turn_running')]), 'writer_elsewhere'), retryAfterMs: Type.Optional(Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })) });
export type NativeRefusal = Static<typeof NativeRefusal>;

export const SessionControlState = Strict({
  agentId: Id, revision: Id,
  access: withFallback(Type.Union([Type.Literal('control'), Type.Literal('read_only')]), 'read_only'),
  available: Type.Boolean(),
  ownerKind: Type.Optional(SessionControlClientKind),
  nativeOwner: Type.Optional(NativeSessionOwner),
  nativeRefusal: Type.Optional(NativeRefusal),
  /** The Controller is starting the session's runtime: the page says so, and a send waits for it. */
  preparing: Type.Optional(Type.Literal(true)),
  token: Type.Optional(Id),
});
export type SessionControlState = Static<typeof SessionControlState>;

export const SessionControlMessage = Strict({
  protocolVersion: ProtocolVersionSchema, type: Type.Literal('session_control'),
  payload: Strict({ ...SessionControlState.properties, requestId: Type.Optional(Id) }),
});
export type SessionControlMessage = Static<typeof SessionControlMessage>;

/** Why a reader refused a control request whose action it does not know: control did not move. */
export const UNSUPPORTED_CONTROL_ACTION = 'This version does not support that control action, so control did not change.';
export const SessionControlRequest = Strict({
  protocolVersion: ProtocolVersionSchema, type: Type.Literal('session_control_request'),
  payload: Strict({ agentId: Id, requestId: Id, revision: Id,
    action: actionSet('acquire', 'take_over'), resumeToken: Type.Optional(Id), retainOnDisconnect: Type.Optional(Type.Boolean()), clientKind: Type.Optional(SessionControlClientKind),
  }),
});
export type SessionControlRequest = Static<typeof SessionControlRequest>;

export type SessionMutation = Extract<ClientMessage, { type: 'send_message' | 'steer' | 'cancel' | 'set_planning' | 'set_session_setting' | 'execute_command' | 'interaction_response' | 'image_upload_begin' | 'image_upload_chunk' | 'resource_upload_begin' | 'resource_upload_chunk' | 'resource_upload_finish' | 'image_upload_finish' }>;

export function isSessionMutation(message: { type: string }): message is SessionMutation {
  return ['send_message', 'steer', 'cancel', 'set_planning', 'set_session_setting', 'execute_command',
    'resource_upload_begin', 'resource_upload_chunk', 'resource_upload_finish', 'interaction_response', 'image_upload_begin', 'image_upload_chunk', 'image_upload_finish'].includes(message.type);
}
