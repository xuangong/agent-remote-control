import { AgentRuntimeError } from '@orchardworks/agent-provider-sdk';
import { afterEach, expect, it } from 'vitest';
import { freeze } from 'immer';
import { acceptSessionChannel, PROTOCOL_VERSION } from '@orchardworks/agent-remote-protocol';
import { createHostBroker, HostSharing, type RelaySocket, type RemoteHostBrokerState } from './index.js';
import { createOperationCache, OperationCacheError } from '@orchardworks/agent-session-runtime';

const close: Array<() => void | Promise<void>> = [];
const operationOne = '00000000-0000-4000-8000-000000000001';
const operationTwo = '00000000-0000-4000-8000-000000000002';
afterEach(async () => { for (const dispose of close.splice(0).reverse()) await dispose(); });

function transportPair() {
  class Socket implements RelaySocket {
    readyState = 1;
    bufferedAmount = 0;
    closeCode?: number;
    peer!: Socket;
    messages = new Set<(data: string, binary: boolean) => void | Promise<void>>();
    closes = new Set<() => void>();
    send(data: string) {
      if (this.readyState !== 1) throw new Error('Socket is closed');
      queueMicrotask(() => { if (this.peer.readyState === 1) for (const listener of this.peer.messages) listener(data, false); });
    }
    close(code?: number) {
      if (this.readyState !== 1) return;
      this.readyState = 3;
      this.closeCode = code;
      for (const listener of this.closes) listener();
      this.peer.close(code);
    }
    onMessage(listener: (data: string, binary: boolean) => void | Promise<void>) { this.messages.add(listener); return () => { this.messages.delete(listener); }; }
    onClose(listener: () => void) { this.closes.add(listener); return () => { this.closes.delete(listener); }; }
    onError(_listener: () => void) { return () => {}; }
  }
  const server = new Socket(); const native = new Socket(); server.peer = native; native.peer = server;
  close.push(() => server.close());
  return { server, native };
}

it('pairs a portable Host and preserves its catalog and native creation request', async () => {
  const broker = createHostBroker({ origin: 'https://relay.example', rpcTimeoutMs: 1000 });
  close.push(() => broker.close());
  const request = (path: string, body?: unknown) => new Request(`https://relay.example${path}`, {
    ...(body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const pairing = await broker.handleRequest(request('/v1/remote/pairings', {}));
  expect(pairing?.status).toBe(201);
  const credential = await pairing!.json();
  expect(credential.key).toMatch(/^arc_[A-Za-z0-9_-]{43}$/);
  expect(credential.serverUrl).toBe('https://relay.example');
  const prepared = await broker.prepareUpgrade(new Request('https://relay.example/ws/remote-host?control=1', {
    headers: { authorization: `Bearer ${credential.key}` },
  }));
  if (!prepared || prepared instanceof Response) throw new Error('Host upgrade rejected');
  const pair = transportPair();
  const registered = new Promise<{ hostId: string; type: string }>(resolve => {
    pair.native.onMessage(data => { const message = JSON.parse(data); if (message.type === 'registered') resolve(message); });
  });
  prepared.accept(pair.server);
  pair.native.send(JSON.stringify({ uplinkVersion: 2, type: 'register', installationId: 'portable-native',
    name: 'Portable Host', providers: [{ providerId: 'codex', displayName: 'Codex', sessionReferences: true }] }));
  const host = await registered;
  expect(host.type).toBe('registered');
  expect(await (await broker.handleRequest(request('/v1/remote/hosts')))!.json()).toEqual({
    hosts: [{ id: host.hostId, name: 'Portable Host', online: true, sessionControl: true, providers: [{ providerId: 'codex', displayName: 'Codex', sessionReferences: true }], providerId: 'codex' }],
  });
  const calls: Array<{ method: string; path: string; body?: string }> = [];
  pair.native.onMessage(data => {
    const message = JSON.parse(data);
    if (message.type !== 'rpc_request') return;
    calls.push({ method: message.method, path: message.path, ...(message.body === undefined ? {} : { body: message.body }) });
    pair.native.send(JSON.stringify({ uplinkVersion: 2, type: 'rpc_response', requestId: message.requestId, status: 200,
      body: message.path === '/remote/create'
        ? '{"agentId":"native-agent-7","nativeSessionId":"native-session-9"}'
        : '{"items":[{"providerId":"codex","nativeSessionId":"catalog-session"}],"revision":"revision-1"}' }));
  });
  expect(await (await broker.handleRequest(request(`/v1/remote/hosts/${host.hostId}/catalog?providerId=codex&limit=2`)))!.json()).toEqual({
    items: [{ providerId: 'codex', nativeSessionId: 'catalog-session' }], revision: 'revision-1',
  });
  expect(await (await broker.handleRequest(request(`/v1/remote/hosts/${host.hostId}/create`, {
    providerId: 'codex', operationId: operationOne, cwd: '/work/project', model: 'gpt-6', reasoningEffort: 'high', planning: true,
  })))!.json()).toEqual({ agentId: 'native-agent-7', nativeSessionId: 'native-session-9' });
  expect((await broker.handleRequest(request(`/v1/remote/hosts/${host.hostId}/session/refs?providerId=codex&nativeSessionId=native-session-9`)))!.status).toBe(200);
  expect((await broker.handleRequest(request(`/v1/remote/hosts/${host.hostId}/session/refs`, {
    providerId: 'codex', nativeSessionId: 'native-session-9', action: 'add', target: { providerId: 'codex', nativeSessionId: 'catalog-session' },
  })))!.status).toBe(200);
  expect((await broker.handleRequest(request(`/v1/remote/hosts/${host.hostId}/session/refs`, {
    providerId: 'codex', nativeSessionId: 'native-session-9', action: 'replace', target: { providerId: 'codex', nativeSessionId: 'catalog-session' },
  })))!.status).toBe(400);
  expect(calls).toEqual([
    { method: 'GET', path: '/remote/catalog?providerId=codex&limit=2' },
    { method: 'POST', path: '/remote/create', body: `{"providerId":"codex","operationId":"${operationOne}","cwd":"/work/project","model":"gpt-6","reasoningEffort":"high","planning":true}` },
    { method: 'GET', path: '/remote/session/refs?providerId=codex&nativeSessionId=native-session-9' },
    { method: 'POST', path: '/remote/session/refs', body: '{"providerId":"codex","nativeSessionId":"native-session-9","action":"add","target":{"providerId":"codex","nativeSessionId":"catalog-session"}}' },
  ]);
}, 10_000);

it('sends session commands to a Host that takes them, for its owner only', async () => {
  const broker = createHostBroker({ origin: 'https://relay.example', rpcTimeoutMs: 1000, ownerSubject: 'alice' });
  close.push(() => broker.close());
  const alice = { principalSubject: () => 'alice' };
  const request = (path: string, body?: unknown) => new Request(`https://relay.example${path}`, {
    ...(body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  });
  async function pair(installationId: string, sessionCommands: boolean) {
    const credential = await (await broker.handleRequest(request('/v1/remote/pairings', {}), alice))!.json();
    const prepared = await broker.prepareUpgrade(new Request('https://relay.example/ws/remote-host?control=1', { headers: { authorization: `Bearer ${credential.key}` } }));
    if (!prepared || prepared instanceof Response) throw new Error('Host upgrade rejected');
    const sockets = transportPair();
    const registered = new Promise<{ hostId: string }>(resolve => {
      sockets.native.onMessage(data => { const message = JSON.parse(data); if (message.type === 'registered') resolve(message); });
    });
    prepared.accept(sockets.server);
    sockets.native.send(JSON.stringify({ uplinkVersion: 2, type: 'register', installationId, name: installationId,
      providers: [{ providerId: 'codex', displayName: 'Codex', ...(sessionCommands ? { sessionCommands: true } : {}) }] }));
    return { hostId: (await registered).hostId, native: sockets.native };
  }
  const current = await pair('current-host', true), old = await pair('old-host', false);
  const calls: string[] = [];
  current.native.onMessage(data => {
    const message = JSON.parse(data);
    if (message.type !== 'rpc_request') return;
    calls.push(`${message.method} ${message.path} ${message.body}`);
    current.native.send(JSON.stringify({ uplinkVersion: 2, type: 'rpc_response', requestId: message.requestId, status: 200, body: '{"result":{"sessions":[]}}' }));
  });
  const call = (hostId: string, body: unknown, context: Parameters<typeof broker.handleRequest>[1] = alice) =>
    broker.handleRequest(request(`/v1/remote/hosts/${hostId}/session/call`, body), context);

  const listed = await call(current.hostId, { request: { command: 'list', limit: 5 } });
  expect(listed?.status).toBe(200);
  expect(await listed!.json()).toEqual({ result: { sessions: [] } });
  expect(calls).toEqual(['POST /remote/session/call {"request":{"command":"list","limit":5}}']);

  expect((await call(current.hostId, { request: { command: 'list' } }, { principalSubject: () => 'bob' }))?.status).toBe(403);
  expect((await call(old.hostId, { request: { command: 'list' } }))?.status).toBe(400);
  expect((await call(current.hostId, { request: { command: 'list' }, extra: true }))?.status).toBe(400);
  expect((await call(current.hostId, { request: 'list' }))?.status).toBe(400);

  // The Host owner changes permission settings without a recent sign-in.
  const stale = { ...alice, authorizeMessage: (raw: string) => !['approval', 'sandbox', 'permissions'].includes(JSON.parse(raw).payload?.settingId) };
  expect((await call(current.hostId, { request: { command: 'set', target: 'h/codex/s', settings: { approval: 'never' } } }, stale))?.status).toBe(200);
  expect((await call(current.hostId, { request: { command: 'set', target: 'h/codex/s', settings: { model: 'gpt-6' } } }, stale))?.status).toBe(200);
  expect(calls).toHaveLength(3);
}, 10_000);

const restoredState: RemoteHostBrokerState = {
  keys: [['7a8ce1c8927a74e75f9bc855677bd2cb361d6b19a58f85296a8777022d022a14', { expires: 20_000, installationId: 'restored-installation' }]],
  hosts: [{ id: 'host', installationId: 'restored-installation', name: 'Restored Host', providers: [{ providerId: 'codex', displayName: 'Codex' }], legacyDsh: false }],
  bindings: [{ hostId: 'host', providerId: 'codex', nativeSessionId: 'native-session', agentId: 'agent' }],
  creations: [],
};

async function restoredFixture(options: Partial<import('./broker.js').HostBrokerOptions> = {}, query = '') {
  const broker = createHostBroker({ origin: 'https://relay.example', initialState: restoredState, now: () => 10_000, rpcTimeoutMs: 1000, ...options });
  close.push(() => broker.close());
  const prepared = await broker.prepareUpgrade(new Request(`https://relay.example/ws/remote-host?control=1${query.replace('?', '&')}`, { headers: { authorization: 'Bearer arc_fixture' } }));
  if (!prepared || prepared instanceof Response) throw new Error('Known SHA-256 credential was rejected');
  const pair = transportPair();
  const registered = new Promise<string>(resolve => pair.native.onMessage(data => {
    const message = JSON.parse(data); if (message.type === 'registered') resolve(message.hostId);
  }));
  prepared.accept(pair.server);
  pair.native.send(JSON.stringify({ uplinkVersion: 2, type: 'register', installationId: 'restored-installation', name: 'Restored Host',
    providers: options.initialState?.hosts[0]?.providers ?? restoredState.hosts[0]!.providers }));
  expect(await registered).toBe('host');
  return { broker, native: pair.native };
}

it('asks only a Controller that serves Host status, and tells pages which Hosts do', async () => {
  const { broker, native } = await restoredFixture({ ownerSubject: 'alice' });
  let rpcs = 0;
  native.onMessage(data => { if (JSON.parse(data).type === 'rpc_request') rpcs += 1; });
  const listed = await broker.handleRequest(new Request('https://relay.example/v1/remote/hosts'), { principalSubject: () => 'alice' });
  expect((await listed!.json()).hosts[0].hostStatus).toBeUndefined();
  const outdated = await broker.handleRequest(new Request('https://relay.example/v1/remote/hosts/host/status'), { principalSubject: () => 'alice' });
  expect(outdated?.status).toBe(501);
  expect(await outdated!.json()).toMatchObject({ code: 'unsupported_command' });
  expect(rpcs).toBe(0);
});

it('offers session incidents only for a Controller that advertised them, and forwards the owner\'s reads', async () => {
  const outdated = await restoredFixture({ ownerSubject: 'alice' });
  let rpcs = 0;
  outdated.native.onMessage(data => { if (JSON.parse(data).type === 'rpc_request') rpcs += 1; });
  const listedBefore = await outdated.broker.handleRequest(new Request('https://relay.example/v1/remote/hosts'), { principalSubject: () => 'alice' });
  expect((await listedBefore!.json()).hosts[0].incidents).toBeUndefined();
  const refused = await outdated.broker.handleRequest(new Request('https://relay.example/v1/remote/hosts/host/incidents'), { principalSubject: () => 'alice' });
  expect(refused?.status).toBe(501);
  expect(await refused!.json()).toMatchObject({ code: 'unsupported_command' });
  expect(rpcs).toBe(0);

  const { broker, native } = await restoredFixture({ ownerSubject: 'alice' }, '?incidents=1');
  const listed = await broker.handleRequest(new Request('https://relay.example/v1/remote/hosts'), { principalSubject: () => 'alice' });
  expect((await listed!.json()).hosts[0].incidents).toBe(true);
  const paths: string[] = [];
  native.onMessage(data => {
    const message = JSON.parse(data);
    if (message.type !== 'rpc_request') return;
    paths.push(`${message.method} ${message.path}`);
    native.send(JSON.stringify({ uplinkVersion: 2, type: 'rpc_response', requestId: message.requestId, status: 200, body: '{"incidents":[]}' }));
  });
  const read = await broker.handleRequest(new Request('https://relay.example/v1/remote/hosts/host/incidents'), { principalSubject: () => 'alice' });
  expect(read?.status).toBe(200);
  expect(await read!.json()).toEqual({ incidents: [] });
  expect(paths).toEqual(['GET /remote/incidents']);
});

it('lists ending a program only for a Controller that declared it together with the maintenance actions', async () => {
  const hostView = async (query: string) => {
    const { broker } = await restoredFixture({ ownerSubject: 'alice' }, query);
    return (await (await broker.handleRequest(new Request('https://relay.example/v1/remote/hosts'), { principalSubject: () => 'alice' }))!.json()).hosts[0];
  };
  expect((await hostView('?maintenance=1&endProgram=1')).endProgram).toBe(true);
  expect((await hostView('?maintenance=1')).endProgram).toBeUndefined();
  expect((await hostView('?endProgram=1')).endProgram).toBeUndefined();
});

it('offers the maintenance actions only for a Controller that declared them, and forwards the owner\'s request', async () => {
  const outdated = await restoredFixture({ ownerSubject: 'alice' });
  let rpcs = 0;
  outdated.native.onMessage(data => { if (JSON.parse(data).type === 'rpc_request') rpcs += 1; });
  const listedBefore = await outdated.broker.handleRequest(new Request('https://relay.example/v1/remote/hosts'), { principalSubject: () => 'alice' });
  expect((await listedBefore!.json()).hosts[0].maintenance).toBeUndefined();
  const refused = await outdated.broker.handleRequest(new Request('https://relay.example/v1/remote/hosts/host/maintenance/status'), { principalSubject: () => 'alice' });
  expect(refused?.status).toBe(501);
  expect(await refused!.json()).toMatchObject({ code: 'unsupported_command' });
  expect(rpcs).toBe(0);

  const { broker, native } = await restoredFixture({ ownerSubject: 'alice' }, '?maintenance=1');
  const listed = await broker.handleRequest(new Request('https://relay.example/v1/remote/hosts'), { principalSubject: () => 'alice' });
  expect((await listed!.json()).hosts[0].maintenance).toBe(true);
  const paths: string[] = [];
  native.onMessage(data => {
    const message = JSON.parse(data);
    if (message.type !== 'rpc_request') return;
    paths.push(`${message.method} ${message.path}`);
    native.send(JSON.stringify({ uplinkVersion: 2, type: 'rpc_response', requestId: message.requestId, status: 200, body: '{"entries":[]}' }));
  });
  const read = await broker.handleRequest(new Request('https://relay.example/v1/remote/hosts/host/maintenance/history'), { principalSubject: () => 'alice' });
  expect(read?.status).toBe(200);
  expect(await read!.json()).toEqual({ entries: [] });
  expect(paths).toEqual(['GET /remote/maintenance/history']);
});

it('sends the Host the request id of the page, and shows the Relay\'s leg of that request to the owner', async () => {
  const { broker, native } = await restoredFixture({ ownerSubject: 'alice' });
  const seen: string[] = [];
  native.onMessage(data => {
    const message = JSON.parse(data);
    if (message.type !== 'rpc_request') return;
    seen.push(message.requestId);
    native.send(JSON.stringify({ uplinkVersion: 2, type: 'rpc_response', requestId: message.requestId, status: 409, body: JSON.stringify({ code: 'session_in_use', error: 'In use.' }) }));
  });
  const attach = await broker.handleRequest(new Request('https://relay.example/v1/remote/hosts/host/attach', { method: 'POST', headers: { 'x-arc-request-id': 'remote-web-abc-1' },
    body: JSON.stringify({ providerId: 'codex', nativeSessionId: 'native-session' }) }), { principalSubject: () => 'alice' });
  expect(seen).toEqual(['remote-web-abc-1']);
  expect(await attach!.json()).toMatchObject({ requestId: 'remote-web-abc-1' });
  const leg = await broker.handleRequest(new Request('https://relay.example/v1/remote/hosts/host/request-legs/remote-web-abc-1'), { principalSubject: () => 'alice' });
  expect(leg?.status).toBe(200);
  expect(await leg!.json()).toMatchObject({ requestId: 'remote-web-abc-1', hostId: 'host', kind: 'attach', outcome: 'answered',
    events: [{ event: 'rpc_sent' }, { event: 'rpc_answered', status: 409, code: 'session_in_use' }] });
});

it('shows a Host\'s status to its owner in full and to people it is shared with as session counts only', async () => {
  const { broker, native } = await restoredFixture({ ownerSubject: 'alice' }, '?hostStatus=1');
  const listed = await broker.handleRequest(new Request('https://relay.example/v1/remote/hosts'), { principalSubject: () => 'alice' });
  expect((await listed!.json()).hosts[0].hostStatus).toBe(true);
  await broker.manageShares('alice', 'host', 'share', 'bob', 'Bob', 1);
  const full = { sampledAt: 5, sessions: { running: 1, waiting: 0, idle: 2, failed: 0 }, cpu: { cores: 8, usage: 0.25 },
    memory: { total: 100, used: 40 }, disks: [{ kind: 'home', path: '/home/alice', total: 1000, used: 600 }],
    processes: [{ kind: 'session', label: 'claude', providerId: 'claude', cpu: 0.5, memory: 30 }] };
  let reply: { status: number; body: unknown } = { status: 200, body: full };
  const calls: string[] = [];
  native.onMessage(data => {
    const message = JSON.parse(data);
    if (message.type !== 'rpc_request') return;
    calls.push(`${message.method} ${message.path}`);
    native.send(JSON.stringify({ uplinkVersion: 2, type: 'rpc_response', requestId: message.requestId, status: reply.status, body: JSON.stringify(reply.body) }));
  });
  const read = (subject: string) => broker.handleRequest(new Request('https://relay.example/v1/remote/hosts/host/status'), { principalSubject: () => subject });
  const owner = await read('alice');
  expect(owner?.status).toBe(200);
  expect(owner?.headers.get('cache-control')).toBe('no-store');
  expect(await owner!.json()).toEqual(full);
  expect(await (await read('bob'))!.json()).toEqual({ sampledAt: 5, sessions: full.sessions });
  expect((await read('mallory'))?.status).toBe(403);
  expect(calls).toEqual(['GET /remote/host-status', 'GET /remote/host-status']);
  reply = { status: 200, body: { ...full, memory: { total: 10, used: 40 } } };
  expect((await read('alice'))?.status).toBe(502);
  reply = { status: 404, body: { code: 'not_found' } };
  expect((await read('alice'))?.status).toBe(502);
});

it('routes VS Code tunnel controls only for the owner and does not cache device codes', async () => {
  const { broker, native } = await restoredFixture({ ownerSubject: 'alice' });
  const calls: Array<{ path: string; body?: string }> = [];
  native.onMessage(data => {
    const message = JSON.parse(data);
    if (message.type !== 'rpc_request') return;
    calls.push(message);
    native.send(JSON.stringify({ uplinkVersion: 2, type: 'rpc_response', requestId: message.requestId,
      status: 200, body: JSON.stringify({ status: 'awaiting_auth', processAlive: true, revision: 1,
        authorization: { url: 'https://github.com/login/device', code: '9491-B98B' } }) }));
  });
  const request = (action = '', body?: unknown) => new Request(`https://relay.example/v1/remote/hosts/host/vscode-tunnel${action}`, {
    ...(body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const owner = { principalSubject: () => 'alice' };
  expect((await broker.handleRequest(request(), { principalSubject: () => 'bob' }))?.status).toBe(403);
  expect((await broker.handleRequest(request('/start', { acceptLicense: true }), { principalSubject: () => 'bob' }))?.status).toBe(403);
  expect((await broker.handleRequest(request('/stop', {}), { principalSubject: () => 'bob' }))?.status).toBe(403);
  expect((await broker.handleRequest(request('/start', {}), owner))?.status).toBe(400);
  expect(calls).toHaveLength(0);
  const status = await broker.handleRequest(request(), owner);
  expect(status?.headers.get('cache-control')).toBe('no-store');
  expect((await status!.json()).authorization.code).toBe('9491-B98B');
  expect((await broker.handleRequest(request('/start', { acceptLicense: true, executable: 'untrusted' }), owner))?.status).toBe(200);
  expect((await broker.handleRequest(request('/stop', {}), owner))?.status).toBe(200);
  expect(calls.map(call => [call.path, call.body])).toEqual([
    ['/remote/vscode-tunnel', undefined], ['/remote/vscode-tunnel/start', '{"acceptLicense":true}'], ['/remote/vscode-tunnel/stop', '{}'],
  ]);
  native.close();
  expect((await broker.handleRequest(request(), owner))?.status).toBe(503);
});

it.each([
  { subject: 'alice', rejection: 'operation_capacity_exceeded' },
  { subject: 'bob', rejection: 'operation_capacity_exceeded' },
  { subject: 'alice', rejection: 'operation_result_too_large' },
  { subject: 'bob', rejection: 'operation_result_too_large' },
])('allows $subject to retry creation after Host cache admission $rejection', async ({ subject, rejection }) => {
  let now = 0;
  let maximumResultBytes = rejection === 'operation_result_too_large' ? 1024 : 128;
  const cache = createOperationCache({ maxEntries: 1, ttlMs: 10, maxResultBytes: 256, now: () => now });
  close.push(() => cache.close());
  if (rejection === 'operation_capacity_exceeded') {
    await cache.execute({ operationId: operationTwo, scope: 'host', kind: 'send', target: 'unrelated', parameters: {} },
      { dispatch: async () => undefined });
  }
  let saved: RemoteHostBrokerState | undefined;
  const { broker, native } = await restoredFixture({ ownerSubject: 'alice', onStateChange: state => { saved = structuredClone(state); } });
  await broker.manageShares('alice', 'host', 'share', 'bob', 'Bob', 1);
  const calls: string[] = [];
  let nativeCreates = 0;
  native.onMessage(async data => {
    const message = JSON.parse(data);
    if (message.type !== 'rpc_request') return;
    const request = JSON.parse(message.body);
    calls.push(request.operationId);
    let status = 200;
    let body: unknown;
    try {
      body = await cache.execute({ operationId: request.operationId, scope: 'host', kind: 'create', target: 'codex', parameters: {} }, {
        maximumResultBytes,
        dispatch: async () => { nativeCreates += 1; return { agentId: 'created-agent', nativeSessionId: 'created-native' }; },
      });
    } catch (error) {
      if (!(error instanceof OperationCacheError)) throw error;
      status = error.code === 'operation_capacity_exceeded' ? 429 : 400;
      body = { code: error.code, error: error.message };
    }
    native.send(JSON.stringify({ uplinkVersion: 2, type: 'rpc_response', requestId: message.requestId, status, body: JSON.stringify(body) }));
  });
  const create = () => broker.handleRequest(new Request('https://relay.example/v1/remote/hosts/host/create', {
    method: 'POST', body: JSON.stringify({ providerId: 'codex', operationId: operationOne }),
  }), { principalSubject: () => subject });
  const rejected = await create();
  expect(await rejected!.json()).toMatchObject({ code: rejection });
  expect(nativeCreates).toBe(0);
  expect(await broker.manageShares('alice', 'host', 'shares')).toMatchObject({ shares: [{ subject: 'bob', used: 0 }] });
  expect(saved?.sharing?.reservations).toEqual([]);
  now = 11;
  maximumResultBytes = 128;
  expect((await create())?.status).toBe(200);
  expect(calls).toHaveLength(2);
  expect(calls[0]).toBe(calls[1]);
  expect(nativeCreates).toBe(1);
  expect((await create())?.status).toBe(200);
  expect(calls).toHaveLength(2);
  expect(await broker.manageShares('alice', 'host', 'shares')).toMatchObject({ shares: [{ subject: 'bob', used: subject === 'bob' ? 1 : 0 }] });
}, 10_000);

it.each(['native_file_limit', 'operation_outcome_unknown', 'operation_conflict', 'operation_cache_closed', 'operation_clock_invalid', 'invalid_operation_intent'])(
  'retains an unresolved creation reservation on %s', async code => {
    const { broker, native } = await restoredFixture({ ownerSubject: 'alice' });
    await broker.manageShares('alice', 'host', 'share', 'bob', 'Bob', 1);
    let now = 0;
    const cache = createOperationCache({ now: () => now });
    close.push(() => cache.close());
    let calls = 0;
    let nativeCreates = 0;
    native.onMessage(async data => {
      const message = JSON.parse(data);
      if (message.type !== 'rpc_request') return;
      calls += 1;
      const descriptor = { operationId: JSON.parse(message.body).operationId as string, scope: 'host', kind: 'create', target: 'codex', parameters: {} };
      if (code !== 'operation_outcome_unknown' && code !== 'native_file_limit') {
        await cache.execute(descriptor, { dispatch: async () => { nativeCreates += 1; return { agentId: 'earlier-effect' }; } });
      }
      if (code === 'operation_cache_closed') await cache.close();
      if (code === 'operation_clock_invalid') now = -1;
      let actualCode: string | undefined;
      try {
        await cache.execute({ ...descriptor, parameters: code === 'operation_conflict' ? { changed: true }
          : code === 'invalid_operation_intent' ? { invalid: undefined } : {} }, {
          dispatch: async () => { nativeCreates += 1;
            if (code === 'native_file_limit') throw new AgentRuntimeError('native_file_limit', 'File limit');
            throw new Error('Acknowledgement lost after native creation'); },
        });
      } catch (error) {
        if (!(error instanceof OperationCacheError)) throw error;
        actualCode = error.code;
      }
      native.send(JSON.stringify({ uplinkVersion: 2, type: 'rpc_response', requestId: message.requestId,
        status: code === 'operation_conflict' ? 409 : code === 'invalid_operation_intent' ? 400 : 503,
        body: JSON.stringify({ code: actualCode, error: 'Retain the uncertain intent' }) }));
    });
    const create = (operationId: string) => broker.handleRequest(new Request('https://relay.example/v1/remote/hosts/host/create', {
      method: 'POST', body: JSON.stringify({ providerId: 'codex', operationId }),
    }), { principalSubject: () => 'bob' });
    expect(await (await create(operationOne))!.json()).toMatchObject({ code });
    expect(await (await create(operationOne))!.json()).toMatchObject({ code: 'creation_outcome_unknown' });
    expect(await (await create(operationTwo))!.json()).toMatchObject({ code: 'session_quota_exceeded' });
    expect(calls).toBe(1);
    expect(nativeCreates).toBe(1);
    expect(await broker.manageShares('alice', 'host', 'shares')).toMatchObject({ shares: [{ subject: 'bob', used: 1 }] });
  }, 10_000,
);

it.each([204, 205, 304])('preserves a native RPC HTTP status %s that cannot carry a Web Response body', async status => {
  const { broker, native } = await restoredFixture();
  native.onMessage(data => {
    const message = JSON.parse(data);
    if (message.type === 'rpc_request') native.send(JSON.stringify({ uplinkVersion: 2, type: 'rpc_response', requestId: message.requestId, status, body: '' }));
  });
  const result = await broker.handleRequest(new Request('https://relay.example/v1/remote/hosts/host/catalog?providerId=codex'));
  expect(result?.status).toBe(status);
  expect(await result!.text()).toBe('');
}, 10_000);

it.each([
  [409, { code: 'native_session_owned', nativeOwner: { kind: 'native_cli', generation: '54f9039d-d511-4a28-a373-8b5b53f63963', token: 'private' } }, 409, 'native_session_owned'],
  [404, { code: 'native_session_unavailable' }, 404, 'native_session_unavailable'],
  [503, { code: 'native_runtime_unavailable' }, 503, 'native_runtime_unavailable'],
])('rejects a browser upgrade with the Host recovery refusal %i so clients can tell permanent from transient failure', async (hostStatus, hostBody, status, code) => {
  const { broker, native } = await restoredFixture();
  native.onMessage(data => {
    const message = JSON.parse(data); if (message.type !== 'rpc_request') return;
    native.send(JSON.stringify({ uplinkVersion: 2, type: 'rpc_response', requestId: message.requestId, status: hostStatus, body: JSON.stringify(hostBody) }));
  });
  const rejected = await broker.prepareUpgrade(new Request('https://relay.example/v1/sessions/agent/events', { headers: { origin: 'https://relay.example' } }));
  expect(rejected).toBeInstanceOf(Response);
  expect((rejected as Response).status).toBe(status);
  const body = await (rejected as Response).json();
  expect(body).toMatchObject({ code, error: expect.any(String) });
  expect(JSON.stringify(body)).not.toContain('private');
}, 10_000);

it('prepares a browser upgrade only after authorization and native binding recovery complete', async () => {
  const { broker, native } = await restoredFixture();
  const request = () => new Request('https://relay.example/v1/sessions/agent/events', { headers: { origin: 'https://relay.example' } });
  const denied = await broker.prepareUpgrade(request(), { authorize: () => false });
  expect(denied).toBeInstanceOf(Response);
  expect((denied as Response).status).toBe(403);
  const recovery = new Promise<{ requestId: string; method: string; path: string; sessionId: string; body: string }>(resolve => {
    native.onMessage(data => { const message = JSON.parse(data); if (message.type === 'rpc_request') resolve(message); });
  });
  let prepared = false;
  const upgrade = broker.prepareUpgrade(request(), { authorize: async () => true }).then(value => { prepared = true; return value; });
  const rpc = await recovery;
  expect(prepared).toBe(false);
  expect({ method: rpc.method, path: rpc.path, sessionId: rpc.sessionId, body: rpc.body }).toEqual({
    method: 'POST', path: '/remote/attach', sessionId: 'agent', body: '{"providerId":"codex","nativeSessionId":"native-session"}',
  });
  native.send(JSON.stringify({ uplinkVersion: 2, type: 'rpc_response', requestId: rpc.requestId, status: 200,
    body: '{"agentId":"agent","nativeSessionId":"native-session"}' }));
  const accepted = await upgrade;
  if (!accepted || accepted instanceof Response) throw new Error('Recovered stream rejected');
  const opened = new Promise<unknown>(resolve => native.onMessage(data => { const message = JSON.parse(data); if (message.type === 'stream_open') resolve(message); }));
  accepted.accept(transportPair().server);
  expect(await opened).toMatchObject({ uplinkVersion: 2, type: 'stream_open', sessionId: 'agent' });
}, 10_000);


it('does not open or retain a virtual stream when its credential expires after preparation', async () => {
  const { broker, native } = await restoredFixture({ ownerSubject: 'alice' });
  const opened: unknown[] = [];
  native.onMessage(data => {
    const message = JSON.parse(data);
    if (message.type === 'rpc_request') native.send(JSON.stringify({ uplinkVersion: 2, type: 'rpc_response', requestId: message.requestId, status: 200,
      body: '{"agentId":"agent","nativeSessionId":"native-session"}' }));
    if (message.type === 'stream_open') opened.push(message);
  });
  let expiresAt = 20_000;
  const browser = transportPair();
  const received: Array<{ type: string; subscriptionId?: number; code?: number }> = [];
  browser.native.onMessage(data => { received.push(JSON.parse(data)); });
  const dispose = acceptSessionChannel(browser.server, 'session', async () => {
    const prepared = await broker.prepareUpgrade(new Request('https://relay.example/v1/sessions/agent/events', {
      headers: { origin: 'https://relay.example' },
    }), { principalSubject: () => 'alice', authorize: () => expiresAt > 10_000, connectionExpiresAt: () => expiresAt });
    if (!prepared || prepared instanceof Response) throw new Error('Authorized preparation failed');
    expiresAt = 0;
    return prepared;
  });
  close.push(dispose);
  browser.native.send(JSON.stringify({ protocolVersion: '1.8.0', type: 'subscribe', subscriptionId: 1, agentId: 'agent',
    message: { protocolVersion: '1.8.0', type: 'negotiate' } }));
  await expect.poll(() => received.find(message => message.type === 'closed')?.code, { timeout: 1500 }).toBe(1008);
  expect(opened).toEqual([]);
  expect(broker.activeStreamCount('alice')).toBe(0);
  expect(browser.native.readyState).toBe(1);
}, 10_000);

it('returns an explicit rejection when native recovery fails and leaves unowned routes untouched', async () => {
  const { broker, native } = await restoredFixture();
  native.onMessage(data => {
    const message = JSON.parse(data);
    if (message.type === 'rpc_request') native.send(JSON.stringify({ uplinkVersion: 2, type: 'rpc_response', requestId: message.requestId, status: 409, body: '{}' }));
  });
  const rejected = await broker.prepareUpgrade(new Request('https://relay.example/v1/sessions/agent/events', { headers: { origin: 'https://relay.example' } }));
  expect(rejected).toBeInstanceOf(Response);
  expect((rejected as Response).status).toBe(409);
  expect(await (rejected as Response).json()).toMatchObject({ code: 'session_attach_failed' });
  expect(await broker.handleRequest(new Request('https://relay.example/health'))).toBeUndefined();
  expect(await broker.prepareUpgrade(new Request('https://relay.example/v1/sessions/unowned/events'))).toBeUndefined();
}, 10_000);

it('counts request body bytes and rejects malformed JSON without issuing pairing credentials', async () => {
  const broker = createHostBroker({ origin: 'https://relay.example' }); close.push(() => broker.close());
  const request = (body: string) => new Request('https://relay.example/v1/remote/pairings', { method: 'POST', body });
  const tooLarge = await broker.handleRequest(request(JSON.stringify({ text: '界'.repeat(22_000) })));
  expect(tooLarge?.status).toBe(413);
  expect(await tooLarge!.json()).toMatchObject({ code: 'request_too_large' });
  expect((await broker.handleRequest(request('{')))!.status).toBe(400);
  expect(broker.snapshot().keys).toEqual([]);
}, 10_000);

it('keeps the persisted shared native request identity byte compatible', () => {
  const sharing = new HostSharing(undefined, () => {});
  sharing.set('host', 'bob', 'Bob', 1);
  expect(sharing.reserve('host', 'bob', 'codex', 'request-1', 'fingerprint').nativeRequestId).toBe(
    '8346efd1-2290-54f4-8c75-c7ca87fe6310',
  );
}, 10_000);

it('limits the streams of one account below the Host limit and says what frees a slot', async () => {
  const { broker, native } = await restoredFixture();
  native.onMessage(data => {
    const message = JSON.parse(data);
    if (message.type === 'rpc_request') native.send(JSON.stringify({ uplinkVersion: 2, type: 'rpc_response', requestId: message.requestId, status: 200,
      body: '{"agentId":"agent","nativeSessionId":"native-session"}' }));
    if (message.type === 'stream_open') native.send(JSON.stringify({ uplinkVersion: 2, type: 'stream_opened', streamId: message.streamId }));
  });
  const prepare = (subject: string) => broker.prepareUpgrade(new Request('https://relay.example/v1/sessions/agent/events', { headers: { origin: 'https://relay.example' } }),
    { principalSubject: () => subject });
  const browsers = await Promise.all(Array.from({ length: 64 }, async () => {
    const preparation = await prepare('alice');
    if (!preparation || preparation instanceof Response) throw new Error('An account was refused below its stream limit');
    const pair = transportPair(); preparation.accept(pair.server); return pair;
  }));
  await Promise.resolve();
  expect(browsers.filter(pair => pair.native.readyState === 1)).toHaveLength(64);
  const refused = await prepare('alice');
  if (!(refused instanceof Response)) throw new Error('A full account accepted another stream');
  expect(refused.status).toBe(429);
  expect(await refused.json()).toMatchObject({ code: 'session_stream_capacity', error: expect.stringContaining('limit 64') });
  // Another account on the same Host is unaffected.
  const other = await prepare('bob');
  expect(other && !(other instanceof Response)).toBe(true);
}, 10_000);

it('limits concurrently prepared streams at acceptance without reserving abandoned preparations', async () => {
  const { broker, native } = await restoredFixture();
  let opened = 0;
  native.onMessage(data => {
    const message = JSON.parse(data);
    if (message.type === 'rpc_request') native.send(JSON.stringify({ uplinkVersion: 2, type: 'rpc_response', requestId: message.requestId, status: 200,
      body: '{"agentId":"agent","nativeSessionId":"native-session"}' }));
    if (message.type === 'stream_open') {
      opened += 1;
      native.send(JSON.stringify({ uplinkVersion: 2, type: 'stream_opened', streamId: message.streamId }));
    }
  });
  const prepare = () => broker.prepareUpgrade(new Request('https://relay.example/v1/sessions/agent/events', { headers: { origin: 'https://relay.example' } }));
  await Promise.all(Array.from({ length: 129 }, prepare));
  const preparations = await Promise.all(Array.from({ length: 129 }, prepare));
  const browsers = preparations.map(preparation => {
    if (!preparation || preparation instanceof Response) throw new Error('Unaccepted preparations consumed stream capacity');
    const pair = transportPair(); preparation.accept(pair.server); return pair;
  });
  await Promise.resolve();
  expect(opened).toBe(128);
  expect(browsers.filter(pair => pair.native.readyState === 1)).toHaveLength(128);
  expect(browsers[128]!.native.closeCode).toBe(1013);
  const refused = await prepare();
  if (!(refused instanceof Response)) throw new Error('A full Host accepted another stream');
  expect(refused.status).toBe(429);
  expect(await refused.json()).toMatchObject({ code: 'session_stream_capacity', error: expect.stringContaining('limit 128') });
  browsers[0]!.native.close();
  const next = await prepare();
  if (!next || next instanceof Response) throw new Error('Closed stream capacity was not released');
  const replacement = transportPair(); next.accept(replacement.server);
  await Promise.resolve();
  expect(opened).toBe(129);
  expect(replacement.native.readyState).toBe(1);
}, 10_000);

function deferred<T>() {
  let resolve!: (value: T) => void; let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

it('waits for a durable quota reservation before native creation and releases the gate before the Host replies', async () => {
  let held: ReturnType<typeof deferred<void>> | undefined;
  const entered = deferred<void>();
  const { broker, native } = await restoredFixture({ ownerSubject: 'alice', onStateChange: () => {
    if (held) { entered.resolve(); return held.promise; }
  } });
  await broker.manageShares('alice', 'host', 'share', 'bob', 'Bob', 1);
  const calls: Array<{ requestId: string }> = [];
  const received = deferred<void>();
  native.onMessage(data => { const message = JSON.parse(data); if (message.type === 'rpc_request') { calls.push(message); received.resolve(); } });
  held = deferred<void>();
  const result = broker.handleRequest(new Request('https://relay.example/v1/remote/hosts/host/create', {
    method: 'POST', body: JSON.stringify({ providerId: 'codex', operationId: operationOne }),
  }), { principalSubject: () => 'bob' });
  await entered.promise;
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(calls).toHaveLength(0);
  held.resolve(); held = undefined;
  await received.promise;
  await broker.manageShares('alice', 'host', 'share', 'eve', 'Eve', 1);
  expect(broker.canAccessHost('host', 'eve')).toBe(true);
  native.send(JSON.stringify({ uplinkVersion: 2, type: 'rpc_response', requestId: calls[0]!.requestId,
    status: 200, body: '{"agentId":"new-agent","nativeSessionId":"new-native"}' }));
  expect((await result)?.status).toBe(200);
}, 10_000);

it('fails closed when a quota commit fails without creating a native session', async () => {
  let fail = false; let calls = 0;
  const { broker, native } = await restoredFixture({ ownerSubject: 'alice', onStateChange: async () => {
    if (fail) throw new Error('Storage unavailable');
  } });
  await broker.manageShares('alice', 'host', 'share', 'bob', 'Bob', 1);
  native.onMessage(data => { if (JSON.parse(data).type === 'rpc_request') calls += 1; });
  fail = true;
  const result = await broker.handleRequest(new Request('https://relay.example/v1/remote/hosts/host/create', {
    method: 'POST', body: JSON.stringify({ providerId: 'codex', operationId: operationOne }),
  }), { principalSubject: () => 'bob' });
  expect(result?.status).toBe(503);
  expect(calls).toBe(0);
  expect(broker.canAccessHost('host', 'bob')).toBe(false);
}, 10_000);

it('never exposes a new share while its commit is pending or after it fails', async () => {
  const held = deferred<void>(); const entered = deferred<void>(); let hold = false;
  const { broker } = await restoredFixture({ ownerSubject: 'alice', onStateChange: () => {
    if (hold) { entered.resolve(); return held.promise; }
  } });
  hold = true;
  const outcome = Promise.resolve(broker.manageShares('alice', 'host', 'share', 'bob', 'Bob', 1)).catch(error => error);
  await entered.promise;
  expect(broker.canAccessHost('host', 'bob')).toBe(false);
  expect(broker.visibleHosts('bob')).toEqual([]);
  held.reject(new Error('Storage unavailable'));
  expect(await outcome).toBeInstanceOf(Error);
  expect(broker.canAccessHost('host', 'bob')).toBe(false);
  expect((await broker.handleRequest(new Request('https://relay.example/v1/remote/hosts/host/catalog?providerId=codex'),
    { principalSubject: () => 'bob' }))?.status).toBe(503);
}, 10_000);

it('does not publish pending permission changes after the broker closes', async () => {
  const held = deferred<void>(); const entered = deferred<void>(); let hold = false;
  const { broker } = await restoredFixture({ ownerSubject: 'alice', onStateChange: () => {
    if (hold) { entered.resolve(); return held.promise; }
  } });
  hold = true;
  const changing = broker.manageShares('alice', 'host', 'share', 'bob', 'Bob', 1).catch(error => error);
  await entered.promise; broker.close(); held.resolve();
  expect(await changing).toBeInstanceOf(Error);
  expect(broker.snapshot().sharing?.grants).toEqual([]);
}, 10000);

it('does not acknowledge or publish failed asynchronous Host registration', async () => {
  const held = deferred<void>(); const entered = deferred<void>(); const frames: string[] = [];
  const broker = createHostBroker({ origin: 'https://relay.example', ownerSubject: 'alice', durable: true,
    initialState: restoredState, now: () => 10_000, onStateChange: () => { entered.resolve(); return held.promise; } });
  close.push(() => broker.close());
  const prepared = await broker.prepareUpgrade(new Request('https://relay.example/ws/remote-host?control=1', { headers: { authorization: 'Bearer arc_fixture' } }));
  if (!prepared || prepared instanceof Response) throw new Error('Host preparation failed');
  const pair = transportPair(); pair.native.onMessage(data => { frames.push(data); }); prepared.accept(pair.server);
  const receiving = Promise.all([...pair.server.messages].map(listener => listener('{"uplinkVersion":2,"type":"register","installationId":"restored-installation","name":"Changed name","providers":[{"providerId":"codex","displayName":"Codex"}]}', false)));
  await entered.promise;
  expect(frames).toEqual([]); expect(broker.visibleHosts('alice')[0]).toMatchObject({ online: false, name: 'Restored Host' });
  held.reject(new Error('Failed durable registration'));
  await receiving;
  expect(frames).toEqual([]); expect(pair.native.readyState).toBe(3); expect(broker.visibleHosts('alice')).toEqual([]);
}, 10000);

it('closes live streams and stops forwarding when a sharing commit fails', async () => {
  let fail = false;
  const initialState: RemoteHostBrokerState = { ...restoredState,
    bindings: restoredState.bindings.map(binding => ({ ...binding, creatorSubject: 'bob' })),
    sharing: { grants: [{ hostId: 'host', subject: 'bob', label: 'Bob', sessionLimit: 1, revoked: false }], reservations: [] } };
  const { broker, native } = await restoredFixture({ ownerSubject: 'alice', initialState, onStateChange: async () => { if (fail) throw new Error('Write failed'); } });
  let streamId = ''; let forwarded = 0; const opened = deferred<void>();
  native.onMessage(data => {
    const message = JSON.parse(data);
    if (message.type === 'rpc_request') native.send(JSON.stringify({ uplinkVersion: 2, type: 'rpc_response', requestId: message.requestId, status: 200, body: '{"agentId":"agent","nativeSessionId":"native-session"}' }));
    if (message.type === 'stream_open') { streamId = message.streamId; native.send(JSON.stringify({ uplinkVersion: 2, type: 'stream_opened', streamId })); opened.resolve(); }
    if (message.type === 'stream_message') forwarded += 1;
  });
  const prepared = await broker.prepareUpgrade(new Request('https://relay.example/v1/sessions/agent/events', { headers: { origin: 'https://relay.example' } }), { principalSubject: () => 'bob' });
  if (!prepared || prepared instanceof Response) throw new Error('Shared stream failed');
  const delivered = deferred<void>();
  const browser = transportPair(); const received: string[] = []; browser.native.onMessage(data => { received.push(data); delivered.resolve(); }); prepared.accept(browser.server);
  await opened.promise; await Promise.resolve();
  native.send(JSON.stringify({ uplinkVersion: 2, type: 'stream_message', streamId, message: 'before' }));
  await delivered.promise; expect(received).toEqual(['before']);
  fail = true; await expect(broker.manageShares('alice', 'host', 'share', 'eve', 'Eve', 1)).rejects.toThrow();
  expect(browser.native.readyState).toBe(3); expect(broker.canAccessHost('host', 'eve')).toBe(false);
  expect(received).toEqual(['before']); expect(forwarded).toBe(0);
}, 10000);

it('does not restore a creation ledger entry after a concurrent device revocation', async () => {
  const held = deferred<void>(); const entered = deferred<void>(); let hold = true;
  const { broker, native } = await restoredFixture({ ownerSubject: 'alice', durable: true, onStateChange: state => {
    if (hold && state.bindings.some(binding => binding.agentId === 'new-agent')) { hold = false; entered.resolve(); return held.promise; }
  } });
  native.onMessage(data => { const message = JSON.parse(data); if (message.type === 'rpc_request') native.send(JSON.stringify({
    uplinkVersion: 2, type: 'rpc_response', requestId: message.requestId, status: 200, body: '{"agentId":"new-agent","nativeSessionId":"new-native"}',
  })); });
  const post = (action: string, body: unknown) => broker.handleRequest(new Request('https://relay.example/v1/remote/hosts/host/' + action, {
    method: 'POST', body: JSON.stringify(body),
  }), { principalSubject: () => 'alice' });
  const creating = post('create', { providerId: 'codex', operationId: operationOne }); await entered.promise;
  const revoking = post('revoke', {});
  await new Promise(resolve => setTimeout(resolve, 20)); held.resolve();
  expect((await revoking)?.status).toBe(200); await creating;
  expect(broker.snapshot().hosts).toEqual([]); expect(broker.snapshot().bindings).toEqual([]); expect(broker.snapshot().creations).toEqual([]);
}, 10000);

it('purges durable previews atomically when their Host is revoked', async () => {
  const initialState: RemoteHostBrokerState = { ...restoredState, previews: [{ hostId: 'host', pendingRemovals: [], snapshot: {
    epoch: 'controller', revision: 1, registrations: [{ id: 'preview', target: 'http://127.0.0.1:5173', status: 'active', createdAt: 1,
      expiresAt: 20_000, revision: 1, pathMode: 'strip', sources: [{ sessionId: 'session', itemId: 'item' }] }],
  } }] };
  let saved: RemoteHostBrokerState | undefined;
  const { broker } = await restoredFixture({ ownerSubject: 'alice', durable: true, initialState, onStateChange(state) { saved = structuredClone(state); } });
  const response = await broker.handleRequest(new Request('https://relay.example/v1/remote/hosts/host/revoke', { method: 'POST', body: '{}' }),
    { principalSubject: () => 'alice' });
  expect(response?.status).toBe(200);
  expect(saved?.hosts).toEqual([]); expect(saved?.previews).toEqual([]); expect(broker.snapshot().previews).toEqual([]);
  const { createHostedRelay, emptyRelayState } = await import('./index.js');
  const auth = { origin: 'https://relay.example', issuer: 'https://gateway.example', secret: 'preview-revoke-secret-01234567890123456789' };
  const restored = emptyRelayState(auth);
  restored.tenants.push({ subject: 'alice', namespace: '7c1c385902e0ae7f484f5274fbad49131a97fc0771fac9b71f56d093232f49cd', broker: saved! });
  const runtime = createHostedRelay({ ...auth, storage: { initial: restored, async commit() {} }, scheduler: { schedule() {}, cancel() {} } });
  close.push(() => runtime.close());
  expect((await runtime.fetch(new Request(auth.origin + '/health')))?.status).toBe(200);
}, 10000);

it('rejects a queued share after revocation instead of restoring access', async () => {
  const entered = deferred<void>(); const held = deferred<void>();
  const { broker } = await restoredFixture({ ownerSubject: 'alice', durable: true, onStateChange: state => {
    if (state.hosts.length === 0) { entered.resolve(); return held.promise; }
  } });
  const revoking = broker.handleRequest(new Request('https://relay.example/v1/remote/hosts/host/revoke', { method: 'POST', body: '{}' }), { principalSubject: () => 'alice' });
  await entered.promise;
  const sharing = broker.manageShares('alice', 'host', 'share', 'bob', 'Bob', 1).catch(error => error);
  held.resolve();
  expect((await revoking)?.status).toBe(200);
  expect(await sharing).toBeInstanceOf(Error);
  expect(broker.snapshot().sharing?.grants).toEqual([]);
});

it('binds a temporary credential to only one installation during concurrent registration', async () => {
  const held = deferred<void>(); const entered = deferred<void>(); let commits = 0;
  const initialState = { ...restoredState, hosts: [], bindings: [], keys: restoredState.keys.map(([hash, value]) => [hash, { expires: value.expires }] as RemoteHostBrokerState['keys'][number]) };
  const broker = createHostBroker({ origin: 'https://relay.example', durable: true, initialState, now: () => 10000,
    onStateChange: async () => { if (++commits === 1) { entered.resolve(); await held.promise; } } });
  close.push(() => broker.close());
  const prepare = () => broker.prepareUpgrade(new Request('https://relay.example/ws/remote-host?control=1', { headers: { authorization: 'Bearer arc_fixture' } }));
  const first = await prepare(); const second = await prepare();
  if (!first || first instanceof Response || !second || second instanceof Response) throw new Error('Known key rejected');
  const a = transportPair(); const b = transportPair(); first.accept(a.server); second.accept(b.server);
  const registered = deferred<void>(); a.native.onMessage(data => { if (JSON.parse(data).type === 'registered') registered.resolve(); });
  const sendRegister = (pair: ReturnType<typeof transportPair>, installationId: string) => Promise.all([...pair.server.messages].map(listener => listener(JSON.stringify({
    uplinkVersion: 2, type: 'register', installationId, name: installationId, providers: [{ providerId: 'codex', displayName: 'Codex' }],
  }), false)));
  const receivingA = sendRegister(a, 'installation-a'); await entered.promise;
  const receivingB = sendRegister(b, 'installation-b'); held.resolve();
  await Promise.all([receivingA, receivingB, registered.promise]);
  expect(b.native.closeCode).toBe(1008);
  expect(broker.snapshot().hosts.map(host => host.installationId)).toEqual(['installation-a']);
}, 10000);

it.each(['create', 'attach'])('reserves the last binding slot before concurrent native %s and persists a restorable snapshot', async action => {
  const initialState: RemoteHostBrokerState = { ...restoredState, bindings: Array.from({ length: 4095 }, (_, index) => ({
    hostId: 'host', providerId: 'codex', agentId: `saved-agent-${index}`, nativeSessionId: `saved-native-${index}`,
  })) };
  let saved: RemoteHostBrokerState | undefined;
  const { broker, native } = await restoredFixture({ initialState, ownerSubject: 'alice', onStateChange(state) { saved = structuredClone(state); } });
  const calls: Array<{ requestId: string }> = []; const entered = deferred<void>();
  native.onMessage(data => { const message = JSON.parse(data); if (message.type === 'rpc_request') { calls.push(message); entered.resolve(); } });
  const request = (id: string, operationId: string) => broker.handleRequest(new Request(`https://relay.example/v1/remote/hosts/host/${action}`, {
    method: 'POST', body: JSON.stringify({ providerId: 'codex', ...(action === 'create' ? { operationId } : {}), nativeSessionId: `native-${id}` }),
  }), { principalSubject: () => 'alice' });
  const first = request('first', operationOne); await entered.promise;
  const second = request('second', operationTwo);
  await new Promise(resolve => setTimeout(resolve, 20));
  const admitted = calls.length;
  for (const [index, call] of calls.entries()) native.send(JSON.stringify({ uplinkVersion: 2, type: 'rpc_response', requestId: call.requestId,
    status: 200, body: JSON.stringify({ agentId: `new-agent-${index}`, nativeSessionId: index === 0 ? 'native-first' : 'native-second' }) }));
  const responses = await Promise.all([first, second]);
  expect(responses.map(response => response?.status)).toEqual([200, 429]); expect(admitted).toBe(1);
  expect(saved?.bindings).toHaveLength(4096);
  const { createHostedRelay, emptyRelayState } = await import('./index.js');
  const auth = { origin: 'https://relay.example', issuer: 'https://gateway.example', secret: 'capacity-restore-secret-01234567890123456789' };
  const restored = emptyRelayState(auth);
  restored.tenants.push({ subject: 'alice', namespace: '7c1c385902e0ae7f484f5274fbad49131a97fc0771fac9b71f56d093232f49cd', broker: saved! });
  const runtime = createHostedRelay({ ...auth, storage: { initial: restored, async commit() {} }, scheduler: { schedule() {}, cancel() {} } });
  close.push(() => runtime.close());
  expect((await runtime.fetch(new Request(auth.origin + '/health')))?.status).toBe(200);
}, 10000);

it('releases an in-flight binding slot after a native rejection so the denied request can retry', async () => {
  const initialState: RemoteHostBrokerState = { ...restoredState, bindings: Array.from({ length: 4095 }, (_, index) => ({
    hostId: 'host', providerId: 'codex', agentId: `saved-agent-${index}`, nativeSessionId: `saved-native-${index}`,
  })) };
  const { broker, native } = await restoredFixture({ initialState });
  const entered = deferred<void>(); const calls: Array<{ requestId: string }> = [];
  native.onMessage(data => { const message = JSON.parse(data); if (message.type === 'rpc_request') { calls.push(message); entered.resolve(); } });
  const request = (operationId: string) => broker.handleRequest(new Request('https://relay.example/v1/remote/hosts/host/create', {
    method: 'POST', body: JSON.stringify({ providerId: 'codex', operationId }),
  }));
  const first = request(operationOne); await entered.promise;
  const rejected = await request(operationTwo); expect(rejected?.status).toBe(429);
  native.send(JSON.stringify({ uplinkVersion: 2, type: 'rpc_response', requestId: calls[0]!.requestId, status: 400, body: '{"code":"invalid_request"}' }));
  expect((await first)?.status).toBe(400);
  const retry = request(operationTwo);
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(calls).toHaveLength(2);
  native.send(JSON.stringify({ uplinkVersion: 2, type: 'rpc_response', requestId: calls[1]!.requestId, status: 200,
    body: '{"agentId":"retried-agent","nativeSessionId":"retried-native"}' }));
  expect((await retry)?.status).toBe(200); expect(broker.snapshot().bindings).toHaveLength(4096);
}, 10000);

it('does not expose Controller folder browsing to a shared session user', async () => {
  const broker = createHostBroker({ origin: 'https://relay.example', ownerSubject: 'alice', initialState: { ...restoredState,
    sharing: { grants: [{ hostId: 'host', subject: 'bob', label: 'Bob', sessionLimit: 1, revoked: false }], reservations: [] } } });
  close.push(() => broker.close());
  const result = await broker.handleRequest(new Request('https://relay.example/v1/remote/hosts/host/workspace-folders?providerId=codex'), { principalSubject: () => 'bob' });
  expect(result?.status).toBe(403);
  expect(await result!.json()).toMatchObject({ code: 'owner_required' });
  const create = await broker.handleRequest(new Request('https://relay.example/v1/remote/hosts/host/workspace-folders/create', {
    method: 'POST', body: JSON.stringify({ providerId: 'codex', parentPath: '/workspace', name: 'project' }),
  }), { principalSubject: () => 'bob' });
  expect(create?.status).toBe(403);
  expect(await create!.json()).toMatchObject({ code: 'owner_required' });
});


it.each([
  ['/v1/remote/hosts/host/attach', { providerId: 'codex', nativeSessionId: 'native-session' }, 'session_attach_timeout'],
  ['/v1/remote/hosts/host/catalog?providerId=codex', undefined, 'host_read_timeout'],
  ['/v1/remote/hosts/host/create', { providerId: 'codex', operationId: operationOne }, 'session_create_pending'],
] as const)('classifies the deadline for %s without claiming native failure', async (path, body, code) => {
  const { broker } = await restoredFixture({ rpcTimeoutMs: 20 });
  const response = await broker.handleRequest(new Request(`https://relay.example${path}`, body ? {
    method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' },
  } : undefined));
  expect(response?.status).toBe(504);
  const error = await response!.json();
  expect(error).toMatchObject({ code, ...(code === 'session_create_pending' ? {} : { requestId: expect.any(String) }) });
  if (code === 'session_attach_timeout') expect(error.error).toContain('may still be opening');
  if (code === 'host_read_timeout') expect(error.error).not.toContain('operation outcome');
});

it.each(['native_file_limit', 'native_runtime_unavailable', 'native_session_unavailable', 'native_resume_timeout', 'native_history_timeout', 'session_in_use', 'local_execution_policy'])
  ('preserves the safe recovery reason %s after Host registration', async code => {
    const { broker, native } = await restoredFixture();
    native.onMessage(data => {
      const message = JSON.parse(data);
      if (message.type === 'rpc_request') native.send(JSON.stringify({ uplinkVersion: 2, type: 'rpc_response', requestId: message.requestId,
        status: code === 'native_session_unavailable' ? 404 : code === 'session_in_use' ? 409 : code === 'local_execution_policy' ? 403 : 503,
        body: JSON.stringify({ code, error: 'untrusted native details arc_secret /private/path' }) }));
    });
    const response = await broker.handleRequest(new Request('https://relay.example/v1/sessions/agent/snapshot'));
    expect(response?.status).toBe(code === 'native_session_unavailable' ? 404 : code === 'session_in_use' ? 409 : code === 'local_execution_policy' ? 403 : 503);
    const error = await response!.json();
    expect(error.code).toBe(code);
    expect(error.error).not.toMatch(/arc_secret|private\/path/);
    expect(error.requestId).toEqual(expect.any(String));
  });

it('allows bounded image chunks without consuming the session control message budget', async () => {
  const { broker, native } = await restoredFixture();
  let received = 0;
  let opened!: () => void;
  const ready = new Promise<void>(resolve => { opened = resolve; });
  native.onMessage(data => {
    const message = JSON.parse(data);
    if (message.type === 'rpc_request') native.send(JSON.stringify({ uplinkVersion: 2, type: 'rpc_response', requestId: message.requestId, status: 200, body: '{"agentId":"agent","nativeSessionId":"native-session"}' }));
    if (message.type === 'stream_open') { native.send(JSON.stringify({ uplinkVersion: 2, type: 'stream_opened', streamId: message.streamId })); queueMicrotask(opened); }
    if (message.type === 'stream_message') received += 1;
  });
  const prepared = await broker.prepareUpgrade(new Request('https://relay.example/v1/sessions/agent/events', { headers: { origin: 'https://relay.example' } }));
  if (!prepared || prepared instanceof Response) throw new Error('Session unavailable');
  const browser = transportPair(); prepared.accept(browser.server); await ready;
  const contentBase64 = Buffer.alloc(32768).toString('base64');
  for (let index = 0; index < 320; index += 1) {
    browser.native.send(JSON.stringify({ protocolVersion: '1.8.0', type: 'image_upload_chunk', payload: { requestId: String(index), agentId: 'agent', uploadId: 'u', offset: index * 32768, contentBase64 } }));
    await Promise.resolve();
  }
  browser.native.send(JSON.stringify({ protocolVersion: '1.8.0', type: 'cancel', payload: { requestId: 'cancel', agentId: 'agent', operationId: operationOne } }));
  await Promise.resolve(); await Promise.resolve();
  expect(browser.native.readyState).toBe(1);
  // Image chunks and the cancel are mutations without a grant: the Relay answers them and none reaches the Controller.
  expect(received).toBe(0);
  browser.native.send(JSON.stringify({ protocolVersion: '1.8.0', type: 'image_upload_chunk', payload: { contentBase64: 'a'.repeat(48 * 1024) } }));
  await Promise.resolve();
  expect(browser.native.closeCode).toBe(1008);
}, 10_000);

it('counts resource resolutions and reads in the resource budget, not the control message budget', async () => {
  const { broker, native } = await restoredFixture();
  let received = 0;
  let opened!: () => void;
  const ready = new Promise<void>(resolve => { opened = resolve; });
  native.onMessage(data => {
    const message = JSON.parse(data);
    if (message.type === 'rpc_request') native.send(JSON.stringify({ uplinkVersion: 2, type: 'rpc_response', requestId: message.requestId, status: 200, body: '{"agentId":"agent","nativeSessionId":"native-session"}' }));
    if (message.type === 'stream_open') { native.send(JSON.stringify({ uplinkVersion: 2, type: 'stream_opened', streamId: message.streamId })); queueMicrotask(opened); }
    if (message.type === 'stream_message') received += 1;
  });
  const prepared = await broker.prepareUpgrade(new Request('https://relay.example/v1/sessions/agent/events', { headers: { origin: 'https://relay.example' } }));
  if (!prepared || prepared instanceof Response) throw new Error('Session unavailable');
  const browser = transportPair(); prepared.accept(browser.server); await ready;
  for (let index = 0; index < 200; index += 1) {
    browser.native.send(JSON.stringify({ protocolVersion: '1.8.0', type: 'resource_resolve_request', payload: { requestId: `resolve-${index}`, agentId: 'agent', locator: `./image-${index}.png` } }));
    browser.native.send(JSON.stringify({ protocolVersion: '1.8.0', type: 'resource_request', payload: { requestId: `read-${index}`, agentId: 'agent', resourceId: `resource-${index}` } }));
    await Promise.resolve();
  }
  for (let index = 0; index < 120; index += 1) browser.native.send(JSON.stringify({ protocolVersion: '1.8.0', type: 'cancel', payload: { requestId: `cancel-${index}`, agentId: 'agent', operationId: operationOne } }));
  await Promise.resolve(); await Promise.resolve();
  expect(browser.native.readyState).toBe(1);
  // The 120 cancels are mutations without a grant: the Relay answers them and only the 400 reads reach the Controller.
  expect(received).toBe(400);
  browser.native.send(JSON.stringify({ protocolVersion: '1.8.0', type: 'cancel', payload: { requestId: 'cancel-over', agentId: 'agent', operationId: operationOne } }));
  await Promise.resolve();
  expect(browser.native.closeCode).toBe(1008);
}, 10_000);

it('authorizes source references before quota reservation and binds create identity to the source', async () => {
  const state = structuredClone(restoredState);
  state.bindings.push({ hostId: 'host', providerId: 'codex', nativeSessionId: 'bob-source', agentId: 'bob-agent', creatorSubject: 'bob' });
  const { broker, native } = await restoredFixture({ initialState: state, ownerSubject: 'alice' });
  await broker.manageShares('alice', 'host', 'share', 'bob', 'Bob', 2);
  const calls: any[] = [];
  native.onMessage(data => {
    const message = JSON.parse(data); if (message.type !== 'rpc_request') return;
    calls.push(message);
    native.send(JSON.stringify({ uplinkVersion: 2, type: 'rpc_response', requestId: message.requestId, status: 200,
      body: JSON.stringify({ agentId: 'side-agent', nativeSessionId: 'side-native' }) }));
  });
  const create = (sourceNativeSessionId: unknown, subject = 'bob') => broker.handleRequest(new Request('https://relay.example/v1/remote/hosts/host/create', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ providerId: 'codex', operationId: operationOne, sourceNativeSessionId }),
  }), { principalSubject: () => subject });
  expect((await create('native-session'))?.status).toBe(403);
  expect((await create('unknown'))?.status).toBe(403);
  expect(calls).toHaveLength(0);
  expect(await broker.manageShares('alice', 'host', 'shares')).toMatchObject({ shares: [{ subject: 'bob', used: 0 }] });
  expect((await create('bob-source'))?.status).toBe(200);
  expect(JSON.parse(calls[0].body)).toMatchObject({ sourceNativeSessionId: 'bob-source' });
  expect((await create('bob-source'))?.status).toBe(200);
  expect(calls).toHaveLength(1);
  expect((await create('side-native'))?.status).toBe(409);
});

it.each(['side', 'ask', 'edit'] as const)('recovers a baseline owner %s creation with implicit or redundant explicit provenance without native replay', async kind => {
  const settings = kind === 'edit' ? { editNativeSessionId: 'native-session', editTurnId: 'turn', editMessageId: 'message' }
    : { conversationKind: kind, sourceNativeSessionId: 'native-session' };
  const state = structuredClone(restoredState);
  state.hosts[0]!.providers[0]!.promptEditing = true;
  state.bindings.push({ hostId: 'host', providerId: 'codex', nativeSessionId: 'created-native', agentId: 'created-agent' });
  state.creations.push([JSON.stringify(['host', 'codex', operationOne]), {
    fingerprint: JSON.stringify({ providerId: 'codex', cwd: null, workspaceId: null, model: null, reasoningEffort: null, planning: null, ...settings }),
    agentId: 'created-agent',
  }]);
  const { broker, native } = await restoredFixture({ initialState: state, ownerSubject: 'alice' });
  const paths: string[] = [];
  native.onMessage(data => {
    const message = JSON.parse(data); if (message.type !== 'rpc_request') return;
    paths.push(message.path);
    native.send(JSON.stringify({ uplinkVersion: 2, type: 'rpc_response', requestId: message.requestId, status: 200,
      body: JSON.stringify({ agentId: 'created-agent', nativeSessionId: 'created-native' }) }));
  });
  const create = (extra: Record<string, unknown> = {}) => broker.handleRequest(new Request('https://relay.example/v1/remote/hosts/host/create', {
    method: 'POST', body: JSON.stringify({ providerId: 'codex', operationId: operationOne, ...settings, ...extra }),
  }), { principalSubject: () => 'alice' });
  for (const extra of [{}, { creationSource: { providerId: 'codex', nativeSessionId: 'native-session' } }]) {
    const response = await create(extra);
    expect(response?.status, await response?.clone().text()).toBe(200);
    expect(await response!.json()).toEqual({ agentId: 'created-agent', nativeSessionId: 'created-native' });
  }
  expect((await create({ cwd: '/changed' }))?.status).toBe(409);
  expect((await create({ creationSource: { providerId: 'codex', nativeSessionId: 'different' } }))?.status).toBe(400);
  expect(paths).toEqual(['/remote/attach']);
}, 5000);

it.each(['side', 'ask', 'edit'] as const)('preserves baseline shared %s completed and unresolved reservations without native replay', async kind => {
  for (const completed of [true, false]) {
    const settings = kind === 'edit' ? { editNativeSessionId: 'native-session', editTurnId: 'turn', editMessageId: 'message' }
      : { conversationKind: kind, sourceNativeSessionId: 'native-session' };
    const state = structuredClone(restoredState);
    state.hosts[0]!.providers[0]!.promptEditing = true;
    state.bindings[0]!.creatorSubject = 'bob';
    if (completed) state.bindings.push({ hostId: 'host', providerId: 'codex', nativeSessionId: 'created-native', agentId: 'created-agent', creatorSubject: 'bob' });
    state.sharing = { grants: [{ hostId: 'host', subject: 'bob', label: 'Bob', sessionLimit: 2, revoked: false }], reservations: [{
      key: JSON.stringify(['host', 'bob', 'codex', operationOne]), hostId: 'host', subject: 'bob',
      fingerprint: JSON.stringify({ providerId: 'codex', ...settings }), nativeRequestId: operationTwo,
      ...(completed ? { agentId: 'created-agent' } : {}),
    }] };
    const { broker, native } = await restoredFixture({ initialState: state, ownerSubject: 'alice' });
    const paths: string[] = [];
    native.onMessage(data => {
      const message = JSON.parse(data); if (message.type !== 'rpc_request') return;
      paths.push(message.path);
      native.send(JSON.stringify({ uplinkVersion: 2, type: 'rpc_response', requestId: message.requestId, status: 200,
        body: JSON.stringify({ agentId: 'created-agent', nativeSessionId: 'created-native' }) }));
    });
    const create = (extra: Record<string, unknown> = {}) => broker.handleRequest(new Request('https://relay.example/v1/remote/hosts/host/create', {
      method: 'POST', body: JSON.stringify({ providerId: 'codex', operationId: operationOne, ...settings, ...extra }),
    }), { principalSubject: () => 'bob' });
    for (const extra of [{}, { creationSource: { providerId: 'codex', nativeSessionId: 'native-session' } }]) {
      const response = await create(extra);
      expect(response?.status, await response?.clone().text()).toBe(completed ? 200 : 409);
      expect(await response!.json()).toMatchObject(completed ? { agentId: 'created-agent', nativeSessionId: 'created-native' } : { code: 'creation_outcome_unknown' });
    }
    expect((await create({ cwd: '/changed' }))?.status).toBe(409);
    expect((await create({ creationSource: { providerId: 'codex', nativeSessionId: 'different' } }))?.status).toBe(400);
    expect(paths).toEqual(completed ? ['/remote/attach'] : []);
  }
}, 10000);

it.each(['alice', 'bob'])('retains actual snapshot provenance conflicts for a persisted %s creation without native replay', async subject => {
  const state = structuredClone(restoredState);
  state.bindings[0]!.creatorSubject = subject;
  state.bindings.push({ hostId: 'host', providerId: 'codex', nativeSessionId: 'other-source', agentId: 'other-agent', creatorSubject: subject },
    { hostId: 'host', providerId: 'codex', nativeSessionId: 'created-native', agentId: 'created-agent', creatorSubject: subject });
  const creationSource = { providerId: 'codex', nativeSessionId: 'native-session' };
  if (subject === 'alice') state.creations.push([JSON.stringify(['host', 'codex', operationOne]), {
    fingerprint: JSON.stringify({ providerId: 'codex', cwd: null, workspaceId: null, model: null, reasoningEffort: null, planning: null, creationSource }),
    agentId: 'created-agent',
  }]);
  else state.sharing = { grants: [{ hostId: 'host', subject, label: 'Bob', sessionLimit: 2, revoked: false }], reservations: [{
    key: JSON.stringify(['host', subject, 'codex', operationOne]), hostId: 'host', subject,
    fingerprint: JSON.stringify({ providerId: 'codex', creationSource }), nativeRequestId: operationTwo, agentId: 'created-agent',
  }] };
  const { broker, native } = await restoredFixture({ initialState: state, ownerSubject: 'alice' });
  const paths: string[] = [];
  native.onMessage(data => {
    const message = JSON.parse(data); if (message.type !== 'rpc_request') return;
    paths.push(message.path);
    native.send(JSON.stringify({ uplinkVersion: 2, type: 'rpc_response', requestId: message.requestId, status: 200,
      body: JSON.stringify({ agentId: 'created-agent', nativeSessionId: 'created-native' }) }));
  });
  const create = (source: typeof creationSource) => broker.handleRequest(new Request('https://relay.example/v1/remote/hosts/host/create', {
    method: 'POST', body: JSON.stringify({ providerId: 'codex', operationId: operationOne, creationSource: source }),
  }), { principalSubject: () => subject });
  expect((await create(creationSource))?.status).toBe(200);
  const changed = await create({ providerId: 'codex', nativeSessionId: 'other-source' });
  expect(changed?.status).toBe(409);
  expect(await changed!.json()).toMatchObject({ code: subject === 'alice' ? 'request_conflict' : 'operation_conflict' });
  expect(paths).toEqual(['/remote/attach']);
}, 5000);

it('forwards explicit native takeover and public ownership errors through a previously opened binding',async()=>{
  const {broker,native}=await restoredFixture();
  const owner={kind:'native_cli',generation:'54f9039d-d511-4a28-a373-8b5b53f63963'};
  const calls:unknown[]=[];
  native.onMessage(data=>{
    const message=JSON.parse(data);if(message.type!=='rpc_request')return;
    calls.push(JSON.parse(message.body));
    native.send(JSON.stringify({uplinkVersion:2,type:'rpc_response',requestId:message.requestId,status:409,body:JSON.stringify({code:'native_session_owned',nativeOwner:{...owner,token:'private'}})}));
  });
  const response=await broker.handleRequest(new Request('https://relay.example/v1/remote/hosts/host/attach',{method:'POST',body:JSON.stringify({providerId:'codex',nativeSessionId:'native-session',takeOver:owner.generation})}));
  expect(response?.status).toBe(409);expect(await response!.json()).toMatchObject({code:'native_session_owned',nativeOwner:owner});
  expect(calls).toEqual([expect.objectContaining({takeOver:owner.generation})]);
},10000);

it('preserves a saved public binding when the Host has already opened the same native session under a new runtime identity', async () => {
  const { broker, native } = await restoredFixture();
  native.onMessage(data => {
    const message = JSON.parse(data);
    if (message.type !== 'rpc_request') return;
    native.send(JSON.stringify({ uplinkVersion: 2, type: 'rpc_response', requestId: message.requestId, status: 200,
      body: JSON.stringify({ agentId: 'background-runtime', nativeSessionId: 'native-session' }) }));
  });
  const response = await broker.handleRequest(new Request('https://relay.example/v1/remote/hosts/host/attach', {
    method: 'POST', body: JSON.stringify({ providerId: 'codex', nativeSessionId: 'native-session' }),
  }));
  expect(await response!.json()).toEqual({ agentId: 'agent', nativeSessionId: 'native-session' });
  expect(response!.status).toBe(200);
  expect(broker.snapshot().bindings).toEqual(restoredState.bindings);
});

it.each(['native', 'public-identity', 'runtime-identity', 'connection-identity'] as const)('rejects a conflicting %s while reconciling a Host runtime binding', async conflict => {
  const state = structuredClone(restoredState);
  state.bindings.push({ hostId: 'host', providerId: 'codex', nativeSessionId: 'other-native', agentId: 'other-agent' });
  const { broker, native } = await restoredFixture({ initialState: state });
  let calls = 0;
  native.onMessage(data => {
    const message = JSON.parse(data);
    if (message.type !== 'rpc_request') return;
    const input = JSON.parse(message.body); calls++;
    const agentId = conflict === 'public-identity' ? 'other-agent' : conflict === 'connection-identity' && calls > 1 ? 'changed-runtime' : 'background-runtime';
    native.send(JSON.stringify({ uplinkVersion: 2, type: 'rpc_response', requestId: message.requestId, status: 200,
      body: JSON.stringify({ agentId, nativeSessionId: conflict === 'native' ? 'wrong-native' : input.nativeSessionId }) }));
  });
  const attach = (id: string) => broker.handleRequest(new Request('https://relay.example/v1/remote/hosts/host/attach', {
    method: 'POST', body: JSON.stringify({ providerId: 'codex', nativeSessionId: id }),
  }));
  if (conflict === 'runtime-identity' || conflict === 'connection-identity') expect((await attach('native-session'))!.status).toBe(200);
  const response = await attach(conflict === 'runtime-identity' ? 'other-native' : 'native-session');
  expect(response!.status).toBe(409);
  expect(broker.snapshot().bindings).toEqual(state.bindings);
});

it.each(['resource_upload_chunk', 'resource_download_request'])('allows bounded %s traffic beyond the control message budget', async type => {
  const { broker, native } = await restoredFixture();
  let received = 0;
  let opened!: () => void;
  const ready = new Promise<void>(resolve => { opened = resolve; });
  native.onMessage(data => {
    const message = JSON.parse(data);
    if (message.type === 'rpc_request') native.send(JSON.stringify({ uplinkVersion: 2, type: 'rpc_response', requestId: message.requestId, status: 200, body: '{"agentId":"agent","nativeSessionId":"native-session"}' }));
    if (message.type === 'stream_open') { native.send(JSON.stringify({ uplinkVersion: 2, type: 'stream_opened', streamId: message.streamId })); queueMicrotask(opened); }
    if (message.type === 'stream_message') received += 1;
  });
  const prepared = await broker.prepareUpgrade(new Request('https://relay.example/v1/sessions/agent/events', { headers: { origin: 'https://relay.example' } }));
  if (!prepared || prepared instanceof Response) throw new Error('Session unavailable');
  const browser = transportPair(); prepared.accept(browser.server); await ready;
  const contentBase64 = Buffer.alloc(32768).toString('base64');
  for (let index = 0; index < 320; index += 1) {
    browser.native.send(JSON.stringify({ protocolVersion: PROTOCOL_VERSION, type, payload: { requestId: String(index), agentId: 'agent', offset: index * 32768, ...(type === 'resource_upload_chunk' ? {uploadId: 'u', contentBase64} : {resourceId: 'resource'}) } }));
    await Promise.resolve();
  }
  browser.native.send(JSON.stringify({ protocolVersion: PROTOCOL_VERSION, type: 'cancel', payload: { requestId: 'cancel', agentId: 'agent', operationId: operationOne } }));
  await Promise.resolve(); await Promise.resolve();
  expect(browser.native.readyState).toBe(1);
  // Mutations without a grant are answered by the Relay and never reach the Controller; reads are forwarded.
  expect(received).toBe(type === 'resource_upload_chunk' ? 0 : 320);
  browser.native.send(JSON.stringify({ protocolVersion: PROTOCOL_VERSION, type, payload: { contentBase64: 'a'.repeat(48 * 1024) } }));
  await Promise.resolve();
  expect(browser.native.closeCode).toBe(1008);
}, 10_000);

it('commits keep unchanged entries as the committed objects and never commit the objects the broker keeps changing', async () => {
  const states: RemoteHostBrokerState[] = [];
  // As the Relay does, a committed state is frozen, so a broker that changed one in place would throw here.
  const { broker } = await restoredFixture({ ownerSubject: 'alice', durable: true, onStateChange: state => { states.push(freeze(state, true)); } });
  await broker.manageShares('alice', 'host', 'share', 'bob', 'Bob', 1);
  await broker.manageShares('alice', 'host', 'share', 'carol', 'Carol', 2);
  await broker.manageShares('alice', 'host', 'revoke-share', 'bob');
  // Registration commits its own copy of the Host, which the next commit replaces with the broker's projection.
  const [shared, second, revoked] = states.slice(-3) as [RemoteHostBrokerState, RemoteHostBrokerState, RemoteHostBrokerState];
  expect(second.hosts).toBe(shared.hosts);
  expect(second.bindings).toBe(shared.bindings);
  expect(second.keys).toBe(shared.keys);
  expect(revoked.hosts).toBe(shared.hosts);
  expect(second.sharing!.grants[0]).toBe(shared.sharing!.grants[0]);
  expect(revoked.sharing!.grants[0]).not.toBe(second.sharing!.grants[0]);
  expect(revoked.sharing!.grants[1]).toBe(second.sharing!.grants[1]);
  expect(revoked.sharing!.grants.map(grant => [grant.subject, grant.revoked])).toEqual([['bob', true], ['carol', false]]);
});

it('marks the sessions a share recipient creates or reopens, and only those, for the Controller', async () => {
  const { broker, native } = await restoredFixture({ ownerSubject: 'alice', initialState: { ...restoredState,
    bindings: [...restoredState.bindings, { hostId: 'host', providerId: 'codex', nativeSessionId: 'bob-session', agentId: 'bob-agent', creatorSubject: 'bob' }],
    sharing: { grants: [{ hostId: 'host', subject: 'bob', label: 'Bob', sessionLimit: 2, revoked: false }], reservations: [] } } });
  const calls: Array<{ path: string; body: Record<string, unknown> }> = [];
  native.onMessage(data => {
    const message = JSON.parse(data);
    if (message.type !== 'rpc_request') return;
    const body = JSON.parse(message.body ?? '{}');
    calls.push({ path: message.path, body });
    native.send(JSON.stringify({ uplinkVersion: 2, type: 'rpc_response', requestId: message.requestId, status: 200,
      body: JSON.stringify({ agentId: message.sessionId ?? 'agent', nativeSessionId: body.nativeSessionId ?? `created-${calls.length}` }) }));
  });
  const post = (path: string, body: unknown, subject: string) => broker.handleRequest(new Request(`https://relay.example/v1/remote/hosts/host/${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), { principalSubject: () => subject });
  expect((await post('create', { providerId: 'codex', operationId: operationOne }, 'bob'))?.status).toBe(200);
  expect((await post('create', { providerId: 'codex', operationId: operationTwo }, 'alice'))?.status).toBe(200);
  expect((await post('attach', { providerId: 'codex', nativeSessionId: 'bob-session' }, 'bob'))?.status).toBe(200);
  expect((await post('attach', { providerId: 'codex', nativeSessionId: 'native-session' }, 'alice'))?.status).toBe(200);
  expect(calls.map(call => [call.path, call.body.shared ?? false])).toEqual([
    ['/remote/create', true], ['/remote/create', false], ['/remote/attach', true], ['/remote/attach', false],
  ]);
});

it('routes manual catalog listing reads and starts only for the Host owner', async () => {
  const { broker, native } = await restoredFixture({ ownerSubject: 'alice' });
  const calls: Array<{ method: string; path: string; body?: string }> = [];
  native.onMessage(data => {
    const message = JSON.parse(data);
    if (message.type !== 'rpc_request') return;
    calls.push(message);
    native.send(JSON.stringify({ uplinkVersion: 2, type: 'rpc_response', requestId: message.requestId, status: message.method === 'POST' ? 202 : 200,
      body: JSON.stringify({ refreshing: message.method === 'POST', complete: false, version: 1 }) }));
  });
  const request = (start = false, extra = {}) => new Request(`https://relay.example/v1/remote/hosts/host/catalog/listing${start ? '' : '?providerId=codex'}`,
    start ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ providerId: 'codex', ...extra }) } : {});
  const owner = { principalSubject: () => 'alice' };
  for (const start of [false, true]) expect((await broker.handleRequest(request(start), { principalSubject: () => 'bob' }))?.status).toBe(403);
  expect(calls).toHaveLength(0);
  expect((await broker.handleRequest(request(), owner))?.status).toBe(200);
  expect((await broker.handleRequest(request(true), owner))?.status).toBe(202);
  expect(calls.map(({ method, path, body }) => ({ method, path, ...(body ? { body } : {}) }))).toEqual([
    { method: 'GET', path: '/remote/catalog/listing?providerId=codex' },
    { method: 'POST', path: '/remote/catalog/listing', body: '{"providerId":"codex"}' },
  ]);
  expect((await broker.handleRequest(request(true, { refresh: true }), owner))?.status).toBe(400);
  expect(calls).toHaveLength(2);
});
