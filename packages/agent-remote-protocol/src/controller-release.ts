import { Type, type Static } from '@sinclair/typebox';
import { PROTOCOL_VERSION } from './version.js';
import { Value } from '@sinclair/typebox/value';
const object = { additionalProperties: false } as const;
export const CONTROLLER_REPOSITORY = 'xuangong/agent-remote-control';
export const ControllerVersion = Type.String({ maxLength: 48, pattern: '^(0|[1-9][0-9]{0,8})\\.(0|[1-9][0-9]{0,8})\\.(0|[1-9][0-9]{0,8})$' });
export const ControllerIdentity = Type.Object({
  version: ControllerVersion, revision: Type.String({ pattern: '^[a-f0-9]{40}$' }),
  platform: Type.String({ maxLength: 32 }), arch: Type.String({ maxLength: 32 }), nodeMajor: Type.Integer({ minimum: 22, maximum: 100 }),
  remoteUpdate: Type.Boolean(),
}, object);
export type ControllerIdentity = Static<typeof ControllerIdentity>;
export const ControllerRelease = Type.Object({
  protocolVersion: Type.String({ minLength: 1, maxLength: 48 }),
  version: ControllerVersion, revision: Type.String({ pattern: '^[a-f0-9]{40}$' }), sha256: Type.String({ pattern: '^[a-f0-9]{64}$' }),
  asset: Type.String({ maxLength: 150 }), nodeMajor: Type.Integer({ minimum: 22, maximum: 100 }),
  platforms: Type.Array(Type.String({ pattern: '^(darwin|linux|win32)-(arm64|x64)$' }), { minItems: 1, maxItems: 6, uniqueItems: true }),
}, object);
export type ControllerRelease = Static<typeof ControllerRelease>;
export function isControllerRelease(value: unknown): value is ControllerRelease {
  return Value.Check(ControllerRelease, value) && value.asset === `orchardworks-agent-remote-controller-${value.version}.tgz`;
}
export const isControllerIdentity = (value: unknown): value is ControllerIdentity => Value.Check(ControllerIdentity, value);
export const isControllerVersion = (value: unknown): value is string => Value.Check(ControllerVersion, value);
export function compareControllerVersions(a: string, b: string): number {
  if (!isControllerVersion(a) || !isControllerVersion(b)) throw new Error('Invalid Controller version.');
  const left = a.split('.').map(Number), right = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (left[i] !== right[i]) return left[i]! > right[i]! ? 1 : -1;
  return 0;
}
export function releaseCoversHost(release: ControllerRelease, host: Pick<ControllerIdentity, 'platform' | 'arch' | 'nodeMajor'>): boolean {
  // Installation compatibility is independent of the running session protocol.
  return host.nodeMajor >= release.nodeMajor && release.platforms.includes(`${host.platform}-${host.arch}`);
}
// Controllers through 0.2.30 require a protocol 1.5 release even for their updater.
// The bridge retains that runtime and removes the updater's protocol equality gate.
const LEGACY_UPDATER_LAST_VERSION = '0.2.30';
const LEGACY_UPDATER_BRIDGE_VERSION = '0.2.32';
type UpdateHost = Pick<ControllerIdentity, 'version' | 'platform' | 'arch' | 'nodeMajor'>;
function hasLegacyUpdater(host: Pick<ControllerIdentity, 'version'>): boolean {
  return compareControllerVersions(host.version, '0.2.0') >= 0
    && compareControllerVersions(host.version, LEGACY_UPDATER_LAST_VERSION) <= 0;
}
export function controllerUpgradeBridgeVersion(release: ControllerRelease, host: Pick<ControllerIdentity, 'version'>): string | undefined {
  if (hasLegacyUpdater(host) && release.protocolVersion !== '1.5.0') return LEGACY_UPDATER_BRIDGE_VERSION;
  // 0.2.31 shipped the same updater restriction with session protocol 1.6.
  if (host.version === '0.2.31' && release.protocolVersion !== '1.6.0') return '0.2.33';
  return undefined;
}
export function controllerUpdateTarget(release: ControllerRelease, host: UpdateHost, bridge?: ControllerRelease | readonly ControllerRelease[] | null): ControllerRelease | null {
  if (!releaseCoversHost(release, host)) return null;
  // A staged rollout may publish only the bridge. Its old runtime is intentional;
  // Controller 0.2.31 cannot install it because its updater requires protocol 1.6.
  if (release.version === LEGACY_UPDATER_BRIDGE_VERSION && release.protocolVersion === '1.5.0') {
    return hasLegacyUpdater(host) || host.version === LEGACY_UPDATER_BRIDGE_VERSION ? release : null;
  }
  // The Relay must understand the final runtime. A bridge only repairs the updater
  // over the independent Host management uplink; it does not serve new session views.
  if (release.protocolVersion !== PROTOCOL_VERSION) return null;
  const bridgeVersion = controllerUpgradeBridgeVersion(release, host);
  if (!bridgeVersion) return release;
  const candidate = (Array.isArray(bridge) ? bridge : bridge ? [bridge] : []).find(item => item.version === bridgeVersion);
  const bridgeProtocol = bridgeVersion === LEGACY_UPDATER_BRIDGE_VERSION ? '1.5.0' : '1.6.0';
  return candidate?.protocolVersion === bridgeProtocol
    && compareControllerVersions(candidate.version, release.version) < 0 && releaseCoversHost(candidate, host) ? candidate : null;
}
export interface ControllerReleaseDiscovery {
  release: ControllerRelease | null;
  bridgeRelease?: ControllerRelease;
  bridgeReleases?: ControllerRelease[];
  bridgeError?: string;
}
// An immediate POST refusal only. A status snapshot cannot certify non-dispatch.
export const OWNER_KEY_REQUIRED = 'Owner key missing, invalid or changed. Restore the reviewed public file and restart before updating.';
export const ControllerUpdateRefusal = Type.Object({
  code: Type.Literal('owner_key_required'), dispatched: Type.Literal(false), error: Type.Literal(OWNER_KEY_REQUIRED),
  operationId: Type.String({ pattern: '^[A-Za-z0-9_-]{8,128}$' }), version: ControllerVersion,
}, object);
export type ControllerUpdateRefusal = Static<typeof ControllerUpdateRefusal>;
export const isControllerUpdateRefusal = (value: unknown): value is ControllerUpdateRefusal => Value.Check(ControllerUpdateRefusal, value);

export type ControllerUpdatePhase = 'idle' | 'downloading' | 'waiting' | 'restarting' | 'succeeded' | 'failed';
export interface ControllerUpdateStatus { phase: ControllerUpdatePhase; version?: string; operationId?: string; message?: string; updatedAt: number;
  /** After a failure: how many attempts at this version failed in a row, and the time (ms) before which a retry answers with the failure. */
  failures?: number; retryAfter?: number }
