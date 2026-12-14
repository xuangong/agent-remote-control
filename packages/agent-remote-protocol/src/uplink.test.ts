import { describe, expect, it } from 'vitest';
import * as protocol from './index.js';

describe('Agent Remote uplink codecs', () => {
  it('allows only Host-level VS Code status and explicit start/stop mutations', () => {
    const request = { uplinkVersion: 2, type: 'rpc_request', requestId: 'vscode', method: 'GET', path: '/remote/vscode-tunnel' } as const;
    for (const valid of [request, ...['start', 'stop'].map(action => ({ ...request, method: 'POST' as const, path: `${request.path}/${action}`, body: '{}' }))]) {
      expect(protocol.decodeRemoteHostUplinkMessage(JSON.stringify(valid))).toEqual({ status: 'ok', value: valid });
      expect(protocol.encodeRemoteHostUplinkMessage(valid).status).toBe('ok');
    }
    for (const invalid of [
      { ...request, body: '{}' }, { ...request, sessionId: 'session' }, { ...request, method: 'POST', body: '{}' },
      { ...request, path: `${request.path}/start` }, { ...request, path: `${request.path}/stop/extra`, method: 'POST', body: '{}' },
      { ...request, path: `${request.path}/exec`, method: 'POST', body: '{}' },
    ]) expect(protocol.decodeRemoteHostUplinkMessage(JSON.stringify(invalid)).status).toBe('rejected');
  });

  it('accepts a v2 Host registration and a target-bound stream', () => {
    const registration = {
      uplinkVersion: 2,
      type: 'register',
      installationId: 'installation-one',
      name: 'Desk DSH',
      providerId: 'dsh',
    } as const;
    const opened = {
      uplinkVersion: 2,
      type: 'stream_open',
      streamId: 'browser-one',
      sessionId: 'remote-session-one',
    } as const;

    expect(protocol.encodeRemoteHostUplinkMessage).toBeTypeOf('function');
    expect(protocol.decodeRemoteHostUplinkMessage(JSON.stringify(registration)))
      .toEqual({ status: 'ok', value: registration });
    expect(protocol.decodeRemoteHostUplinkMessage(JSON.stringify(opened)))
      .toEqual({ status: 'ok', value: opened });
  });

  it('accepts unique provider descriptors and rejects duplicate providers', () => {
    const registration = { uplinkVersion: 2, type: 'register', installationId: 'machine', name: 'Machine', providers: [
      { providerId: 'codex', displayName: 'Codex' }, { providerId: 'example', displayName: 'Example' },
    ] } as const;
    expect(protocol.decodeRemoteHostUplinkMessage(JSON.stringify(registration))).toEqual({ status: 'ok', value: registration });
    expect(protocol.decodeRemoteHostUplinkMessage(JSON.stringify({ ...registration, providers: [registration.providers[0], registration.providers[0]] })).status).toBe('rejected');
    expect(protocol.decodeRemoteHostUplinkMessage(JSON.stringify({ ...registration, providerId: 'dsh' })).status).toBe('rejected');
  });

  it('requires a Remote Session target for Host provider requests', () => {
    const request = {
      uplinkVersion: 2,
      type: 'rpc_request',
      requestId: 'providers-one',
      method: 'GET',
      path: '/v1/providers?protocolVersion=1.8.0',
      sessionId: 'remote-session-one',
    } as const;

    expect(protocol.decodeRemoteHostUplinkMessage(JSON.stringify(request)))
      .toEqual({ status: 'ok', value: request });
    expect(protocol.decodeRemoteHostUplinkMessage(JSON.stringify({ ...request, sessionId: undefined })).status)
      .toBe('rejected');
  });

  it('accepts a target-free catalog query while retaining strict Host route validation', () => {
    const request = {
      uplinkVersion: 2,
      type: 'rpc_request',
      requestId: 'catalog-one',
      method: 'GET',
      path: '/remote/catalog?limit=30',
    } as const;

    expect(protocol.decodeRemoteHostUplinkMessage(JSON.stringify(request)))
      .toEqual({ status: 'ok', value: request });
  });

  it('accepts the host status read, with or without the summary, and nothing else after it', () => {
    const request = { uplinkVersion: 2, type: 'rpc_request', requestId: 'status', method: 'GET', path: '/remote/host-status' } as const;
    for (const path of ['/remote/host-status', '/remote/host-status?summary=1']) expect(protocol.decodeRemoteHostUplinkMessage(JSON.stringify({ ...request, path })).status).toBe('ok');
    for (const invalid of [{ ...request, path: '/remote/host-status?summary=1&x=1' }, { ...request, path: '/remote/host-status?other=1' }, { ...request, path: '/remote/host-statusx' },
      { ...request, path: '/remote/host-status?summary=1', method: 'POST', body: '{}' }]) expect(protocol.decodeRemoteHostUplinkMessage(JSON.stringify(invalid)).status).toBe('rejected');
  });

  it('accepts workspace folder browsing only as a target-free read', () => {
    const request = { uplinkVersion: 2, type: 'rpc_request', requestId: 'folders', method: 'GET',
      path: '/remote/workspace-folders?providerId=codex&path=%2FUsers%2Fworkspace&hidden=1&offset=100' } as const;
    expect(protocol.decodeRemoteHostUplinkMessage(JSON.stringify(request))).toEqual({ status: 'ok', value: request });
    expect(protocol.encodeRemoteHostUplinkMessage(request)).toEqual({ status: 'ok', json: JSON.stringify(request) });
    for (const invalid of [
      { ...request, method: 'POST', body: '{}' }, { ...request, body: '{}' },
      { ...request, sessionId: 'session' }, { ...request, path: '/remote/workspace-folders/delete' },
    ]) expect(protocol.decodeRemoteHostUplinkMessage(JSON.stringify(invalid)).status).toBe('rejected');
  });

  it('accepts the folder repository check only as a target-free read', () => {
    const request = { uplinkVersion: 2, type: 'rpc_request', requestId: 'repo', method: 'GET',
      path: '/remote/folder-repository?providerId=codex&path=%2Fwork%2Fparser&branch=move%2Fx&source=github.com%2Forchard%2Fparser' } as const;
    expect(protocol.decodeRemoteHostUplinkMessage(JSON.stringify(request))).toEqual({ status: 'ok', value: request });
    for (const invalid of [{ ...request, method: 'POST', body: '{}' }, { ...request, body: '{}' }, { ...request, sessionId: 'session' }, { ...request, path: '/remote/folder-repository/clone' }]) {
      expect(protocol.decodeRemoteHostUplinkMessage(JSON.stringify(invalid)).status).toBe('rejected');
    }
  });

  it('accepts folder creation as a target-free mutation with a body', () => {
    const request = { uplinkVersion: 2, type: 'rpc_request', requestId: 'mkdir', method: 'POST',
      path: '/remote/workspace-folders/create', body: JSON.stringify({ providerId: 'codex', parentPath: '/workspace', name: 'project' }) } as const;
    expect(protocol.decodeRemoteHostUplinkMessage(JSON.stringify(request))).toEqual({ status: 'ok', value: request });
    expect(protocol.encodeRemoteHostUplinkMessage(request)).toEqual({ status: 'ok', json: JSON.stringify(request) });
    for (const invalid of [{ ...request, method: 'GET' }, { ...request, body: undefined },
      { ...request, sessionId: 'session' }, { ...request, path: '/remote/workspace-folders/create/extra' }]) {
      expect(protocol.decodeRemoteHostUplinkMessage(JSON.stringify(invalid)).status).toBe('rejected');
    }
  });

  it('accepts exact catalog metadata only as a target-free read', () => {
    const request = {
      uplinkVersion: 2,
      type: 'rpc_request',
      requestId: 'metadata-one',
      method: 'GET',
      path: '/remote/catalog/session?nativeSessionId=native%2Fone',
    } as const;

    expect(protocol.decodeRemoteHostUplinkMessage(JSON.stringify(request)))
      .toEqual({ status: 'ok', value: request });
    expect(protocol.encodeRemoteHostUplinkMessage(request))
      .toEqual({ status: 'ok', json: JSON.stringify(request) });
    for (const invalid of [
      { ...request, sessionId: 'remote-session-one' },
      { ...request, body: '{}' },
      { ...request, method: 'POST', body: '{}' },
    ]) {
      expect(protocol.decodeRemoteHostUplinkMessage(JSON.stringify(invalid)).status).toBe('rejected');
    }
  });

  it.each([
    { uplinkVersion: 2, type: 'register', installationId: 'one', name: 'Desk', providerId: 'other' },
    { uplinkVersion: 2, type: 'stream_open', streamId: 'one' },
    { uplinkVersion: 2, type: 'rpc_request', requestId: 'one', method: 'POST', path: '/remote/attach' },
    { uplinkVersion: 1, type: 'register', installationId: 'one', name: 'Desk', providerId: 'dsh' },
  ])('rejects malformed or cross-version v2 Host frames: %j', (value) => {
    expect(protocol.decodeRemoteHostUplinkMessage(JSON.stringify(value)).status).toBe('rejected');
  });

  it('preserves public JSON as an opaque string across transport encoding', () => {
    const message = '{ "seq": 9007199254740993, "text": "hello" }';
    const envelope = { uplinkVersion: 1, type: 'stream_message', streamId: 'browser-one', message } as const;
    expect(protocol.encodeUplinkMessage).toBeTypeOf('function');
    const encoded = protocol.encodeUplinkMessage(envelope);
    expect(encoded.status).toBe('ok');
    if (encoded.status !== 'ok') throw new Error('Encoding failed.');
    expect(protocol.decodeUplinkMessage(encoded.json)).toEqual({ status: 'ok', value: envelope });
  });

  it.each([
    { uplinkVersion: 2, type: 'register', agentId: 'one' },
    { uplinkVersion: 1, type: 'register', agentId: '' },
    { uplinkVersion: 1, type: 'rpc_request', requestId: 'r', method: 'GET', path: 'https://other/v1/providers' },
    { uplinkVersion: 1, type: 'rpc_response', requestId: 'r', status: 200.5, body: '{}' },
    { uplinkVersion: 1, type: 'rpc_response', requestId: 'r', status: 100, body: '{}' },
    { uplinkVersion: 1, type: 'stream_close', streamId: 's', code: 1005, reason: 'reserved' },
    { uplinkVersion: 1, type: 'stream_close', streamId: 's', code: 1000, reason: 'é'.repeat(62) },
    { uplinkVersion: 1, type: 'stream_message', streamId: 's', message: {} },
    { uplinkVersion: 1, type: 'stream_open', streamId: 's', agentId: 'other' },
  ])('rejects invalid transport contracts: %j', (value) => {
    expect(protocol.decodeUplinkMessage).toBeTypeOf('function');
    expect(protocol.decodeUplinkMessage(JSON.stringify(value)).status).toBe('rejected');
  });
});

it('reads a request method a later Relay adds as unsupported, never as another method, and never writes one', () => {
  const later = { uplinkVersion: 1, type: 'rpc_request', requestId: 'r', method: 'DELETE', path: '/v1/sessions' };
  expect(protocol.decodeUplinkMessage(JSON.stringify(later))).toEqual({ status: 'ok', value: { ...later, method: protocol.UNSUPPORTED } });
  expect(protocol.encodeUplinkMessage(later as never).status).toBe('rejected');
  expect(protocol.encodeUplinkMessage({ ...later, method: protocol.UNSUPPORTED } as never).status).toBe('rejected');
});

it('encodes manual listing status reads and explicit refreshes without a session target', () => {
  const read = { uplinkVersion: 2, type: 'rpc_request', requestId: 'listing', method: 'GET', path: '/remote/catalog/listing?providerId=codex' } as const;
  const refresh = { ...read, method: 'POST', path: '/remote/catalog/listing', body: '{"providerId":"codex"}' } as const;
  for (const request of [read, refresh]) {
    expect(protocol.encodeRemoteHostUplinkMessage(request).status).toBe('ok');
    expect(protocol.decodeRemoteHostUplinkMessage(JSON.stringify(request))).toEqual({ status: 'ok', value: request });
  }
  for (const request of [{ ...read, body: '{}' }, { ...refresh, body: undefined }, { ...refresh, sessionId: 'session' }]) {
    expect(protocol.decodeRemoteHostUplinkMessage(JSON.stringify(request)).status).toBe('rejected');
  }
  expect(protocol.isSessionListingStatus({ refreshing: false, complete: false, version: 0 })).toBe(true);
  expect(protocol.isSessionListingStatus({ refreshing: true, complete: false, version: -1 })).toBe(false);
});
