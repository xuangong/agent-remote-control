import { Type, type Static } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';

/**
 * Host maintenance: five fixed actions an owner can ask of a Host, by name. There is no command, argument or shell in any of them.
 *
 * Contract:
 * - Wire: `GET /remote/maintenance/status`, `GET /remote/maintenance/history`, `POST /remote/maintenance/restart|end-process|end-program|diagnostics`, each forwarded
 *   by the Relay as `/v1/remote/hosts/<id>/maintenance/<action>` to a Controller that declared the `maintenance` capability.
 * - Every schema is closed (`additionalProperties: false`): a record carries the listed fields and nothing else, so no content, secret or environment
 *   value can ride in a status, a history entry or a bundle manifest.
 * - A refusal is an HTTP 4xx whose body is `HostMaintenanceRefusal`; its `code` is one of `HOST_MAINTENANCE_REFUSALS`.
 */
const object = { additionalProperties: false } as const;
const bytes = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const text = (max: number) => Type.String({ minLength: 1, maxLength: max });

export const HOST_MAINTENANCE_ACTIONS = ['status', 'restart', 'end_process', 'end_program', 'diagnostics'] as const;
export type HostMaintenanceAction = (typeof HOST_MAINTENANCE_ACTIONS)[number];
/** The most processes one machine status lists. */
export const MACHINE_STATUS_PROCESS_LIMIT = 24;
/** The most programs a status lists. */
export const MACHINE_STATUS_PROGRAM_LIMIT = 20;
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
  /** The share of the whole machine's processing this process and what runs under it used, 0 to 1: the unit of the machine's `cpu.usage`, so rows add up to it. */
  cpu: Type.Number({ minimum: 0, maximum: 1 }),
  ageMs: Type.Optional(bytes),
  /** A native process this Controller started and still tracks, so `end-process` accepts it. */
  endable: Type.Boolean(),
}, object);
export type MachineProcess = Static<typeof MachineProcess>;

/** The most points a machine history holds: two minutes at the sampling interval. */
export const MACHINE_HISTORY_POINTS = 60;
/** How often a watched Controller samples the machine. */
export const MACHINE_SAMPLE_INTERVAL_MS = 2000;
const share = Type.Union([Type.Number({ minimum: 0, maximum: 1 }), Type.Null()]);
/**
 * How the machine has been changing, for a page that watches: aligned arrays over the sample times, oldest first. `null` is a sample that failed or a row that was not there, a gap and
 * never a zero. A row's key is `controller`, `others` or `p<pid>` of a session process (see `machineRowKey`).
 */
export const MachineHistory = Type.Object({
  intervalMs: Type.Integer({ minimum: 1, maximum: 60_000 }),
  at: Type.Array(Type.Integer({ minimum: 0 }), { maxItems: MACHINE_HISTORY_POINTS }),
  cpu: Type.Array(share, { maxItems: MACHINE_HISTORY_POINTS }),
  /** Memory in use, in bytes. */
  memory: Type.Array(Type.Union([bytes, Type.Null()]), { maxItems: MACHINE_HISTORY_POINTS }),
  rows: Type.Record(Type.String({ pattern: '^(controller|others|p[0-9]{1,8}|a[0-9a-f]{8})$' }), Type.Array(share, { maxItems: MACHINE_HISTORY_POINTS }), { maxProperties: MACHINE_STATUS_PROCESS_LIMIT + MACHINE_STATUS_PROGRAM_LIMIT + 2 }),
}, object);
export type MachineHistory = Static<typeof MachineHistory>;
/** The key of a process row in `MachineHistory.rows`. */
export const machineRowKey = (process: Pick<MachineProcess, 'kind' | 'pid'>): string => process.kind === 'controller' ? 'controller' : `p${process.pid}`;

/** A program the machine runs: every process of it as one row, by name only, with how many processes that is. */
export const MachineProgram = Type.Object({
  key: Type.String({ pattern: '^a[0-9a-f]{8}$' }),
  name: text(120),
  count: Type.Integer({ minimum: 1 }),
  /** `helper` runs under this Controller; `other` is anything else on the machine. */
  relation: Type.Union([Type.Literal('helper'), Type.Literal('other')]),
  rss: bytes,
  cpu: Type.Number({ minimum: 0, maximum: 1 }),
  /** `end-program` would accept this group: none of its processes is protected, the Controller's or another user's. Absent from a Controller that cannot end programs. */
  endable: Type.Optional(Type.Boolean()),
  /** Ending this program may cut the owner's own connection to the computer (a VPN or remote-access program). */
  warns: Type.Optional(Type.Literal('connection')),
}, object);
export type MachineProgram = Static<typeof MachineProgram>;
export const NATIVE_PROCESS_KINDS = ['session', 'one_shot', 'server', 'helper'] as const;
export const NATIVE_RELEASE_REASONS = ['idle', 'budget', 'pressure', 'one_shot', 'reconciled', 'restart'] as const;
export const MEMORY_PRESSURE_REASONS = ['available', 'swap', 'compressor'] as const;
const tally = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
/**
 * The native processes a Controller keeps (`resident`): `resident` session runtimes of `cap` (from the Host's memory or the owner's choice; absent while there is no budget), the
 * memory pressure it reads, whether it holds new starts, the processes it registered by kind, how many runtimes it released by reason since it started, and the first 64 processes
 * themselves (pid, kind, purpose in a few words, provider, age). No command line, path or environment.
 */
export const MachineResident = Type.Object({
  cap: Type.Optional(Type.Integer({ minimum: 1, maximum: 4096 })),
  resident: tally,
  pressure: Type.Array(Type.Union(MEMORY_PRESSURE_REASONS.map(value => Type.Literal(value))), { maxItems: MEMORY_PRESSURE_REASONS.length }),
  hold: Type.Boolean(),
  kinds: Type.Object(Object.fromEntries(NATIVE_PROCESS_KINDS.map(kind => [kind, tally])) as Record<(typeof NATIVE_PROCESS_KINDS)[number], typeof tally>, object),
  releases: Type.Object(Object.fromEntries(NATIVE_RELEASE_REASONS.map(reason => [reason, tally])) as Record<(typeof NATIVE_RELEASE_REASONS)[number], typeof tally>, object),
  processes: Type.Array(Type.Object({ pid: Type.Integer({ minimum: 1 }), kind: Type.Union(NATIVE_PROCESS_KINDS.map(value => Type.Literal(value))), purpose: Type.String({ maxLength: 80 }),
    providerId: Type.Optional(Type.String({ maxLength: 40 })), ageMs: tally }, object), { maxItems: 64 }),
}, object);
export type MachineResident = Static<typeof MachineResident>;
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
  /** The whole machine's processing now, 0 to 1. `current` is measured over a short interval; `average` is the operating system's own running average, for a platform that cannot sample. */
  cpu: Type.Object({ usage: Type.Number({ minimum: 0, maximum: 1 }), basis: Type.Union([Type.Literal('current'), Type.Literal('average')]) }, object),
  /** The Controller (with its helpers) and each native CLI session it runs, largest resident memory first; at most `MACHINE_STATUS_PROCESS_LIMIT`. */
  processes: Type.Array(MachineProcess, { maxItems: MACHINE_STATUS_PROCESS_LIMIT }),
  /** Sessions the Controller runs beyond the listed ones; their figures are part of `others`. */
  more: Type.Integer({ minimum: 0, maximum: 4096 }),
  /** Programs, by name only: the helpers of this Controller and the busiest and largest of everything else. Only the Host's owner reads a status, and only owners see these names. */
  programs: Type.Array(MachineProgram, { maxItems: MACHINE_STATUS_PROGRAM_LIMIT }),
  /** Program groups beyond the listed ones; their figures are part of `others`. */
  morePrograms: Type.Integer({ minimum: 0 }),
  /** Everything else: what the machine uses beyond the listed rows and programs, with no name or command, so rows, programs and this add up to `memory.used` and `cpu.usage`. */
  others: Type.Object({ rss: bytes, cpu: Type.Number({ minimum: 0, maximum: 1 }) }, object),
  /** Present when the read asked to watch: the recent past of the figures above. */
  history: Type.Optional(MachineHistory),
  /** Sessions the Controller keeps ready ahead of the person: `warm` of `limit` (the owner's choice for this Host; `enabled` is false when it is turned off), those starting now, and those it gave up on after repeated failures. */
  warm: Type.Optional(Type.Object({ enabled: Type.Boolean(), limit: Type.Integer({ minimum: 0, maximum: 64 }), warm: Type.Integer({ minimum: 0, maximum: 64 }), starting: Type.Integer({ minimum: 0, maximum: 64 }), capped: Type.Integer({ minimum: 0, maximum: 64 }) }, object)),
  /** The native processes the Controller keeps: resident runtimes of `cap` (absent while there is no budget), memory pressure, processes by kind, releases by reason since it started, and the processes themselves. */
  resident: Type.Optional(MachineResident),
}, object);
export type MachineStatus = Static<typeof MachineStatus>;

export const HOST_MAINTENANCE_REFUSALS = ['unsupervised', 'restart_pending', 'process_not_owned', 'session_not_running', 'invalid_target', 'bundle_too_large', 'process_survived',
  'program_not_found', 'program_protected', 'program_controller', 'program_other_user'] as const;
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

/** A program group as the status lists it (`MachineProgram.key`); never a pid, a name or a path. */
export const EndProgramRequest = Type.Object({ group: Type.String({ pattern: '^a[0-9a-f]{8}$' }) }, object);
export type EndProgramRequest = Static<typeof EndProgramRequest>;
const count = Type.Integer({ minimum: 0, maximum: 100_000 });
/** What ending a program did, process by process: `stopped` ended on the polite signal, `forced` needed the forced one, `gone` was no longer that process when checked, `refused` could not be signalled (another user's, or not permitted), `survived` outlived the forced signal. */
export const EndProgramResult = Type.Object({ name: text(120), processes: count, stopped: count, forced: count, gone: count, refused: count, survived: count }, object);
export type EndProgramResult = Static<typeof EndProgramResult>;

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
  'end_invalid_target', 'end_survived', 'end_done', 'program_ended', 'program_not_found', 'program_protected', 'program_controller', 'program_other_user', 'diagnostics_built', 'diagnostics_failed'] as const;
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
  /** The program's name, for an action on a program: the name alone, never a command line. */
  program: Type.Optional(text(120)),
  /** Processes of the program: all, ended on the polite signal, ended by force, no longer there, not permitted, still running. */
  count: Type.Optional(count), stopped: Type.Optional(count), forced: Type.Optional(count), gone: Type.Optional(count), refused: Type.Optional(count), survived: Type.Optional(count),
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

/** The rows and the remainder add up to the meters: memory exactly (the remainder is zero when the rows alone exceed it, as shared pages count in each), CPU within rounding. */
function rowsAddUp(status: MachineStatus): boolean {
  const listed = [...status.processes, ...status.programs].reduce((sum, row) => ({ rss: sum.rss + row.rss, cpu: sum.cpu + row.cpu }), { rss: 0, cpu: 0 });
  return status.others.rss === Math.max(0, status.memory.used - listed.rss) && Math.abs(Math.max(0, status.cpu.usage - listed.cpu) - status.others.cpu) < 0.005;
}
function historyAligned(history: MachineHistory | undefined): boolean {
  return !history || [history.cpu, history.memory, ...Object.values(history.rows)].every(series => series.length === history.at.length) && history.at.every((at, index, all) => index === 0 || all[index - 1]! < at);
}
const withinTotal = (value: { total: number; used: number }) => value.used <= value.total;
export function isMachineStatus(value: unknown): value is MachineStatus {
  return Value.Check(MachineStatus, value) && withinTotal(value.memory) && (!value.swap || withinTotal(value.swap))
    && value.processes.every((process, index, all) => index === 0 || all[index - 1]!.rss >= process.rss) && rowsAddUp(value) && historyAligned(value.history);
}
export const isRestartRequest = (value: unknown): value is RestartRequest => Value.Check(RestartRequest, value);
export const isRestartAccepted = (value: unknown): value is RestartAccepted => Value.Check(RestartAccepted, value);
export const isEndProcessRequest = (value: unknown): value is EndProcessRequest => Value.Check(EndProcessRequest, value);
export const isEndProcessResult = (value: unknown): value is EndProcessResult => Value.Check(EndProcessResult, value);
export const isEndProgramRequest = (value: unknown): value is EndProgramRequest => Value.Check(EndProgramRequest, value);
export const isEndProgramResult = (value: unknown): value is EndProgramResult => Value.Check(EndProgramResult, value) && value.stopped + value.forced + value.gone + value.refused + value.survived === value.processes;
export const isDiagnosticsBundle = (value: unknown): value is DiagnosticsBundle => Value.Check(DiagnosticsBundle, value);
export const isHostActionHistory = (value: unknown): value is HostActionHistory => Value.Check(HostActionHistory, value);
export const isHostMaintenanceRefusal = (value: unknown): value is HostMaintenanceRefusal => Value.Check(HostMaintenanceRefusal, value);

/**
 * The machine is loaded beyond what its cores can run, and has been for a while: both the 5-minute and the 15-minute load average are
 * above the core count. A figure the platform does not give (Windows has no load average) is never heavy load.
 */
export function heavyLoad(status: Pick<MachineStatus, 'cpus' | 'load'>): boolean {
  return status.load !== undefined && status.load[1] > status.cpus && status.load[2] > status.cpus;
}

/** Machine figures and actions belong to the Host's owner. */
export function lowMemory(status: Pick<MachineStatus, 'memory'>): boolean {
  return status.memory.total > 0 && status.memory.free / status.memory.total < 0.1;
}
