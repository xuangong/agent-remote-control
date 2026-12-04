import { Type, type Static } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';

/**
 * Host maintenance: four fixed actions an owner can ask of a Host, by name. There is no command, argument or shell in any of them.
 *
 * Contract:
 * - Wire: `GET /remote/maintenance/status`, `GET /remote/maintenance/history`, `POST /remote/maintenance/restart|end-process|diagnostics`, each forwarded
 *   by the Relay as `/v1/remote/hosts/<id>/maintenance/<action>` to a Controller that declared the `maintenance` capability.
 * - Every schema is closed (`additionalProperties: false`): a record carries the listed fields and nothing else, so no content, secret or environment
 *   value can ride in a status, a history entry or a bundle manifest.
 * - A refusal is an HTTP 4xx whose body is `HostMaintenanceRefusal`; its `code` is one of `HOST_MAINTENANCE_REFUSALS`.
 */
const object = { additionalProperties: false } as const;
const bytes = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const text = (max: number) => Type.String({ minLength: 1, maxLength: max });

export const HOST_MAINTENANCE_ACTIONS = ['status', 'restart', 'end_process', 'diagnostics'] as const;
export type HostMaintenanceAction = (typeof HOST_MAINTENANCE_ACTIONS)[number];
/** The most processes one machine status lists. */
export const MACHINE_STATUS_PROCESS_LIMIT = 24;
/** The most entries the action history keeps. */
export const HOST_ACTION_HISTORY_LIMIT = 50;
/** The largest diagnostics bundle, as the zip file. */
export const DIAGNOSTICS_BUNDLE_MAX_BYTES = 5 * 1024 * 1024;

export const MachineProcess = Type.Object({
  pid: Type.Integer({ minimum: 1 }),
  kind: Type.Union([Type.Literal('controller'), Type.Literal('native')]),
  providerId: Type.Optional(text(128)),
  /** The session's title, for a native process the Controller started. */
  title: Type.Optional(Type.String({ maxLength: 200 })),
  /** `<hostId>/<providerId>/<nativeSessionId>`; the Host part is `local` when the Controller does not know its Host ID. */
  address: Type.Optional(text(512)),
  rss: bytes,
  /** Cores' worth: 1 is one full core. */
  cpu: Type.Number({ minimum: 0, maximum: 4096 }),
  ageMs: Type.Optional(bytes),
  /** A native process this Controller started and still tracks, so `end-process` accepts it. */
  endable: Type.Boolean(),
}, object);
export type MachineProcess = Static<typeof MachineProcess>;

export const MachineStatus = Type.Object({
  sampledAt: Type.Integer({ minimum: 0 }),
  platform: Type.Union([Type.Literal('darwin'), Type.Literal('linux'), Type.Literal('win32')]),
  cpus: Type.Integer({ minimum: 1, maximum: 4096 }),
  /** One, five and fifteen minute load averages; absent on Windows. */
  load: Type.Optional(Type.Tuple([Type.Number({ minimum: 0 }), Type.Number({ minimum: 0 }), Type.Number({ minimum: 0 })])),
  memory: Type.Object({ total: bytes, used: bytes, free: bytes }, object),
  swap: Type.Optional(Type.Object({ total: bytes, used: bytes }, object)),
  disks: Type.Array(Type.Object({ kind: Type.Union([Type.Literal('home'), Type.Literal('state')]), total: bytes, free: bytes }, object), { maxItems: 4 }),
  uptime: Type.Integer({ minimum: 0 }),
  controller: Type.Object({
    version: Type.Optional(text(64)), pid: Type.Integer({ minimum: 1 }), rss: bytes, startedAt: Type.Integer({ minimum: 0 }),
    /** The service manager that restarts this Controller; absent when it runs in the foreground, which `restart` refuses. */
    supervisor: Type.Optional(Type.Union([Type.Literal('launchd'), Type.Literal('systemd'), Type.Literal('windows')])),
  }, object),
  /** The Controller itself and the native CLIs it started, largest resident memory first. */
  processes: Type.Array(MachineProcess, { maxItems: MACHINE_STATUS_PROCESS_LIMIT }),
  /** Every other process together, by count and resident memory only: no name or command. */
  others: Type.Object({ count: Type.Integer({ minimum: 0 }), rss: bytes }, object),
}, object);
export type MachineStatus = Static<typeof MachineStatus>;

export const HOST_MAINTENANCE_REFUSALS = ['unsupervised', 'restart_pending', 'process_not_owned', 'session_not_running', 'invalid_target', 'bundle_too_large', 'process_survived'] as const;
export type HostMaintenanceRefusalCode = (typeof HOST_MAINTENANCE_REFUSALS)[number];
export const HostMaintenanceRefusal = Type.Object({
  code: Type.Union(HOST_MAINTENANCE_REFUSALS.map(code => Type.Literal(code))),
  error: text(300),
}, object);
export type HostMaintenanceRefusal = Static<typeof HostMaintenanceRefusal>;

export const RestartRequest = Type.Object({ operationId: Type.String({ pattern: '^[A-Za-z0-9_-]{8,128}$' }) }, object);
export type RestartRequest = Static<typeof RestartRequest>;
export const RestartAccepted = Type.Object({ operationId: RestartRequest.properties.operationId, supervisor: Type.Union([Type.Literal('launchd'), Type.Literal('systemd'), Type.Literal('windows')]),
  /** The Controller's start time before the restart; a later `controllerStartedAt` means it is back. */
  startedAt: Type.Integer({ minimum: 0 }) }, object);
export type RestartAccepted = Static<typeof RestartAccepted>;

/** A target is a session address or a pid, never both and never a name. */
export const EndProcessRequest = Type.Union([
  Type.Object({ pid: Type.Integer({ minimum: 1, maximum: 4_194_304 }) }, object),
  Type.Object({ address: text(512) }, object),
]);
export type EndProcessRequest = Static<typeof EndProcessRequest>;
export const EndProcessResult = Type.Object({
  pid: Type.Integer({ minimum: 1 }), address: text(512), outcome: Type.Union([Type.Literal('exited'), Type.Literal('terminated'), Type.Literal('killed')]),
  /** The session is released: the next open resumes it. */
  released: Type.Literal(true),
}, object);
export type EndProcessResult = Static<typeof EndProcessResult>;

export const DiagnosticsBundle = Type.Object({
  filename: Type.String({ pattern: '^[A-Za-z0-9._-]{1,120}\\.zip$' }),
  bytes: Type.Integer({ minimum: 0, maximum: DIAGNOSTICS_BUNDLE_MAX_BYTES }),
  /** The zip file, base64. */
  zipBase64: Type.String({ maxLength: Math.ceil(DIAGNOSTICS_BUNDLE_MAX_BYTES / 3) * 4 + 4 }),
  /** The names of the files the size bound shortened. */
  shortened: Type.Array(text(120), { maxItems: 32 }),
}, object);
export type DiagnosticsBundle = Static<typeof DiagnosticsBundle>;

/** What an action did, as a code and its parameters: the page words it in the reader's language, so no prose is stored or sent. */
export const HOST_ACTION_NOTE_CODES = ['status_read', 'restart_unsupervised', 'restart_started', 'restart_back', 'restart_failed', 'end_not_owned', 'end_not_running',
  'end_invalid_target', 'end_survived', 'end_done', 'diagnostics_built', 'diagnostics_failed'] as const;
export type HostActionNoteCode = (typeof HOST_ACTION_NOTE_CODES)[number];
export const HostActionNote = Type.Object({
  code: Type.Union(HOST_ACTION_NOTE_CODES.map(code => Type.Literal(code))),
  pid: Type.Optional(Type.Integer({ minimum: 1 })),
  provider: Type.Optional(text(64)),
  /** The first characters of the native session id. */
  session: Type.Optional(text(16)),
  ended: Type.Optional(Type.Union([Type.Literal('exited'), Type.Literal('terminated'), Type.Literal('killed')])),
  supervisor: Type.Optional(Type.Union([Type.Literal('launchd'), Type.Literal('systemd'), Type.Literal('windows')])),
  version: Type.Optional(text(64)),
  bytes: Type.Optional(bytes),
  /** How many files the size bound shortened. */
  shortened: Type.Optional(Type.Integer({ minimum: 0, maximum: 32 })),
}, object);
export type HostActionNote = Static<typeof HostActionNote>;

export const HostActionEntry = Type.Object({
  id: Type.String({ pattern: '^act-[a-z0-9-]{8,60}$' }),
  action: Type.Union(HOST_MAINTENANCE_ACTIONS.map(action => Type.Literal(action))),
  at: Type.Integer({ minimum: 0 }),
  /** `accepted` is a restart that was started and has not been confirmed by the next start; `completed` is confirmed. */
  outcome: Type.Union([Type.Literal('accepted'), Type.Literal('completed'), Type.Literal('refused'), Type.Literal('failed')]),
  note: HostActionNote,
}, object);
export type HostActionEntry = Static<typeof HostActionEntry>;
export const HostActionHistory = Type.Object({ entries: Type.Array(HostActionEntry, { maxItems: HOST_ACTION_HISTORY_LIMIT }) }, object);
export type HostActionHistory = Static<typeof HostActionHistory>;

const withinTotal = (value: { total: number; used: number }) => value.used <= value.total;
export function isMachineStatus(value: unknown): value is MachineStatus {
  return Value.Check(MachineStatus, value) && withinTotal(value.memory) && (!value.swap || withinTotal(value.swap))
    && value.processes.every((process, index, all) => index === 0 || all[index - 1]!.rss >= process.rss);
}
export const isRestartRequest = (value: unknown): value is RestartRequest => Value.Check(RestartRequest, value);
export const isRestartAccepted = (value: unknown): value is RestartAccepted => Value.Check(RestartAccepted, value);
export const isEndProcessRequest = (value: unknown): value is EndProcessRequest => Value.Check(EndProcessRequest, value);
export const isEndProcessResult = (value: unknown): value is EndProcessResult => Value.Check(EndProcessResult, value);
export const isDiagnosticsBundle = (value: unknown): value is DiagnosticsBundle => Value.Check(DiagnosticsBundle, value);
export const isHostActionHistory = (value: unknown): value is HostActionHistory => Value.Check(HostActionHistory, value);
export const isHostMaintenanceRefusal = (value: unknown): value is HostMaintenanceRefusal => Value.Check(HostMaintenanceRefusal, value);

/** Machine figures and actions belong to the Host's owner. */
export function lowMemory(status: Pick<MachineStatus, 'memory'>): boolean {
  return status.memory.total > 0 && status.memory.free / status.memory.total < 0.1;
}
