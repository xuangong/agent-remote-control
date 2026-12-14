import { Type, type Static } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';
import { withFallback } from './tolerant-read.js';

const object = { additionalProperties: false } as const;
const label = Type.String({ minLength: 1, maxLength: 160, pattern: '^[^\\x00-\\x1f\\x7f]+$' });
export const HostDetectionStatus = withFallback(Type.Union([Type.Literal('found'), Type.Literal('not-found'), Type.Literal('unknown')]), 'unknown');
const tool = Type.Object({ id: label, name: label, status: HostDetectionStatus }, object);
/** Describes the Controller execution environment, not permissions or remote-control capabilities. */
export const HostEnvironment = Type.Object({
  detectedAt: Type.Integer({ minimum: 0 }),
  /** `version` is the full operating system version, as Node reports it; Controllers before it was added omit it. */
  os: Type.Object({ platform: label, name: label, arch: label, release: label, version: Type.Optional(label) }, object),
  /** The model name of the processor, as the operating system reports it. Omitted by Controllers before it was added. */
  cpuModel: Type.Optional(label),
  /** The Node.js version the Controller runs on, such as `v22.12.0`. Omitted by Controllers before it was added. */
  node: Type.Optional(label),
  wsl: Type.Union([Type.Boolean(), Type.Null()]),
  container: Type.Union([Type.Boolean(), Type.Null()]),
  shell: Type.Object({ name: Type.Optional(label), source: withFallback(Type.Union([Type.Literal('account'), Type.Literal('environment'), Type.Literal('unknown')]), 'unknown') }, object),
  shells: Type.Array(tool, { maxItems: 16 }),
  browsers: Type.Array(tool, { maxItems: 16 }),
  vscode: Type.Object({ status: HostDetectionStatus }, object),
}, object);
export type HostEnvironment = Static<typeof HostEnvironment>;
export type HostDetectionStatus = Static<typeof HostDetectionStatus>;
export function isHostEnvironment(value: unknown): value is HostEnvironment { return Value.Check(HostEnvironment, value); }
