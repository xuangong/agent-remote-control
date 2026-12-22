import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import { createAgentRemoteRelay } from '../relay.js';
import { createRemoteHostUplinkClient, TeamRequestRefused, type RemoteHostUplinkClientOptions } from './remote-host-uplink-client.js';

it.each([true, false])('routes create through the trusted existing callback only with acknowledged v2=%s', async acknowledged => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise<void>(resolve => server.once('listening', resolve));
  closeables.push(() => new Promise<void>(resolve => { for (const socket of server.clients) socket.terminate(); server.close(() => resolve()); }));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const authority = { version: 1 as const, origin, issuer: 'https://issuer.example', namespace: 'tenant', ownerSubject: 'owner' };
  const responses: Array<{ status: number; body: string }> = [];
  let connection!: WebSocket;
  server.on('connection', socket => {
    connection = socket;
    socket.on('message', data => {
      const message = JSON.parse(data.toString());
      if (message.type === 'register') socket.send(JSON.stringify({ uplinkVersion: 2, type: 'registered', hostId: 'host', heartbeat: { intervalMs: 30000, timeoutMs: 10000 },
        ...(acknowledged ? { successionEnrollment: authority, successionEnrollmentVersion: 2 } : {}) }));
      if (message.type === 'rpc_response') responses.push(message);
    });
  });
  const relay = createAgentRemoteRelay({ providers: [] }); closeables.push(() => relay.close());
  const trusted: unknown[] = [], ordinary: unknown[] = [];
  const client = createRemoteHostUplinkClient({ relay, installationId: 'machine', name: 'Machine', remoteKey: 'key', providers: [], url: origin.replace('http:', 'ws:') + '/ws/remote-host',
    resolveSession: () => undefined, control: async request => { ordinary.push(request); return { status: 200, body: 'ordinary' }; },
    successionEnrollment: { control: async (request, context) => { expect(context.installationId).toBe('machine'); trusted.push({ request, context }); context.installationId = 'mutated'; return { status: 200, body: 'trusted' }; } } });
  closeables.push(() => client.close()); await client.ready;
  for (const requestId of ['first', 'second']) {
    connection.send(JSON.stringify({ uplinkVersion: 2, type: 'rpc_request', requestId, method: 'POST', path: '/remote/create', sessionId: 'proposal', body: '{"context":"forged"}' }));
    await until(() => responses.length === (requestId === 'first' ? 1 : 2));
  }
  expect(responses.map(response => response.body)).toEqual(acknowledged ? ['trusted', 'trusted'] : ['ordinary', 'ordinary']);
  if (acknowledged) {
    expect(ordinary).toEqual([]);
    expect(trusted).toEqual(['first', 'second'].map(requestId => ({ request: { requestId, method: 'POST', path: '/remote/create', sessionId: 'proposal', body: '{"context":"forged"}', operationScope: JSON.stringify([origin.replace('http:', 'ws:'), 'host', 'machine']) },
      context: { authority, installationId: 'mutated', successionEnrollmentVersion: 2 } })));
  } else expect(trusted).toEqual([]);
});

const closeables: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of closeables.splice(0).reverse()) await close(); });

async function broker(heartbeat: { intervalMs: number; timeoutMs: number }, providers?: Array<{ providerId: string; displayName: string }>,
  control: RemoteHostUplinkClientOptions['control'] = async () => ({ status: 404, body: '{}' })) {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise<void>(resolve => server.once('listening', resolve));
  closeables.push(() => new Promise<void>(resolve => {
    for (const socket of server.clients) socket.terminate();
    server.close(() => resolve());
  }));
  const connections: WebSocket[] = [], pings: Buffer[] = [], states: string[] = [], acknowledgements: string[] = [];
  let registrations = 0; let registeredProviders: unknown;
  const responses: Array<{ requestId: string; status: number; body: string }> = [];
  server.on('connection', socket => {
    connections.push(socket);
    socket.on('message', data => {
      const message = JSON.parse(data.toString());
      if (message.type === 'register') {
        registrations += 1;
        registeredProviders = message.providers;
        socket.send(JSON.stringify({ uplinkVersion: 2, type: 'registered', hostId: 'host', heartbeat }));
      }
      if (message.type === 'heartbeat_ack') acknowledgements.push(message.nonce);
      if (message.type === 'rpc_response') responses.push(message);
    });
    socket.on('ping', payload => { pings.push(Buffer.from(payload)); });
  });
  const relay = createAgentRemoteRelay({ providers: [] });
  closeables.push(() => relay.close());
  const client = createRemoteHostUplinkClient({ relay, installationId: 'machine', name: 'Machine', remoteKey: 'key', providers,
    url: `ws://127.0.0.1:${(server.address() as { port: number }).port}/ws/remote-host`,
    resolveSession: () => undefined, control,
    reconnectBaseDelayMs: 5, reconnectMaxDelayMs: 10,
    onStateChange: state => states.push(state),
  });
  closeables.push(() => client.close());
  await client.ready;
  return { client, connections, pings, states, acknowledgements, responses, registrations: () => registrations, registeredProviders: () => registeredProviders };
}

it('registers an enrollment-only Host over WebSocket with an empty provider list', async () => {
  const b = await broker({ intervalMs: 30000, timeoutMs: 10000 }, []);
  expect(b.registeredProviders()).toEqual([]);
  expect(b.states).toEqual(['connecting', 'registered']);
}, 10000);

async function until(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 1500;
  while (!predicate() && Date.now() < deadline) await delay(5);
  expect(predicate()).toBe(true);
}

describe('Remote Host uplink heartbeat', () => {
  const heartbeat = { intervalMs: 100, timeoutMs: 40 };

  it('acknowledges cloud challenges without sending native pings', async () => {
    const b = await broker(heartbeat);
    for (const nonce of ['first', 'second', 'third', 'fourth']) {
      await delay(60);
      b.connections[0]!.send(JSON.stringify({ uplinkVersion: 2, type: 'heartbeat', nonce }));
      await until(() => b.acknowledgements.includes(nonce));
    }
    expect(b.acknowledgements).toEqual(['first', 'second', 'third', 'fourth']);
    expect(b.pings).toHaveLength(0);
    expect(b.registrations()).toBe(1);
  });

  it('reconnects when the cloud connection sends no heartbeat', async () => {
    const b = await broker(heartbeat);
    await until(() => b.registrations() >= 2);
    b.connections[1]!.send(JSON.stringify({ uplinkVersion: 2, type: 'heartbeat', nonce: 'reconnected' }));
    await until(() => b.acknowledgements.includes('reconnected'));
    expect(b.connections[0]!.readyState).toBe(3);
    expect(b.pings).toHaveLength(0);
  });

  it('keeps the uplink and heartbeat alive after workspace folder requests', async () => {
    const b = await broker({ intervalMs: 2000, timeoutMs: 500 });
    const socket = b.connections[0]!;
    for (const [index, query] of ['', '?providerId=codex&path=%2FUsers%2Fworkspace', '?hidden=1&search=project&offset=100'].entries()) {
      const requestId = `folders-${index}`;
      socket.send(JSON.stringify({ uplinkVersion: 2, type: 'rpc_request', requestId, method: 'GET', path: `/remote/workspace-folders${query}` }));
      await until(() => b.responses.some(response => response.requestId === requestId));
      expect(b.responses.find(response => response.requestId === requestId)).toMatchObject({ status: 404, body: '{}' });
      socket.send(JSON.stringify({ uplinkVersion: 2, type: 'heartbeat', nonce: requestId }));
      await until(() => b.acknowledgements.includes(requestId));
    }
    expect(socket.readyState).toBe(1);
    expect(b.registrations()).toBe(1);
    expect(b.states).toEqual(['connecting', 'registered']);
  });

  it('does not postpone cloud silence detection for repeated registrations or business traffic', async () => {
    const b = await broker(heartbeat);
    const first = b.connections[0]!;
    const traffic = setInterval(() => {
      if (first.readyState !== 1) return;
      first.send(JSON.stringify({ uplinkVersion: 2, type: 'registered', hostId: 'host', heartbeat }));
      first.send(JSON.stringify({ uplinkVersion: 2, type: 'rpc_request', requestId: 'catalog', method: 'GET', path: '/remote/catalog' }));
    }, 20);
    try {
      await delay(70);
      expect(b.registrations()).toBe(1);
      expect(first.readyState).toBe(1);
      await until(() => b.registrations() >= 2);
    }
    finally { clearInterval(traffic); }
    expect(first.readyState).toBe(3);
    expect(b.pings).toHaveLength(0);
  });

  it('cleans the cloud watchdog when actively closed and when policy rejects the connection', async () => {
    for (const rejected of [false, true]) {
      const b = await broker(heartbeat);
      if (rejected) {
        b.connections[0]!.close(1008, 'Device revoked');
        await until(() => b.states.includes('rejected'));
      } else await b.client.close();
      await delay(200);
      expect(b.registrations()).toBe(1);
      expect(b.pings).toHaveLength(0);
      expect(b.states).toEqual(['connecting', 'registered', rejected ? 'rejected' : 'closed']);
    }
  });
});

it('delivers a session rename over the live uplink without disconnecting the Host', async () => {
  const body = JSON.stringify({ providerId: 'codex', nativeSessionId: 'native', title: 'Renamed', operationId: 'rename-intent' });
  const requests: unknown[] = [];
  const b = await broker({ intervalMs: 30000, timeoutMs: 10000 }, undefined, async request => {
    requests.push(request);
    return { status: 200, body: JSON.stringify({ title: 'Renamed' }) };
  });
  const socket = b.connections[0]!;
  socket.send(JSON.stringify({ uplinkVersion: 2, type: 'rpc_request', requestId: 'rename',
    method: 'POST', path: '/remote/session/rename', body }));
  await until(() => b.responses.length === 1);
  expect(requests).toEqual([{ requestId: 'rename', method: 'POST', path: '/remote/session/rename', body,
    operationScope: expect.any(String) }]);
  expect(b.responses).toEqual([{ uplinkVersion: 2, type: 'rpc_response', requestId: 'rename', status: 200,
    body: JSON.stringify({ title: 'Renamed' }) }]);
  socket.send(JSON.stringify({ uplinkVersion: 2, type: 'heartbeat', nonce: 'after-rename' }));
  await until(() => b.acknowledgements.includes('after-rename'));
  expect(socket.readyState).toBe(1);
  expect(b.registrations()).toBe(1);
  expect(b.states).toEqual(['connecting', 'registered']);
}, 10000);

it('refuses a request whose method a later Relay adds, short or long, runs nothing, and keeps the Host connected', async () => {
  const requests: unknown[] = [];
  const b = await broker({ intervalMs: 30000, timeoutMs: 10000 }, undefined, async request => { requests.push(request); return { status: 200, body: '{}' }; });
  const socket = b.connections[0]!;
  for (const [requestId, method] of [['later', 'PATCH'], ['long', `M${'X'.repeat(999)}`]]) {
    socket.send(JSON.stringify({ uplinkVersion: 2, type: 'rpc_request', requestId, method, path: '/remote/catalog' }));
  }
  await until(() => b.responses.length === 2);
  // Never executed as another method: the control port saw nothing, and each answer says the method is unsupported.
  expect(requests).toEqual([]);
  for (const response of b.responses) {
    expect(response.status).toBe(405);
    expect(JSON.parse(response.body)).toMatchObject({ type: 'protocol_error', payload: { code: 'unsupported_method' } });
  }
  socket.send(JSON.stringify({ uplinkVersion: 2, type: 'heartbeat', nonce: 'after-unknown' }));
  await until(() => b.acknowledgements.includes('after-unknown'));
  expect(socket.readyState).toBe(1);
  expect(b.registrations()).toBe(1);
  expect(b.states).toEqual(['connecting', 'registered']);
}, 10000);

it('keeps an older Relay connection while refusing unnegotiated succession control', async () => {
  const b = await broker({ intervalMs: 30000, timeoutMs: 10000 }, [], async () => ({ status: 200, body: 'bypass' }));
  b.connections[0]!.send(JSON.stringify({ uplinkVersion: 2, type: 'rpc_request', requestId: 'untrusted', method: 'POST', path: '/remote/succession/enrollment', body: '{}' }));
  await until(() => b.responses.some(response => response.requestId === 'untrusted'));
  expect(b.responses.find(response => response.requestId === 'untrusted')!.status).toBe(403);
  expect(b.states).toEqual(['connecting', 'registered']);
  expect(b.connections[0]!.readyState).toBe(1);
}, 10000);

it.each([true, false])('negotiates Team transport without breaking older Relay registrations (supported=%s)', async supported => {
  const server = new WebSocketServer({host:'127.0.0.1',port:0}); await new Promise<void>(resolve=>server.once('listening',resolve));
  closeables.push(()=>new Promise<void>(resolve=>{for(const socket of server.clients)socket.terminate();server.close(()=>resolve());}));
  let registration:unknown, requests=0, endpoint='';
  server.on('connection',(socket,request)=>{endpoint=request.url!;socket.on('message',data=>{
    const message=JSON.parse(data.toString());
    if(message.type==='register'){registration=message;socket.send(JSON.stringify({uplinkVersion:2,type:'registered',hostId:'host',heartbeat:{intervalMs:30000,timeoutMs:10000},...(supported?{teamManagement:true}:{})}));}
    if(message.type==='team_request'){requests++;socket.send(JSON.stringify({uplinkVersion:2,type:'team_response',requestId:message.requestId,status:200,body:'[]'}));}
  });});
  const relay=createAgentRemoteRelay({providers:[]});closeables.push(()=>relay.close());
  const client=createRemoteHostUplinkClient({relay,installationId:'host',name:'Host',remoteKey:'key',providers:[],teamManagement:true,url:`ws://127.0.0.1:${(server.address() as {port:number}).port}/ws/remote-host`,resolveSession:()=>undefined,control:()=>({status:404,body:'{}'})});
  closeables.push(()=>client.close());await client.ready;expect(endpoint).toContain('team=1');expect(registration).not.toHaveProperty('teamManagement');
  if(supported){expect(await client.teamRequest({action:'poll'})).toEqual([]);expect(requests).toBe(1);}
  else {await expect(client.teamRequest({action:'poll'})).rejects.toThrow('unavailable');expect(requests).toBe(0);}
});
it('rejects a Team request the Relay answered with an error status as refused, with its status and words', async () => {
  const server = new WebSocketServer({host:'127.0.0.1',port:0}); await new Promise<void>(resolve=>server.once('listening',resolve));
  closeables.push(()=>new Promise<void>(resolve=>{for(const socket of server.clients)socket.terminate();server.close(()=>resolve());}));
  server.on('connection',socket=>{socket.on('message',data=>{
    const message=JSON.parse(data.toString());
    if(message.type==='register')socket.send(JSON.stringify({uplinkVersion:2,type:'registered',hostId:'host',heartbeat:{intervalMs:30000,timeoutMs:10000},teamManagement:true}));
    if(message.type==='team_request')socket.send(JSON.stringify({uplinkVersion:2,type:'team_response',requestId:message.requestId,status:409,body:JSON.stringify({error:'Invalid chains.'})}));
  });});
  const relay=createAgentRemoteRelay({providers:[]});closeables.push(()=>relay.close());
  const client=createRemoteHostUplinkClient({relay,installationId:'host',name:'Host',remoteKey:'key',providers:[],teamManagement:true,url:`ws://127.0.0.1:${(server.address() as {port:number}).port}/ws/remote-host`,resolveSession:()=>undefined,control:()=>({status:404,body:'{}'})});
  closeables.push(()=>client.close());await client.ready;
  const refused = await client.teamRequest({action:'poll'}).catch((error: unknown) => error);
  expect(refused).toBeInstanceOf(TeamRequestRefused);
  expect(refused).toMatchObject({ status: 409, message: 'Invalid chains.' });
});
it.each([true, false])('advertises Host status reads and answers one from the Relay (served=%s)', async served => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise<void>(resolve => server.once('listening', resolve));
  closeables.push(() => new Promise<void>(resolve => { for (const socket of server.clients) socket.terminate(); server.close(() => resolve()); }));
  let requested: string | null = null, peer: import('ws').WebSocket | undefined;
  const responses: unknown[] = [];
  server.on('connection', (socket, request) => {
    requested = new URL(request.url!, 'http://relay').searchParams.get('hostStatus'); peer = socket;
    socket.on('message', data => {
      const message = JSON.parse(data.toString());
      if (message.type === 'register') socket.send(JSON.stringify({ uplinkVersion: 2, type: 'registered', hostId: 'host', heartbeat: { intervalMs: 30000, timeoutMs: 10000 } }));
      if (message.type === 'rpc_response') responses.push(message);
    });
  });
  const relay = createAgentRemoteRelay({ providers: [] }); closeables.push(() => relay.close());
  const client = createRemoteHostUplinkClient({ relay, installationId: 'machine', name: 'Machine', remoteKey: 'key', providers: [], ...(served ? { hostStatus: true as const } : {}),
    url: `ws://127.0.0.1:${(server.address() as { port: number }).port}/ws/remote-host`, resolveSession: () => undefined,
    control: async request => request.path === '/remote/host-status' ? { status: 200, body: '{"sampledAt":1}' } : { status: 404, body: '{}' } });
  closeables.push(() => client.close()); await client.ready;
  expect(requested).toBe(served ? '1' : null);
  peer!.send(JSON.stringify({ uplinkVersion: 2, type: 'rpc_request', requestId: 'status', method: 'GET', path: '/remote/host-status' }));
  await until(() => responses.length === 1);
  expect(responses[0]).toMatchObject({ type: 'rpc_response', requestId: 'status', status: 200, body: '{"sampledAt":1}' });
});

it.each([true, false])('advertises the host summary only when the Controller keeps one, and answers its read (kept=%s)', async kept => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise<void>(resolve => server.once('listening', resolve));
  closeables.push(() => new Promise<void>(resolve => { for (const socket of server.clients) socket.terminate(); server.close(() => resolve()); }));
  let requested: string | null = null, peer: import('ws').WebSocket | undefined;
  const responses: unknown[] = [];
  server.on('connection', (socket, request) => {
    requested = new URL(request.url!, 'http://relay').searchParams.get('hostSummary'); peer = socket;
    socket.on('message', data => {
      const message = JSON.parse(data.toString());
      if (message.type === 'register') socket.send(JSON.stringify({ uplinkVersion: 2, type: 'registered', hostId: 'host', heartbeat: { intervalMs: 30000, timeoutMs: 10000 } }));
      if (message.type === 'rpc_response') responses.push(message);
    });
  });
  const relay = createAgentRemoteRelay({ providers: [] }); closeables.push(() => relay.close());
  const client = createRemoteHostUplinkClient({ relay, installationId: 'machine', name: 'Machine', remoteKey: 'key', providers: [], hostStatus: true as const, ...(kept ? { hostSummary: true as const } : {}),
    url: `ws://127.0.0.1:${(server.address() as { port: number }).port}/ws/remote-host`, resolveSession: () => undefined,
    control: async request => request.path === '/remote/host-status?summary=1' ? { status: 200, body: '{"summary":true}' } : { status: 404, body: '{}' } });
  closeables.push(() => client.close()); await client.ready;
  expect(requested).toBe(kept ? '1' : null);
  peer!.send(JSON.stringify({ uplinkVersion: 2, type: 'rpc_request', requestId: 'status', method: 'GET', path: '/remote/host-status?summary=1' }));
  await until(() => responses.length === 1);
  expect(responses[0]).toMatchObject({ type: 'rpc_response', requestId: 'status', status: 200, body: '{"summary":true}' });
});

it.each([true, false])('advertises session incident reads only when the Controller serves them (served=%s)', async served => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise<void>(resolve => server.once('listening', resolve));
  closeables.push(() => new Promise<void>(resolve => { for (const socket of server.clients) socket.terminate(); server.close(() => resolve()); }));
  let requested: string | null = null;
  server.on('connection', (socket, request) => {
    requested = new URL(request.url!, 'http://relay').searchParams.get('incidents');
    socket.on('message', data => {
      if (JSON.parse(data.toString()).type === 'register') socket.send(JSON.stringify({ uplinkVersion: 2, type: 'registered', hostId: 'host', heartbeat: { intervalMs: 30000, timeoutMs: 10000 } }));
    });
  });
  const relay = createAgentRemoteRelay({ providers: [] }); closeables.push(() => relay.close());
  const client = createRemoteHostUplinkClient({ relay, installationId: 'machine', name: 'Machine', remoteKey: 'key', providers: [], ...(served ? { incidents: true as const } : {}),
    url: `ws://127.0.0.1:${(server.address() as { port: number }).port}/ws/remote-host`, resolveSession: () => undefined, control: async () => ({ status: 404, body: '{}' }) });
  closeables.push(() => client.close()); await client.ready;
  expect(requested).toBe(served ? '1' : null);
});

it.each([true, false])('advertises the fixed maintenance actions only when the Controller serves them (served=%s)', async served => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise<void>(resolve => server.once('listening', resolve));
  closeables.push(() => new Promise<void>(resolve => { for (const socket of server.clients) socket.terminate(); server.close(() => resolve()); }));
  let requested: string | null = null;
  server.on('connection', (socket, request) => {
    requested = new URL(request.url!, 'http://relay').searchParams.get('maintenance');
    socket.on('message', data => {
      if (JSON.parse(data.toString()).type === 'register') socket.send(JSON.stringify({ uplinkVersion: 2, type: 'registered', hostId: 'host', heartbeat: { intervalMs: 30000, timeoutMs: 10000 } }));
    });
  });
  const relay = createAgentRemoteRelay({ providers: [] }); closeables.push(() => relay.close());
  const client = createRemoteHostUplinkClient({ relay, installationId: 'machine', name: 'Machine', remoteKey: 'key', providers: [], ...(served ? { maintenance: true as const } : {}),
    url: `ws://127.0.0.1:${(server.address() as { port: number }).port}/ws/remote-host`, resolveSession: () => undefined, control: async () => ({ status: 404, body: '{}' }) });
  closeables.push(() => client.close()); await client.ready;
  expect(requested).toBe(served ? '1' : null);
});

it.each([true, false])('advertises ending a program only together with the maintenance actions, and only when served (served=%s)', async served => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise<void>(resolve => server.once('listening', resolve));
  closeables.push(() => new Promise<void>(resolve => { for (const socket of server.clients) socket.terminate(); server.close(() => resolve()); }));
  let requested: string | null = null;
  server.on('connection', (socket, request) => {
    requested = new URL(request.url!, 'http://relay').searchParams.get('endProgram');
    socket.on('message', data => {
      if (JSON.parse(data.toString()).type === 'register') socket.send(JSON.stringify({ uplinkVersion: 2, type: 'registered', hostId: 'host', heartbeat: { intervalMs: 30000, timeoutMs: 10000 } }));
    });
  });
  const relay = createAgentRemoteRelay({ providers: [] }); closeables.push(() => relay.close());
  const client = createRemoteHostUplinkClient({ relay, installationId: 'machine', name: 'Machine', remoteKey: 'key', providers: [], maintenance: true as const, ...(served ? { endProgram: true as const } : {}),
    url: `ws://127.0.0.1:${(server.address() as { port: number }).port}/ws/remote-host`, resolveSession: () => undefined, control: async () => ({ status: 404, body: '{}' }) });
  closeables.push(() => client.close()); await client.ready;
  expect(requested).toBe(served ? '1' : null);
});

it.each([true, false])('reports session states only to a Relay that acknowledged them (acknowledged=%s)', async acknowledged => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise<void>(resolve => server.once('listening', resolve));
  closeables.push(() => new Promise<void>(resolve => { for (const socket of server.clients) socket.terminate(); server.close(() => resolve()); }));
  const reports: unknown[] = []; let requested: string | null = null;
  server.on('connection', (socket, request) => {
    requested = new URL(request.url!, 'http://relay').searchParams.get('sessionStates');
    socket.on('message', data => {
      const message = JSON.parse(data.toString());
      if (message.type === 'register') socket.send(JSON.stringify({ uplinkVersion: 2, type: 'registered', hostId: 'host', heartbeat: { intervalMs: 30000, timeoutMs: 10000 }, ...(acknowledged ? { sessionStates: 1 } : {}) }));
      if (message.type === 'session_states') reports.push(message);
    });
  });
  const listeners = new Set<(report: { full: boolean; states: never[] }) => void>();
  const relay = createAgentRemoteRelay({ providers: [] }); closeables.push(() => relay.close());
  const running = { providerId: 'codex', nativeSessionId: 'thread', state: 'running' as const };
  const client = createRemoteHostUplinkClient({ relay, installationId: 'machine', name: 'Machine', remoteKey: 'key', providers: [],
    url: `ws://127.0.0.1:${(server.address() as { port: number }).port}/ws/remote-host`, resolveSession: () => undefined, control: async () => ({ status: 404, body: '{}' }),
    sessionStates: { snapshot: () => [running] as never[], subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); } } });
  closeables.push(() => client.close()); await client.ready;
  expect(requested).toBe('1');
  if (!acknowledged) { await delay(50); expect(reports).toEqual([]); expect(listeners.size).toBe(0); return; }
  await until(() => reports.length === 1);
  expect(reports[0]).toEqual({ uplinkVersion: 2, type: 'session_states', full: true, states: [running] });
  for (const listener of listeners) listener({ full: false, states: [], removed: [{ providerId: 'codex', nativeSessionId: 'thread' }] } as never);
  await until(() => reports.length === 2);
  expect(reports[1]).toEqual({ uplinkVersion: 2, type: 'session_states', full: false, states: [], removed: [{ providerId: 'codex', nativeSessionId: 'thread' }] });
  await client.close();
  expect(listeners.size).toBe(0);
});

it.each([2, 1] as const)('sends reply facts only to a Relay that acknowledged them (sessionStates=%s)', async acknowledged => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise<void>(resolve => server.once('listening', resolve));
  closeables.push(() => new Promise<void>(resolve => { for (const socket of server.clients) socket.terminate(); server.close(() => resolve()); }));
  const reports: Array<{ states: unknown[] }> = []; let asked: string | null = null;
  server.on('connection', (socket, request) => {
    asked = new URL(request.url!, 'http://relay').searchParams.get('sessionReplyFacts');
    socket.on('message', data => {
      const message = JSON.parse(data.toString());
      if (message.type === 'register') socket.send(JSON.stringify({ uplinkVersion: 2, type: 'registered', hostId: 'host', heartbeat: { intervalMs: 30000, timeoutMs: 10000 }, sessionStates: acknowledged }));
      if (message.type === 'session_states') reports.push(message);
    });
  });
  const listeners = new Set<(report: { full: boolean; states: never[] }) => void>();
  const relay = createAgentRemoteRelay({ providers: [] }); closeables.push(() => relay.close());
  const idle = { providerId: 'codex', nativeSessionId: 'thread', state: 'idle' as const, updatedAt: 5 };
  const facts = { replyAt: 7, preview: 'Release notes are ready.', resident: true as const, openFailure: 'native_unresponsive' };
  const client = createRemoteHostUplinkClient({ relay, installationId: 'machine', name: 'Machine', remoteKey: 'key', providers: [],
    url: `ws://127.0.0.1:${(server.address() as { port: number }).port}/ws/remote-host`, resolveSession: () => undefined, control: async () => ({ status: 404, body: '{}' }),
    sessionStates: { snapshot: () => [{ ...idle, ...facts }] as never[], subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); } } });
  closeables.push(() => client.close()); await client.ready;
  expect(asked).toBe('1');
  await until(() => reports.length === 1);
  expect(reports[0]!.states).toEqual([acknowledged === 2 ? { ...idle, ...facts } : idle]);
  for (const listener of listeners) listener({ full: false, states: [{ ...idle, replyAt: 9, preview: 'Shipped.', resident: true }] } as never);
  await until(() => reports.length === 2);
  expect(reports[1]!.states).toEqual([acknowledged === 2 ? { ...idle, replyAt: 9, preview: 'Shipped.', resident: true } : idle]);
});

it.each([3, 2] as const)('sends the background state only to a Relay that acknowledged it, and the state it falls back to otherwise (sessionStates=%s)', async acknowledged => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise<void>(resolve => server.once('listening', resolve));
  closeables.push(() => new Promise<void>(resolve => { for (const socket of server.clients) socket.terminate(); server.close(() => resolve()); }));
  const reports: Array<{ states: unknown[] }> = []; let asked: string | null = null;
  server.on('connection', (socket, request) => {
    asked = new URL(request.url!, 'http://relay').searchParams.get('sessionBackground');
    socket.on('message', data => {
      const message = JSON.parse(data.toString());
      if (message.type === 'register') socket.send(JSON.stringify({ uplinkVersion: 2, type: 'registered', hostId: 'host', heartbeat: { intervalMs: 30000, timeoutMs: 10000 }, sessionStates: acknowledged }));
      if (message.type === 'session_states') reports.push(message);
    });
  });
  const listeners = new Set<(report: { full: boolean; states: never[] }) => void>();
  const relay = createAgentRemoteRelay({ providers: [] }); closeables.push(() => relay.close());
  const background = { providerId: 'codex', nativeSessionId: 'thread', state: 'background' as const, updatedAt: 5, replyAt: 7, preview: 'Watching the deploy log.' };
  const client = createRemoteHostUplinkClient({ relay, installationId: 'machine', name: 'Machine', remoteKey: 'key', providers: [],
    url: `ws://127.0.0.1:${(server.address() as { port: number }).port}/ws/remote-host`, resolveSession: () => undefined, control: async () => ({ status: 404, body: '{}' }),
    sessionStates: { snapshot: () => [background] as never[], subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); } } });
  closeables.push(() => client.close()); await client.ready;
  expect(asked).toBe('1');
  await until(() => reports.length === 1);
  // A Relay that did not acknowledge it closes the uplink on a state it does not know: it hears idle, with the reply facts it did acknowledge.
  expect(reports[0]!.states).toEqual([acknowledged === 3 ? background : { ...background, state: 'idle' }]);
});

it.each([[true, true], [true, false], [false, true]])('requests bots only when asked and tracks the acknowledgement (requested=%s, acknowledged=%s)', async (requested, acknowledged) => {
  const server = new WebSocketServer({host:'127.0.0.1',port:0}); await new Promise<void>(resolve=>server.once('listening',resolve));
  closeables.push(()=>new Promise<void>(resolve=>{for(const socket of server.clients)socket.terminate();server.close(()=>resolve());}));
  let endpoint='',registered:any;
  server.on('connection',(socket,request)=>{endpoint=request.url!;socket.on('message',data=>{
    const message=JSON.parse(data.toString());if(message.type==='register')registered=message;
    const offered=new URL(endpoint,'http://localhost').searchParams.get('tasks')==='1';
    if(message.type==='register')socket.send(JSON.stringify({uplinkVersion:2,type:'registered',hostId:'host',heartbeat:{intervalMs:30000,timeoutMs:10000},teamManagement:true,teamSuccession:1,...(acknowledged&&offered?{tasks:1}:{})}));
  });});
  const relay=createAgentRemoteRelay({providers:[]});closeables.push(()=>relay.close());
  const client=createRemoteHostUplinkClient({relay,installationId:'host',name:'Host',remoteKey:'key',providers:[{providerId:'codex',displayName:'Codex'},{providerId:'opencode',displayName:'OpenCode'}],coordinatorProviders:['codex'],teamManagement:true,...(requested?{tasks:true as const}:{}),url:`ws://127.0.0.1:${(server.address() as {port:number}).port}/ws/remote-host`,resolveSession:()=>undefined,control:()=>({status:404,body:'{}'})});
  closeables.push(()=>client.close());await client.ready;
  expect(new URL(endpoint,'http://localhost').searchParams.get('tasks')).toBe(requested?'1':null);
  // The providers whose sessions take the bots' tools ride on the request, never in the descriptors an older Relay validates strictly.
  expect(new URL(endpoint,'http://localhost').searchParams.getAll('coordinatorProvider')).toEqual(requested?['codex']:[]);
  expect(registered.providers).toEqual([{providerId:'codex',displayName:'Codex'},{providerId:'opencode',displayName:'OpenCode'}]);
  expect(client.tasks).toBe(requested&&acknowledged);
  if(!(requested&&acknowledged))await expect(client.teamRequest({action:'bot_enablement'})).rejects.toThrow('Update the Relay to use tasks.');
});

it.each([true, false])('asks for the outbox, and polls and hears about waiting messages only once acknowledged (acknowledged=%s)', async acknowledged => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise<void>(resolve => server.once('listening', resolve));
  closeables.push(() => new Promise<void>(resolve => { for (const socket of server.clients) socket.terminate(); server.close(() => resolve()); }));
  let asked: string | null = null, requests = 0, relaySocket: import('ws').WebSocket | undefined;
  server.on('connection', (socket, request) => {
    relaySocket = socket;
    asked = new URL(request.url!, 'http://relay').searchParams.get('outbox');
    socket.on('message', data => {
      const message = JSON.parse(data.toString());
      if (message.type === 'register') socket.send(JSON.stringify({ uplinkVersion: 2, type: 'registered', hostId: 'host', heartbeat: { intervalMs: 30000, timeoutMs: 10000 }, ...(acknowledged ? { outbox: 1 } : {}) }));
      if (message.type === 'outbox_request') {
        requests++;
        const refused = message.call.action === 'claim';
        socket.send(JSON.stringify({ uplinkVersion: 2, type: 'outbox_response', requestId: message.requestId, status: refused ? 409 : 200,
          body: JSON.stringify(refused ? { code: 'outbox_not_waiting', error: 'This message is not waiting.' } : { entries: [] }) }));
      }
    });
  });
  const relay = createAgentRemoteRelay({ providers: [] }); closeables.push(() => relay.close());
  const available: boolean[] = []; let readies = 0;
  const client = createRemoteHostUplinkClient({ relay, installationId: 'machine', name: 'Machine', remoteKey: 'key', providers: [],
    url: `ws://127.0.0.1:${(server.address() as { port: number }).port}/ws/remote-host`, resolveSession: () => undefined, control: async () => ({ status: 404, body: '{}' }),
    outbox: { onAvailable: value => { available.push(value); }, onReady: () => { readies++; } } });
  closeables.push(() => client.close()); await client.ready;
  expect(asked).toBe('1');
  expect(available).toEqual([acknowledged]);
  if (!acknowledged) {
    await expect(client.outboxRequest({ action: 'poll' })).rejects.toThrow('outbox is unavailable');
    expect(requests).toBe(0);
    return;
  }
  expect(await client.outboxRequest({ action: 'poll' })).toEqual({ entries: [] });
  // A refusal carries the Relay's code, so the Controller can tell a message that is no longer waiting.
  await expect(client.outboxRequest({ action: 'claim', id: '00000000-0000-4000-8000-000000000001' })).rejects.toMatchObject({ code: 'outbox_not_waiting', status: 409 });
  relaySocket!.send(JSON.stringify({ uplinkVersion: 2, type: 'outbox_ready' }));
  await until(() => readies === 1);
  await client.close();
  expect(available.at(-1)).toBe(false);
});

describe('telling the Relay the Controller is uninstalled', () => {
  async function relayThat(onUninstall: (socket: import('ws').WebSocket, message: { requestId: string }) => void) {
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise<void>(resolve => server.once('listening', resolve));
    closeables.push(() => new Promise<void>(resolve => { for (const socket of server.clients) socket.terminate(); server.close(() => resolve()); }));
    server.on('connection', socket => socket.on('message', data => {
      const message = JSON.parse(data.toString());
      if (message.type === 'register') socket.send(JSON.stringify({ uplinkVersion: 2, type: 'registered', hostId: 'host', heartbeat: { intervalMs: 30000, timeoutMs: 10000 } }));
      if (message.type === 'uninstalling') onUninstall(socket, message);
    }));
    const relay = createAgentRemoteRelay({ providers: [] }); closeables.push(() => relay.close());
    const client = createRemoteHostUplinkClient({ relay, installationId: 'machine', name: 'Machine', remoteKey: 'key', providers: [],
      url: `ws://127.0.0.1:${(server.address() as { port: number }).port}/ws/remote-host`, resolveSession: () => undefined, control: async () => ({ status: 404, body: '{}' }) });
    closeables.push(() => client.close());
    return client;
  }

  it('resolves with the time the Relay recorded, for the request it sent', async () => {
    const client = await relayThat((socket, message) => { socket.send(JSON.stringify({ uplinkVersion: 2, type: 'uninstall_recorded', requestId: message.requestId, uninstalledAt: 1234 })); });
    await client.ready;
    await expect(client.uninstalling()).resolves.toEqual({ uninstalledAt: 1234 });
  });

  it('rejects when the connection ends before the Relay answers, as an older Relay does by closing it', async () => {
    const client = await relayThat(socket => { socket.close(1008, 'Unexpected uplink message'); });
    await client.ready;
    await expect(client.uninstalling()).rejects.toThrow('The connection ended before the Relay recorded the uninstall.');
  });

  it('rejects before the Relay has registered the connection, and after the client closed', async () => {
    const client = await relayThat(() => undefined);
    await expect(client.uninstalling()).rejects.toThrow('not registered');
    await client.ready; await client.close();
    await expect(client.uninstalling()).rejects.toThrow('not registered');
  });
});

it('requires owner decisions on this connection before sending shared facts, even after a downgrade', async () => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise<void>(resolve => server.once('listening', resolve));
  closeables.push(() => new Promise<void>(resolve => { for (const socket of server.clients) socket.terminate(); server.close(() => resolve()); }));
  const sent: string[] = [], states: string[] = [];
  let socket!: WebSocket, support = false;
  server.on('connection', (peer, request) => {
    socket = peer;
    const offered = new URL(request.url!, 'http://localhost').searchParams.get('aboutDecisions') === '1';
    peer.on('message', data => {
      const message = JSON.parse(data.toString());
      if (message.type === 'register') peer.send(JSON.stringify({ uplinkVersion: 2, type: 'registered', hostId: 'host',
        heartbeat: { intervalMs: 30000, timeoutMs: 10000 }, teamManagement: true, teamSuccession: 1, tasks: 1,
        ...(support && offered ? { aboutDecisions: 1 } : {}) }));
      if (message.type === 'team_request') {
        sent.push(message.call.action);
        peer.send(JSON.stringify({ uplinkVersion: 2, type: 'team_response', requestId: message.requestId, status: 200, body: '{}' }));
      }
    });
  });
  const relay = createAgentRemoteRelay({ providers: [] }); closeables.push(() => relay.close());
  const client = createRemoteHostUplinkClient({ relay, installationId: 'host', name: 'Host', remoteKey: 'key', providers: [],
    teamManagement: true, tasks: true, url: `ws://127.0.0.1:${(server.address() as { port: number }).port}/ws/remote-host`,
    resolveSession: () => undefined, control: () => ({ status: 404, body: '{}' }), reconnectBaseDelayMs: 5, reconnectMaxDelayMs: 10,
    onStateChange: state => states.push(state) });
  closeables.push(() => client.close()); await client.ready;
  const owner = { providerId: 'codex', nativeSessionId: 'chief' };
  const shared = () => client.teamRequest({ action: 'remember_about_person', owner, text: 'Metric' });
  await expect(shared()).rejects.toThrow('owner approval');
  await expect(client.teamRequest({ action: 'remember_about_person', owner, text: 'Metric', replace: 'Units' })).rejects.toThrow('owner approval');
  await expect(client.teamRequest({ action: 'forget_about_person', owner, fact: 'Units' })).rejects.toThrow('owner approval');
  await expect(client.teamRequest({ action: 'record_review', owner, memory: [{ text: 'Private' }],
    about: [{ text: 'Metric', quote: 'Metric' }] })).rejects.toThrow('owner approval');
  await client.teamRequest({ action: 'record_review', owner, memory: [{ text: 'Private' }] });
  expect(sent).toEqual(['record_review']);
  support = true; socket.terminate();
  await until(() => states.filter(state => state === 'registered').length === 2);
  await shared();
  support = false; socket.terminate();
  await until(() => states.filter(state => state === 'registered').length === 3);
  await expect(shared()).rejects.toThrow('owner approval');
  expect(sent).toEqual(['record_review', 'remember_about_person']);
});
