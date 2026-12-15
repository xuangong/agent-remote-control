import { Type, type Static } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';
const object = { additionalProperties: false } as const;
const providerId = Type.String({ minLength: 1, maxLength: 64, pattern: '^[a-z][a-z0-9-]*$' });
/** Why a provider is unavailable, or why a chosen executable was refused; the code is stable, the Host's `reason` text is for people. */
export const HostProviderReasonCode = Type.Union(['not_found', 'shim_entry_missing', 'version_too_old', 'version_check_failed', 'codex_daemon', 'not_absolute', 'not_a_file', 'runtime_preparing', 'runtime_failed']
  .map(code => Type.Literal(code)));
export type HostProviderReasonCode = Static<typeof HostProviderReasonCode>;
/** Facts that fill in a reason in the person's language; never a command line, an environment value or program output. */
export const HostProviderReasonData = Type.Object({
  searched: Type.Optional(Type.Integer({ minimum: 0, maximum: 4096 })),
  found: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
  minimum: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
  timeoutSeconds: Type.Optional(Type.Integer({ minimum: 1, maximum: 600 })),
  exitCode: Type.Optional(Type.Integer({ minimum: -1, maximum: 65535 })),
}, object);
export type HostProviderReasonData = Static<typeof HostProviderReasonData>;
/** Which executable a provider runs: the website's choice, an `AGENT_HOST_*` variable, or the first one found on PATH. */
export const HostProviderExecutable = Type.Object({
  source: Type.Union([Type.Literal('setting'), Type.Literal('environment'), Type.Literal('automatic')]),
  path: Type.Optional(Type.String({ minLength: 1, maxLength: 1024 })),
  configuredPath: Type.Optional(Type.String({ minLength: 1, maxLength: 1024 })),
  version: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
  /** Sent by Controllers before the executable choice applied without a restart; current ones never set it and the page ignores it. */
  restartRequired: Type.Optional(Type.Literal(true)),
}, object);
export type HostProviderExecutable = Static<typeof HostProviderExecutable>;
export const HostProviderState = Type.Object({
  providerId, displayName: Type.String({ minLength: 1, maxLength: 128 }),
  state: Type.Union([Type.Literal('enabled'), Type.Literal('disabled'), Type.Literal('unavailable')]),
  reason: Type.Optional(Type.String({ minLength: 1, maxLength: 2048 })),
  reasonCode: Type.Optional(HostProviderReasonCode), reasonData: Type.Optional(HostProviderReasonData),
  executable: Type.Optional(HostProviderExecutable),
}, object);
export type HostProviderState = Static<typeof HostProviderState>;
export const HostProviderSettings = Type.Object({ revision: Type.String({ minLength: 1, maxLength: 128 }), providers: Type.Array(HostProviderState, { maxItems: 64 }) }, object);
export type HostProviderSettings = Static<typeof HostProviderSettings>;
export const HostProviderChange = Type.Union([
  Type.Object({ refresh: Type.Literal(true) }, object),
  Type.Object({ providerId, enabled: Type.Boolean(), revision: Type.String({ minLength: 1, maxLength: 128 }) }, object),
]);
export type HostProviderChange = Static<typeof HostProviderChange>;
export const isHostProviderSettings = (value: unknown): value is HostProviderSettings => Value.Check(HostProviderSettings, value)
  && new Set(value.providers.map(item => item.providerId)).size === value.providers.length;
export const isHostProviderChange = (value: unknown): value is HostProviderChange => Value.Check(HostProviderChange, value);
/** Choosing the executable a provider runs; `null` goes back to automatic. */
export const HostProviderExecutableChange = Type.Object({ providerId, path: Type.Union([Type.String({ minLength: 1, maxLength: 1024 }), Type.Null()]), revision: Type.String({ minLength: 1, maxLength: 128 }) }, object);
export type HostProviderExecutableChange = Static<typeof HostProviderExecutableChange>;
export const HostProviderCandidate = Type.Object({
  path: Type.String({ minLength: 1, maxLength: 1024 }), source: Type.Union([Type.Literal('path'), Type.Literal('known')]),
  version: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })), current: Type.Optional(Type.Literal(true)),
  reasonCode: Type.Optional(HostProviderReasonCode), reasonData: Type.Optional(HostProviderReasonData),
}, object);
export type HostProviderCandidate = Static<typeof HostProviderCandidate>;
export const HostProviderCandidates = Type.Object({ providerId, candidates: Type.Array(HostProviderCandidate, { maxItems: 32 }) }, object);
export type HostProviderCandidates = Static<typeof HostProviderCandidates>;
/** A chosen executable the Host refused; the saved choice is unchanged. */
export const HostProviderRejection = Type.Object({ error: Type.String({ minLength: 1, maxLength: 2048 }), code: HostProviderReasonCode, data: Type.Optional(HostProviderReasonData) }, object);
export type HostProviderRejection = Static<typeof HostProviderRejection>;
export const isHostProviderExecutableChange = (value: unknown): value is HostProviderExecutableChange => Value.Check(HostProviderExecutableChange, value);
export const isHostProviderCandidates = (value: unknown): value is HostProviderCandidates => Value.Check(HostProviderCandidates, value);
export const isHostProviderRejection = (value: unknown): value is HostProviderRejection => Value.Check(HostProviderRejection, value);
