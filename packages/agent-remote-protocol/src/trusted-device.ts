// A browser proof names one target, one connection and one scoped action.
import { Type, type Static } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';
import { ControllerVersion } from './controller-release.js';
import { HostProviderExecutableChange } from './host-providers.js';

const strict = { additionalProperties: false };
const id = Type.String({ minLength: 1, maxLength: 512, pattern: '^[^\\u0000-\\u001f\\u007f]+$' });
export const DeviceGrant = Type.Object({
  id, hostId: id, installationId: id, publicKey: Type.String({ pattern: '^B[A-Za-z0-9+/]{86}=$' }),
  createdAt: Type.Integer({ minimum: 0 }), scope: Type.Union([Type.Literal('provider-executable'), Type.Literal('controller-update')]),
}, strict);
export type DeviceGrant = Static<typeof DeviceGrant>;
export const isDeviceGrant = (value: unknown): value is DeviceGrant => Value.Check(DeviceGrant, value);

export const DeviceUpdate = Type.Object({
  version: ControllerVersion, operationId: Type.String({ pattern: '^[A-Za-z0-9_-]{8,128}$' }),
  revision: Type.String({ pattern: '^[a-f0-9]{40}$' }), sha256: Type.String({ pattern: '^[a-f0-9]{64}$' }),
}, strict);
export type DeviceUpdate = Static<typeof DeviceUpdate>;
export const isDeviceUpdate = (value: unknown): value is DeviceUpdate => Value.Check(DeviceUpdate, value);
export const DeviceOperation = Type.Object({
  version: Type.Union([Type.Literal('arc-device-v1'), Type.Literal('arc-device-v2')]), origin: id, namespace: id, subject: id, connectionId: id,
  grant: DeviceGrant, nonce: id, expiresAt: Type.Integer({ minimum: 0 }),
  action: Type.Union([Type.Literal('enroll'), HostProviderExecutableChange, DeviceUpdate]),
}, strict);
export type DeviceOperation = Static<typeof DeviceOperation>;
export const isDeviceOperation = (value: unknown): value is DeviceOperation => Value.Check(DeviceOperation, value)
  && (value.version === 'arc-device-v2' || value.grant.scope === 'provider-executable')
  && (value.action === 'enroll' || ('operationId' in value.action) === (value.grant.scope === 'controller-update'));
export function deviceMessage(op: DeviceOperation): string {
  const { grant, action } = op;
  return JSON.stringify([op.version, op.origin, op.namespace, op.subject, op.connectionId, grant.id, grant.hostId,
    grant.installationId, grant.publicKey, grant.createdAt, grant.scope, op.nonce, op.expiresAt,
    action === 'enroll' ? action : 'operationId' in action ? [action.version, action.operationId, action.revision, action.sha256] : [action.providerId, action.path, action.revision]]);
}
