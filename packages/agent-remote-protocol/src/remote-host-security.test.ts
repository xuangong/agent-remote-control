import { expect, it } from 'vitest';
import { decodeRemoteHostUplinkMessage } from './remote-host-uplink.js';

it('accepts an enrollment-only Host without advertising native providers', () => {
  const message = { uplinkVersion: 2, type: 'register', installationId: 'docker-enrollment', name: 'Docker Host', credentialRotation: true, providers: [] };
  expect(decodeRemoteHostUplinkMessage(JSON.stringify(message))).toEqual({ status: 'ok', value: message });
}, 10000);

it('accepts optional durable credential exchange while preserving legacy registration', () => {
  for (const message of [
    { type: 'register', installationId: 'i', name: 'Host', providers: [{ providerId: 'codex', displayName: 'Codex' }] },
    { type: 'register', installationId: 'i', name: 'Host', providers: [{ providerId: 'codex', displayName: 'Codex', promptEditing: true }] },
    { type: 'register', installationId: 'i', name: 'Host', providers: [{ providerId: 'codex', displayName: 'Codex' }], credentialRotation: true },
    { type: 'credential_issued', credential: 'durable-secret' }, { type: 'credential_saved' },
    { type: 'rpc_request', requestId: 'stop', method: 'POST', path: '/remote/stop', body: '{}' },
  ]) expect(decodeRemoteHostUplinkMessage(JSON.stringify({ uplinkVersion: 2, ...message })).status).toBe('ok');
  for (const message of [
    { type: 'credential_issued', credential: '' }, { type: 'credential_issued', credential: 'bad\nheader' },
    { type: 'credential_saved', credential: 'leaked' },
    { type: 'rpc_request', requestId: 'stop', method: 'GET', path: '/remote/stop' },
    { type: 'rpc_request', requestId: 'stop', method: 'POST', path: '/remote/stop', body: '{}', sessionId: 'other' },
  ]) expect(decodeRemoteHostUplinkMessage(JSON.stringify({ uplinkVersion: 2, ...message })).status).toBe('rejected');
});

it('accepts native session rename only as a host-scoped POST with a body', () => {
  const message = { uplinkVersion: 2, type: 'rpc_request', requestId: 'rename',
    method: 'POST', path: '/remote/session/rename',
    body: JSON.stringify({ providerId: 'codex', nativeSessionId: 'native', title: 'Renamed', operationId: 'rename-intent' }) };
  expect(decodeRemoteHostUplinkMessage(JSON.stringify(message))).toEqual({ status: 'ok', value: message });
  for (const change of [
    { method: 'GET' }, { body: undefined }, { sessionId: 'relay-session' },
    { path: '/remote/session/rename/extra' }, { path: '/remote/session/rename?extra=1' },
    { path: '/remote/session/delete' },
  ]) expect(decodeRemoteHostUplinkMessage(JSON.stringify({ ...message, ...change })).status).toBe('rejected');
}, 10000);

it('permits advertised Codex daemon control and only its exact GET/POST management route', () => {
  const register = { uplinkVersion: 2, type: 'register', installationId: 'host', name: 'Host',
    providers: [{ providerId: 'codex', displayName: 'Codex', daemonControl: true }] };
  expect(decodeRemoteHostUplinkMessage(JSON.stringify(register)).status).toBe('ok');
  const request = { uplinkVersion: 2, type: 'rpc_request', requestId: 'daemon', method: 'GET', path: '/remote/codex-daemon' };
  for (const input of [request, { ...request, method: 'POST', body: '{}' }]) {
    expect(decodeRemoteHostUplinkMessage(JSON.stringify(input)).status).toBe('ok');
  }
  for (const change of [{ method: 'POST' }, { body: '{}' }, { sessionId: 'session' },
    { path: '/remote/codex-daemon/stop' }, { path: '/remote/codex-daemon?command=stop' }]) {
    expect(decodeRemoteHostUplinkMessage(JSON.stringify({ ...request, ...change })).status).toBe('rejected');
  }
}, 10000);

it('carries the goals an adapter declares in a Host\'s registration, and refuses a declaration that is not one', () => {
  const register = (sessionGoals: unknown) => decodeRemoteHostUplinkMessage(JSON.stringify({ uplinkVersion: 2, type: 'register', installationId: 'host', name: 'Host',
    providers: [{ providerId: 'codex', displayName: 'Codex', sessionGoals }] })).status;
  expect(register({ native: true, origins: ['user', 'automatic'] })).toBe('ok');
  expect(register({ native: false, origins: [] })).toBe('rejected');
  // An origin a later Controller adds reads as automatic.
  expect(decodeRemoteHostUplinkMessage(JSON.stringify({ uplinkVersion: 2, type: 'register', installationId: 'host', name: 'Host',
    providers: [{ providerId: 'codex', displayName: 'Codex', sessionGoals: { native: true, origins: ['robot'] } }] }))).toMatchObject({ status: 'ok', value: { providers: [{ sessionGoals: { origins: ['automatic'] } }] } });
});

it('carries the read-only sessions an adapter declares, which a self-review needs, and refuses a declaration that is not one', () => {
  const register = (sessionAccess: unknown) => decodeRemoteHostUplinkMessage(JSON.stringify({ uplinkVersion: 2, type: 'register', installationId: 'host', name: 'Host',
    providers: [{ providerId: 'claude', displayName: 'Claude Code', sessionAccess }] })).status;
  expect(register({ readOnly: true })).toBe('ok');
  expect(register({ readOnly: false })).toBe('rejected');
  expect(register({ readOnly: true, write: true })).toBe('rejected');
});

it('carries a session\'s file read only as a session-scoped POST with a body (message-links L16)', () => {
  const message = { uplinkVersion: 2, type: 'rpc_request', requestId: 'read', method: 'POST', path: '/remote/file-read', sessionId: 'agent-1',
    body: JSON.stringify({ providerId: 'claude', nativeSessionId: 'native', message: '{}' }) };
  expect(decodeRemoteHostUplinkMessage(JSON.stringify(message))).toEqual({ status: 'ok', value: message });
  for (const change of [{ method: 'GET', body: undefined }, { body: undefined }, { sessionId: undefined }, { path: '/remote/file-read/extra' }])
    expect(decodeRemoteHostUplinkMessage(JSON.stringify({ ...message, ...change })).status).toBe('rejected');
});
