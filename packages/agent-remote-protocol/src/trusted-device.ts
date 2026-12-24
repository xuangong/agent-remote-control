// A browser proof names one target, one connection and one executable selection.
import { Type, type Static } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';
import { HostProviderExecutableChange } from './host-providers.js';

const strict = { additionalProperties: false };
const id = Type.String({ minLength: 1, maxLength: 512, pattern: '^[^\\u0000-\\u001f\\u007f]+$' });
export const DeviceGrant = Type.Object({
  id, hostId: id, installationId: id, publicKey: Type.String({ pattern: '^B[A-Za-z0-9+/]{86}=$' }),
  createdAt: Type.Integer({ minimum: 0 }), scope: Type.Literal('provider-executable'),
}, strict);
export type DeviceGrant = Static<typeof DeviceGrant>;
export const isDeviceGrant = (value: unknown): value is DeviceGrant => Value.Check(DeviceGrant, value);

export const DeviceOperation = Type.Object({
  version: Type.Literal('arc-device-v1'), origin: id, namespace: id, subject: id, connectionId: id,
  grant: DeviceGrant, nonce: id, expiresAt: Type.Integer({ minimum: 0 }),
  action: Type.Union([Type.Literal('enroll'), HostProviderExecutableChange]),
}, strict);
export type DeviceOperation = Static<typeof DeviceOperation>;
export const isDeviceOperation = (value: unknown): value is DeviceOperation => Value.Check(DeviceOperation, value);
export function deviceMessage(op: DeviceOperation): string {
  const { grant, action } = op;
  return JSON.stringify([op.version, op.origin, op.namespace, op.subject, op.connectionId, grant.id, grant.hostId,
    grant.installationId, grant.publicKey, grant.createdAt, grant.scope, op.nonce, op.expiresAt,
    action === 'enroll' ? action : [action.providerId, action.path, action.revision]]);
}
