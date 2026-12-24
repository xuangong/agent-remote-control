import { TeamHostCall } from './team-host.js';
import { OutboxHostCall } from './session-outbox.js';
import { Type, type Static } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';
import { readTolerant, withFallback, actionSet, UNSUPPORTED } from './tolerant-read.js';

import { SuccessionAssociationAuthority } from './succession-enrollment.js';
import { PairingPurpose } from './pairing.js';
import { ControllerIdentity } from './controller-release.js';
import { HostEnvironment } from './host-environment.js';
import { HostSessionStates } from './session-states.js';
import { JournalAck, JournalBackfill, JournalFill, JournalFillRequest, JournalOlderDone, JournalOlderRequest, JournalOpen, JournalOpened, JournalOpenRefused, JournalPublish, JournalRefused, JournalRequestRefused, JournalShown, JournalUnserve, validJournalMessage } from './remote-host-journal.js';

import type { WireDecodeResult, WireEncodeResult } from './codec.js';

export const REMOTE_HOST_UPLINK_VERSION = 2;

const identity = Type.String({ minLength: 1, maxLength: 512 });
const version = Type.Literal(REMOTE_HOST_UPLINK_VERSION);
const object = { additionalProperties: false } as const;
const heartbeatDuration = Type.Integer({ minimum: 1, maximum: 600000 });
export const RemoteHostHeartbeat = Type.Object({ intervalMs: heartbeatDuration, timeoutMs: heartbeatDuration }, object);
export type RemoteHostHeartbeat = Static<typeof RemoteHostHeartbeat>;
const heartbeatNonce = Type.String({ minLength: 1, maxLength: 128 });
const rpc = { uplinkVersion: version, requestId: identity };
const stream = { uplinkVersion: version, streamId: identity };
const provider = Type.Object({ providerId: identity, displayName: identity, promptEditing: Type.Optional(Type.Literal(true)), sessionRename: Type.Optional(Type.Literal(true)),
  sessionReferences: Type.Optional(Type.Literal(true)), referenceNotes: Type.Optional(Type.Literal(true)), sessionCommands: Type.Optional(Type.Literal(true)), daemonControl: Type.Optional(Type.Literal(true)),
  /** The adapter can keep a session read-only (`sessionAccess.readOnly`), which a self-review needs. */
  sessionAccess: Type.Optional(Type.Object({ readOnly: Type.Literal(true) }, object)),
  sessionGoals: Type.Optional(Type.Object({ native: Type.Literal(true), origins: Type.Array(withFallback(Type.Union([Type.Literal('user'), Type.Literal('automatic')]), 'automatic'), { maxItems: 2 }) }, object)) }, object);
export const PreviewRegistrationSnapshot = Type.Object({
  epoch: identity, revision: Type.Integer({ minimum: 0 }),
  registrations: Type.Array(Type.Object({
    id: identity, target: Type.String({ maxLength: 2048 }),
    status: withFallback(Type.Union([Type.Literal('active'), Type.Literal('expired'), Type.Literal('unregistered')]), 'expired'),
    createdAt: Type.Number(), expiresAt: Type.Number(), revision: Type.Integer({ minimum: 0 }),
    pathMode: withFallback(Type.Union([Type.Literal('strip'), Type.Literal('preserve')]), 'preserve'),
    sources: Type.Array(Type.Object({ sessionId: identity, itemId: identity }, object), { maxItems: 256 }),
  }, object), { maxItems: 1024 }),
}, object);
export type PreviewRegistrationSnapshot = Static<typeof PreviewRegistrationSnapshot>;
const closeCode = Type.Union([
  ...[1000, 1001, 1002, 1003, 1007, 1008, 1009, 1010, 1011, 1012, 1013, 1014].map((code) => Type.Literal(code)),
  Type.Integer({ minimum: 3000, maximum: 4999 }),
]);

const requestPath = Type.String({
  maxLength: 8192,
  pattern: '^/(remote/(catalog(?:/(?:revision|session|listing))?|workspaces|workspace-folders(?:/create)?(?=\\?|$)|folder-repository(?=\\?|$)|models|succession/enrollment(?=$)|diagnostics/relay(?=$)|trusted-device(?=$)|controller-update(?=$)|codex-daemon(?=$)|host-status(?=\\?summary=1$|$)|maintenance/(?:status|history|restart|end-process|end-program|diagnostics)(?=\\?|$)|incidents(?:/(?:stats|inc-[a-z0-9-]{8,60}))?(?=$)|team/(?:create-seat|support-bundle|support-patch|session-models)(?=$)|provider-settings(?=$)|provider-executable(?=\\?|$)|session/rename(?=$)|session/refs(?=\\?|$)|session/call(?=$)|file-read(?=$)|child/attach|attach|create|stop|vscode-tunnel(?:/(?:start|stop))?(?=$)|previews(?:/unregister)?)|v1/(providers|sessions))(?:[/?][^#]*)?$',
});

export const RemoteHostUplinkMessage = Type.Union([
  Type.Object({ ...rpc, type: Type.Literal('team_request'), call: TeamHostCall }, object),
  Type.Object({ ...rpc, type: Type.Literal('team_response'), status: Type.Integer({minimum:200, maximum:599}), body: Type.String() }, object),
  // The outbox: a Controller that asked for it polls, claims and settles the messages waiting for its Host; the Relay says when one arrives.
  Type.Object({ ...rpc, type: Type.Literal('outbox_request'), call: OutboxHostCall }, object),
  Type.Object({ ...rpc, type: Type.Literal('outbox_response'), status: Type.Integer({ minimum: 200, maximum: 599 }), body: Type.String() }, object),
  Type.Object({ uplinkVersion: version, type: Type.Literal('outbox_ready') }, object),
  Type.Union([
    Type.Object({ uplinkVersion: version, type: Type.Literal('register'), installationId: identity, name: identity, environment: Type.Optional(HostEnvironment), controller: Type.Optional(ControllerIdentity), providerManagement: Type.Optional(Type.Literal(true)), providerExecutables: Type.Optional(Type.Literal(true)), credentialRotation: Type.Optional(Type.Literal(true)),
      providerId: Type.Literal('dsh') }, object),
    Type.Object({ uplinkVersion: version, type: Type.Literal('register'), installationId: identity, name: identity, environment: Type.Optional(HostEnvironment), controller: Type.Optional(ControllerIdentity), providerManagement: Type.Optional(Type.Literal(true)), providerExecutables: Type.Optional(Type.Literal(true)), credentialRotation: Type.Optional(Type.Literal(true)),
      providers: Type.Array(provider, { minItems: 0, maxItems: 64 }) }, object),
  ]),
  Type.Object({ uplinkVersion: version, type: Type.Literal('credential_issued'), credential: Type.String({ minLength: 1, maxLength: 512, pattern: '^[!-~]+$' }) }, object),
  Type.Object({ uplinkVersion: version, type: Type.Literal('credential_saved') }, object),
  // The uninstall command's Controller says this computer's Controller is being removed; the Relay records the Host as uninstalled and
  // answers with the time it recorded. A Relay that predates it closes the connection, which the command reports as not recorded.
  Type.Object({ ...rpc, type: Type.Literal('uninstalling') }, object),
  Type.Object({ ...rpc, type: Type.Literal('uninstall_recorded'), uninstalledAt: Type.Number({ minimum: 0 }) }, object),
  // control: the Relay owns the session-control leases of this Host's streams. It answers the `control=1` offer, per connection.
  // teamSuccession: Team recipients follow a generic succession of their session, including one to another provider.
  // aboutDecisions: only on request. Shared facts require a separate owner decision on this Relay.
  // teamDeltas: Team polls may carry a cursor and are answered with what changed since (`TeamHostCall` poll). It answers `teamDeltas=1`, per connection.
  // tasks: the Host runs bots: temporary bots as tasks (main sessions as requester seats and workers as Leaders), inboxes, links and rooms.
  // It requested them with tasks=1, naming the providers whose sessions take the bots' tools with coordinatorProvider=<id>.
  Type.Object({ uplinkVersion: version, type: Type.Literal('registered'), sessionStates: Type.Optional(Type.Union([Type.Literal(1), Type.Literal(2), Type.Literal(3)])), outbox: Type.Optional(Type.Literal(1)), control: Type.Optional(Type.Literal(1)), journal: Type.Optional(Type.Literal(1)), journalStart: Type.Optional(Type.Literal(1)), teamSuccession: Type.Optional(Type.Literal(1)), teamDeltas: Type.Optional(Type.Literal(1)), aboutDecisions: Type.Optional(Type.Literal(1)), tasks: Type.Optional(Type.Literal(1)), teamManagement: Type.Optional(Type.Literal(true)), hostId: identity, successionEnrollment: Type.Optional(SuccessionAssociationAuthority), successionEnrollmentVersion: Type.Optional(Type.Union([Type.Literal(2), Type.Literal(3)])), pairingPurpose: Type.Optional(PairingPurpose), heartbeat: RemoteHostHeartbeat, tunnelToken: Type.Optional(identity) }, object),
  Type.Object({ uplinkVersion: version, type: Type.Literal('provider_snapshot'), providers: Type.Array(provider, { maxItems: 64 }) }, object),
  Type.Object({ uplinkVersion: version, type: Type.Literal('preview_snapshot'), snapshot: PreviewRegistrationSnapshot }, object),
  // Only after the Relay acknowledged sessionStates in registered; reply facts only after it acknowledged sessionStates: 2 or 3, and the
  // `background` state only after sessionStates: 3 (asked with sessionBackground=1); before it, a Controller reports it as `idle`.
  Type.Object({ uplinkVersion: version, type: Type.Literal('session_states'), ...HostSessionStates.properties }, object),
  // journalStart: 1 (asked with journalStart=1, only with journal: 1): a window may say it holds the start of the session's history (`start`).
  // Journals: only after the Relay acknowledged journal: 1 in registered. The Controller opens a session's journal, publishes to it
  // and answers fills and older-history reads; the Relay acknowledges durable publications, refuses what it cannot apply and asks for reads.
  Type.Object({ uplinkVersion: version, type: Type.Literal('journal_open'), ...JournalOpen.properties }, object),
  Type.Object({ uplinkVersion: version, type: Type.Literal('journal_publish'), ...JournalPublish.properties }, object),
  Type.Object({ uplinkVersion: version, type: Type.Literal('journal_fill'), ...JournalFill.properties }, object),
  Type.Object({ uplinkVersion: version, type: Type.Literal('journal_older_done'), ...JournalOlderDone.properties }, object),
  Type.Object({ uplinkVersion: version, type: Type.Literal('journal_backfill'), ...JournalBackfill.properties }, object),
  Type.Object({ uplinkVersion: version, type: Type.Literal('journal_unserve'), ...JournalUnserve.properties }, object),
  Type.Object({ uplinkVersion: version, type: Type.Literal('journal_request_refused'), ...JournalRequestRefused.properties }, object),
  Type.Object({ uplinkVersion: version, type: Type.Literal('journal_opened'), ...JournalOpened.properties }, object),
  Type.Object({ uplinkVersion: version, type: Type.Literal('journal_open_refused'), ...JournalOpenRefused.properties }, object),
  Type.Object({ uplinkVersion: version, type: Type.Literal('journal_ack'), ...JournalAck.properties }, object),
  Type.Object({ uplinkVersion: version, type: Type.Literal('journal_refused'), ...JournalRefused.properties }, object),
  Type.Object({ uplinkVersion: version, type: Type.Literal('journal_fill_request'), ...JournalFillRequest.properties }, object),
  Type.Object({ uplinkVersion: version, type: Type.Literal('journal_older_request'), ...JournalOlderRequest.properties }, object),
  // Only to a Controller that asked with journalShown=1, after the Relay acknowledged journal: 1.
  Type.Object({ uplinkVersion: version, type: Type.Literal('journal_shown'), ...JournalShown.properties }, object),
  Type.Object({ uplinkVersion: version, type: Type.Literal('heartbeat'), nonce: heartbeatNonce }, object),
  Type.Object({ uplinkVersion: version, type: Type.Literal('heartbeat_ack'), nonce: heartbeatNonce }, object),
  Type.Object({ ...rpc, type: Type.Literal('rpc_request'), method: actionSet('GET', 'POST'),
    path: requestPath, sessionId: Type.Optional(identity), body: Type.Optional(Type.String()) }, object),
  Type.Object({ ...rpc, type: Type.Literal('rpc_response'), status: Type.Integer({ minimum: 200, maximum: 599 }),
    body: Type.String() }, object),
  Type.Object({ ...rpc, type: Type.Literal('rpc_cancel') }, object),
  Type.Object({ ...stream, type: Type.Literal('stream_open'), sessionId: identity }, object),
  Type.Object({ ...stream, type: Type.Literal('stream_opened') }, object),
  Type.Object({ ...stream, type: Type.Literal('stream_message'), message: Type.String() }, object),
  Type.Object({ ...stream, type: Type.Literal('stream_close'), code: closeCode, reason: Type.String({ maxLength: 123 }) }, object),
]);

export type RemoteHostUplinkMessage = Static<typeof RemoteHostUplinkMessage>;
export type RemoteHostUplinkBrokerMessage = Extract<RemoteHostUplinkMessage,
  { type: 'team_response' | 'outbox_response' | 'journal_opened' | 'journal_open_refused' | 'journal_ack' | 'journal_refused' | 'journal_fill_request' | 'journal_older_request' | 'journal_shown' | 'outbox_ready' | 'uninstall_recorded' | 'credential_issued' | 'registered' | 'heartbeat' | 'rpc_request' | 'rpc_cancel' | 'stream_open' | 'stream_message' | 'stream_close' }>;

/** The journal messages the Relay sends to a Controller that holds the journal grant. */
export type JournalRelayMessage = Extract<RemoteHostUplinkMessage,
  { type: 'journal_opened' | 'journal_open_refused' | 'journal_ack' | 'journal_refused' | 'journal_fill_request' | 'journal_older_request' }>;
/** The sessions pages show, which the Relay sends to a Controller that asked for them. */
export type JournalShownMessage = Extract<RemoteHostUplinkMessage, { type: 'journal_shown' }>;

export function decodeRemoteHostUplinkMessage(json: string): WireDecodeResult<RemoteHostUplinkMessage> {
  let value: unknown;
  try { value = JSON.parse(json); } catch {
    return { status: 'rejected', issues: [{ code: 'invalid_json', path: '', message: 'Invalid Remote Host uplink JSON.' }] };
  }
  // A value a closed set does not name reads as the set's fallback (`tolerant-read.ts`); the rules below then apply to what was read.
  const read = readTolerant<RemoteHostUplinkMessage>(RemoteHostUplinkMessage, value, { fields: false });
  if (read.ok) value = read.value;
  if (!validRemoteHostUplinkMessage(value, true)) {
    return { status: 'rejected', issues: [{ code: 'invalid_shape', path: '', message: 'Invalid Remote Host uplink envelope.' }] };
  }
  return { status: 'ok', value };
}

export function encodeRemoteHostUplinkMessage(value: RemoteHostUplinkMessage): WireEncodeResult {
  if (!validRemoteHostUplinkMessage(value)) {
    return { status: 'rejected', issues: [{ code: 'invalid_shape', path: '', message: 'Invalid Remote Host uplink envelope.' }] };
  }
  return { status: 'ok', json: JSON.stringify(value) };
}

function validRemoteHostUplinkMessage(value: unknown, reading = false): value is RemoteHostUplinkMessage {
  if (!Value.Check(RemoteHostUplinkMessage, value)) return false;
  if (value.type.startsWith('journal_') && !validJournalMessage(value)) return false;
  if (value.type === 'registered' && (value.heartbeat.timeoutMs >= value.heartbeat.intervalMs || value.successionEnrollmentVersion !== undefined && !value.successionEnrollment)) return false;
  if ((value.type === 'register' || value.type === 'provider_snapshot') && 'providers' in value
    && new Set(value.providers.map((provider) => provider.providerId)).size !== value.providers.length) return false;
  if (value.type === 'rpc_request') {
    const pathname = value.path.split('?', 1)[0]!;
    const sessionScoped = pathname === '/remote/attach' || pathname === '/remote/child/attach' || pathname === '/remote/create' || pathname === '/remote/file-read' || pathname === '/v1/providers'
      || /^\/v1\/sessions\/[^/]+\/(snapshot|timeline)$/.test(pathname);
    if (sessionScoped !== (value.sessionId !== undefined)) return false;
    // A method the reader does not support is answered `unsupported_method` by the Controller; a sender never writes one.
    if (value.method === UNSUPPORTED) return reading;
    if (pathname === '/remote/previews' || pathname === '/remote/controller-update' || pathname === '/remote/codex-daemon' || pathname === '/remote/provider-settings'
      || pathname === '/remote/provider-executable' || pathname === '/remote/session/refs' || pathname === '/remote/incidents' || pathname === '/remote/catalog/listing') return value.method === 'GET' ? value.body === undefined : value.body !== undefined;
    if (pathname.startsWith('/remote/')) {
      const isRead = pathname === '/remote/catalog' || pathname === '/remote/catalog/revision'
        || pathname === '/remote/catalog/session' || pathname === '/remote/workspaces' || pathname === '/remote/workspace-folders' || pathname === '/remote/folder-repository' || pathname === '/remote/models' || pathname === '/remote/vscode-tunnel' || pathname === '/remote/host-status' || pathname === '/remote/maintenance/status' || pathname === '/remote/maintenance/history' || pathname.startsWith('/remote/incidents/');
      if ((isRead && (value.method !== 'GET' || value.body !== undefined))
        || (!isRead && (value.method !== 'POST' || value.body === undefined))) return false;
    }
  }
  if (value.type !== 'stream_close') return true;
  let bytes = 0;
  for (const character of value.reason) {
    const code = character.codePointAt(0)!;
    bytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
  }
  return bytes <= 123;
}
