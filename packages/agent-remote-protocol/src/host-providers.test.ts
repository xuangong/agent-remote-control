import { expect, it } from 'vitest';
import { isHostProviderCandidates, isHostProviderChange, isHostProviderExecutableChange, isHostProviderRejection, isHostProviderSettings } from './host-providers.js';
import { decodeRemoteHostUplinkMessage } from './remote-host-uplink.js';
it('validates provider preferences and unique provider snapshots', () => {
  expect(isHostProviderChange({ refresh: true })).toBe(true);
  expect(isHostProviderChange({ providerId: 'codex', enabled: false, revision: 'r' })).toBe(true);
  expect(isHostProviderChange({ providerId: 'codex', enabled: false })).toBe(false);
  const entry = { providerId: 'codex', displayName: 'Codex', state: 'disabled' };
  expect(isHostProviderSettings({ revision: 'r', providers: [entry] })).toBe(true);
  expect(isHostProviderSettings({ revision: 'r', providers: [entry, entry] })).toBe(false);
  const frame = { uplinkVersion: 2, type: 'provider_snapshot', providers: [{ providerId: 'codex', displayName: 'Codex' }] };
  expect(decodeRemoteHostUplinkMessage(JSON.stringify(frame)).status).toBe('ok');
  expect(decodeRemoteHostUplinkMessage(JSON.stringify({ ...frame, providers: [...frame.providers, ...frame.providers] })).status).toBe('rejected');
});
it('accepts only host-scoped provider settings RPCs', () => {
  const frame = { uplinkVersion: 2, type: 'rpc_request', requestId: 'r', method: 'GET', path: '/remote/provider-settings' };
  expect(decodeRemoteHostUplinkMessage(JSON.stringify(frame)).status).toBe('ok');
  for (const invalid of [{ ...frame, sessionId: 'session' }, { ...frame, path: frame.path + '?x=y' }, { ...frame, method: 'POST' }]) {
    expect(decodeRemoteHostUplinkMessage(JSON.stringify(invalid)).status).toBe('rejected');
  }
});
it('accepts session references from Controllers that declare them, read with GET and changed with POST', () => {
  expect(decodeRemoteHostUplinkMessage(JSON.stringify({ uplinkVersion: 2, type: 'provider_snapshot', providers: [{ providerId: 'claude', displayName: 'Claude', sessionReferences: true }] })).status).toBe('ok');
  const read = { uplinkVersion: 2, type: 'rpc_request', requestId: 'r', method: 'GET', path: '/remote/session/refs?providerId=claude&nativeSessionId=a' };
  const change = { uplinkVersion: 2, type: 'rpc_request', requestId: 'r', method: 'POST', path: '/remote/session/refs', body: '{}' };
  for (const frame of [read, change]) expect(decodeRemoteHostUplinkMessage(JSON.stringify(frame)).status).toBe('ok');
  for (const invalid of [{ ...read, body: '{}' }, { ...change, body: undefined }, { ...read, path: '/remote/session/refsx' }, { ...read, sessionId: 'session' }]) {
    expect(decodeRemoteHostUplinkMessage(JSON.stringify(invalid)).status).toBe('rejected');
  }
});

it('accepts the Relay asking a Host which models a session\'s provider offers as a POST with a body, and refuses it as a read (the Host closes the connection on a frame the protocol does not allow)', () => {
  const frame = { uplinkVersion: 2, type: 'rpc_request', requestId: 'r', method: 'POST', path: '/remote/team/session-models', body: '{"providerId":"claude","nativeSessionId":"n"}' };
  expect(decodeRemoteHostUplinkMessage(JSON.stringify(frame)).status).toBe('ok');
  for (const invalid of [{ ...frame, method: 'GET', body: undefined }, { ...frame, body: undefined }, { ...frame, sessionId: 'session' }]) expect(decodeRemoteHostUplinkMessage(JSON.stringify(invalid)).status).toBe('rejected');
});

it('carries a specific reason, the executable in use and the chosen executable on a provider state, all additive', () => {
  const entry = { providerId: 'claude', displayName: 'Claude Code', state: 'unavailable', reason: 'Not on PATH (12 folders searched).',
    reasonCode: 'not_found', reasonData: { searched: 12 }, executable: { source: 'automatic' } };
  expect(isHostProviderSettings({ revision: 'r', providers: [entry] })).toBe(true);
  const enabled = { providerId: 'codex', displayName: 'Codex', state: 'enabled',
    executable: { source: 'setting', path: 'C:\\Users\\a\\codex.cmd', configuredPath: 'C:\\Users\\a\\codex.cmd', version: '0.148.0', restartRequired: true } };
  expect(isHostProviderSettings({ revision: 'r', providers: [enabled] })).toBe(true);
  for (const bad of [{ ...entry, reasonCode: 'made_up' }, { ...entry, reasonData: { env: 'x' } }, { ...entry, executable: { source: 'registry' } }, { ...entry, executable: { source: 'setting', extra: 1 } }]) {
    expect(isHostProviderSettings({ revision: 'r', providers: [bad] })).toBe(false);
  }
});

it('validates choosing, resetting and listing a provider executable', () => {
  expect(isHostProviderExecutableChange({ providerId: 'claude', path: '/usr/local/bin/claude', revision: 'r' })).toBe(true);
  expect(isHostProviderExecutableChange({ providerId: 'claude', path: null, revision: 'r' })).toBe(true);
  for (const bad of [{ providerId: 'claude', path: '', revision: 'r' }, { providerId: 'claude', path: '/x' }, { providerId: 'Claude', path: null, revision: 'r' }, { providerId: 'claude', path: 'x'.repeat(1025), revision: 'r' }]) {
    expect(isHostProviderExecutableChange(bad)).toBe(false);
  }
  const candidate = { path: '/opt/homebrew/bin/claude', source: 'known', version: '2.1.250', current: true };
  expect(isHostProviderCandidates({ providerId: 'claude', candidates: [candidate, { path: '/usr/bin/claude', source: 'path', reasonCode: 'version_too_old', reasonData: { found: '2.0.0', minimum: '2.1.247' } }] })).toBe(true);
  expect(isHostProviderCandidates({ providerId: 'claude', candidates: [{ ...candidate, env: 'x' }] })).toBe(false);
  expect(isHostProviderCandidates({ providerId: 'claude', candidates: Array.from({ length: 33 }, () => candidate) })).toBe(false);
  expect(isHostProviderRejection({ error: 'Too old.', code: 'version_too_old', data: { found: '2.0.0', minimum: '2.1.247' } })).toBe(true);
  expect(isHostProviderRejection({ error: 'x', code: 'nope' })).toBe(false);
});

it('accepts the executable route as a read with a provider query and as a change with a body, and the capability on register', () => {
  const read = { uplinkVersion: 2, type: 'rpc_request', requestId: 'r', method: 'GET', path: '/remote/provider-executable?providerId=claude' };
  const change = { uplinkVersion: 2, type: 'rpc_request', requestId: 'r', method: 'POST', path: '/remote/provider-executable', body: '{}' };
  for (const frame of [read, change]) expect(decodeRemoteHostUplinkMessage(JSON.stringify(frame)).status).toBe('ok');
  for (const invalid of [{ ...read, body: '{}' }, { ...change, body: undefined }, { ...read, path: '/remote/provider-executablex' }, { ...read, sessionId: 's' }]) {
    expect(decodeRemoteHostUplinkMessage(JSON.stringify(invalid)).status).toBe('rejected');
  }
  const register = { uplinkVersion: 2, type: 'register', installationId: 'i', name: 'n', providers: [], providerManagement: true, providerExecutables: true };
  expect(decodeRemoteHostUplinkMessage(JSON.stringify(register)).status).toBe('ok');
  expect(decodeRemoteHostUplinkMessage(JSON.stringify({ ...register, providerExecutables: false })).status).toBe('rejected');
});

it('limits device redemption to a Host POST with a body', () => {
  const frame = { uplinkVersion: 2, type: 'rpc_request', requestId: 'r', method: 'POST', path: '/remote/trusted-device', body: '{}' };
  expect(decodeRemoteHostUplinkMessage(JSON.stringify(frame)).status).toBe('ok');
  for (const invalid of [{ ...frame, sessionId: 'session' }, { ...frame, path: frame.path + '?x=y' }, { ...frame, method: 'GET' }, { ...frame, body: undefined }]) {
    expect(decodeRemoteHostUplinkMessage(JSON.stringify(invalid)).status).toBe('rejected');
  }
});
