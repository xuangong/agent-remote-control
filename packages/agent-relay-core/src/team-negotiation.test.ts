import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { afterEach, expect, test } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import { createAgentRemoteRelay, createRemoteHostUplinkClient } from '@orchardworks/agent-session-runtime';
import { isTeam, readTeamPollDelta, type TeamHostCall, type WindowGroup } from '@orchardworks/agent-remote-protocol';
import { createHostBroker, type RemoteHostBrokerState } from './broker.js';
import { memoryHostClient, relaySocket } from './test-utils/ws-relay-socket.js';
import { type SavedTeam } from './team-delivery.js';

const close: Array<() => void | Promise<void>> = [];
afterEach(async () => { for (const dispose of close.splice(0).reverse()) await dispose(); }, 5000);
const ref = (nativeSessionId: string) => ({ controllerId: 'controller', providerId: 'codex', nativeSessionId });
const heartbeat = { intervalMs: 30000, timeoutMs: 10000 };

async function relayWithoutSuccession() {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening', { signal: AbortSignal.timeout(3000) });
  close.push(async () => { for (const socket of server.clients) socket.terminate(); await new Promise<void>(done => server.close(() => done())); });
  const packets: any[] = [], sockets: WebSocket[] = [];
  server.on('connection', socket => {
    sockets.push(socket);
    socket.on('message', data => {
      const packet = JSON.parse(data.toString());
      packets.push(packet);
      if (packet.type === 'register') {
        socket.send(JSON.stringify({ uplinkVersion: 2, type: 'registered', hostId: 'host', teamManagement: true, heartbeat }));
      }
      if (packet.type === 'team_request') socket.send(JSON.stringify({ uplinkVersion: 2, type: 'team_response', requestId: packet.requestId, status: 200, body: JSON.stringify(packet.call.action === 'poll' ? [] : { resolvedTarget: ref('A') }) }));
    });
  });
  return { server, packets, sockets, url: `ws://127.0.0.1:${(server.address() as { port: number }).port}/ws/remote-host` };
}

async function client(url: string) {
  const relay = createAgentRemoteRelay({ providers: [] }); close.push(() => relay.close());
  const result = createRemoteHostUplinkClient({ relay, url, installationId: 'controller', name: 'Host', remoteKey: 'key', teamManagement: true, providers: [],
    resolveSession: () => undefined, control: () => ({ status: 200, body: '{"update":"reachable"}' }), reconnectBaseDelayMs: 5, reconnectMaxDelayMs: 10 });
  close.push(() => result.close()); await result.ready; return result;
}

function savedTeam(): SavedTeam {
  return { id: 'team', operationId: 'create', revision: 1, source: { hostId: 'host', providerId: 'codex', nativeSessionId: 'source', title: 'Source' }, title: 'Team', status: 'active',
    members: ['leader', 'worker'].map((id, index) => ({ id, hostId: 'host', providerId: 'codex', nativeSessionId: index ? 'A' : 'L', role: 'requester', name: id, responsibility: '', creation: 'ready', activity: 'idle', summary: '', updatedAt: 1 })),
    messages: [{ id: 'message', from: 'leader', to: 'worker', text: 'Fixture', status: 'queued', createdAt: 1 }], createdAt: 1, updatedAt: 1,
    link: { assistants: ['leader', 'worker'], recent: [] } };
}

async function currentRelay(team: SavedTeam | SavedTeam[] = savedTeam(), successor = false, groups: WindowGroup[] = []) {
  let broker: ReturnType<typeof createHostBroker>, saved: RemoteHostBrokerState = {
    keys: [[createHash('sha256').update('key').digest('hex'), { kind: 'device', installationId: 'controller', expires: Number.MAX_SAFE_INTEGER }]],
    hosts: [{ id: 'host', installationId: 'controller', name: 'Host', legacyDsh: false, teamManagement: true, providers: [{ providerId: 'codex', displayName: 'Codex' }] }], bindings: [], creations: [], teams: Array.isArray(team) ? team : [team],
  };
  const origin = 'https://relay.example';
  if (successor) {
    const request = { roleId: 'role', operationId: 'prefix', expectedRevision: 1, from: ref('A'), preparation: { kind: 'native_prefix' as const, turnId: 'turn', messageId: 'prompt' } };
    const workspace = { controllerId: 'controller', canonicalCwd: '/fixture' };
    saved.associations = { version: 6, revision: 1, admissions: [], relationChanges: [], relationResets: [], freezes: [{ hostId: 'host', released: 'committed',
      receipt: { version: 3, maxProjectionBytes: 10000, token: 'token', authority: { version: 1, origin, issuer: 'issuer', namespace: 'tenant', ownerSubject: 'owner' }, controllerId: 'controller', request, associationRevision: 0, lineage: [ref('A')], relations: [] },
      projection: { version: 1, role: { id: 'role', revision: 2, origin: ref('A'), current: ref('B'), workspace }, receipt: { ...request, to: ref('B'), phase: 'committed', committedRevision: 2, startedAt: 'now', updatedAt: 'now', prepared: { ...request, to: ref('B'), workspace, participants: [], associationRevision: 0, capture: { epoch: 'e', seq: 1, capturedAt: 'now' } } } } }] };
  }
  const make = () => createHostBroker({ origin, assistantGroups: () => groups, initialState: saved, heartbeatIntervalMs: 200, heartbeatTimeoutMs: 100, onStateChange(state) { saved = structuredClone(state); } }); broker = make();
  const prepare = (url: string, headers: Record<string, string>) => broker.prepareUpgrade(new Request(url, { headers }));
  /** A real loopback listener in front of the Relay, for the one test whose subject is a Controller's own uplink client. */
  async function listen() {
    const http = createServer((incoming, response) => { void (async () => {
      let body = ''; for await (const chunk of incoming) body += chunk;
      const result = await broker.handleRequest(new Request(origin + incoming.url, { method: incoming.method, headers: incoming.headers as Record<string, string>, ...(body ? { body } : {}) }));
      response.writeHead(result!.status, Object.fromEntries(result!.headers)); response.end(await result!.text());
    })().catch(error => { response.writeHead(500); response.end(String(error)); }); });
    http.listen(0, '127.0.0.1'); await once(http, 'listening', { signal: AbortSignal.timeout(3000) });
    const ws = new WebSocketServer({ server: http });
    ws.on('connection', async (socket, incoming) => {
      const upgrade = await prepare(origin + incoming.url, { authorization: 'Bearer key' });
      if (!upgrade || upgrade instanceof Response) { socket.close(); return; }
      upgrade.accept(relaySocket(socket));
    });
    close.push(async () => { for (const socket of ws.clients) socket.terminate(); await new Promise<void>(done => ws.close(() => done())); http.closeAllConnections(); await new Promise<void>(done => http.close(() => done())); });
    return `ws://127.0.0.1:${(http.address() as { port: number }).port}/ws/remote-host`;
  }
  close.push(() => { broker.close(); });
  const request = async (path = '', input?: unknown) => (await broker.handleRequest(new Request(`${origin}/v1/remote/teams${path}`, { headers: { 'content-type': 'application/json' }, ...(input ? { method: 'POST', body: JSON.stringify(input) } : {}) })))!;
  async function connect(succession = false) {
    const socket = memoryHostClient({ prepareUpgrade: request => broker.prepareUpgrade(request) }, `${origin}/ws/remote-host?team=1&tasks=1&coordinatorProvider=codex${succession ? '&teamSuccession=1' : ''}`);
    close.push(() => { socket.terminate(); });
    const packets: any[] = []; socket.on('message', data => { const packet = JSON.parse(data.toString()); packets.push(packet); if (packet.type === 'heartbeat') socket.send(JSON.stringify({ uplinkVersion: 2, type: 'heartbeat_ack', nonce: packet.nonce })); });
    await once(socket, 'open', { signal: AbortSignal.timeout(3000) });
    socket.send(JSON.stringify({ uplinkVersion: 2, type: 'register', installationId: 'controller', name: 'Host', providers: [{ providerId: 'codex', displayName: 'Codex' }] }));
    await expect.poll(() => packets.find(p => p.type === 'registered'), { interval: 1 }).toBeTruthy();
    let requestId = 0;
    const call = async (call: TeamHostCall) => {
      const id = String(++requestId); socket.send(JSON.stringify({ uplinkVersion: 2, type: 'team_request', requestId: id, call }));
      await expect.poll(() => packets.find(p => p.type === 'team_response' && p.requestId === id), { interval: 1 }).toBeTruthy();
      const packet = packets.find(p => p.type === 'team_response' && p.requestId === id); return { status: packet.status, value: JSON.parse(packet.body) };
    };
    return { socket, packets, call };
  }
  return { listen, request, connect, snapshot: () => saved, restart() { broker.close(); broker = make(); } };
}

test('the real uplink commits exactly one conditional edit and refuses an observation from before restart', async () => {
  const owner = { providerId: 'codex', nativeSessionId: 'main' };
  const group = { window: { id: 'g', title: 'g', revision: 1, views: [{ id: 'v', placement: 'primary', binding: { ...owner, hostId: 'host', title: 'Chief' } }] },
    bots: { rank: 'm', members: { v: { botId: 'b_' + '1'.repeat(32), name: 'Chief' } } } } as unknown as WindowGroup;
  const current = await currentRelay([], false, [group]), url = await current.listen();
  const connect = async () => {
    const relay = createAgentRemoteRelay({ providers: [] }); close.push(() => relay.close());
    const host = createRemoteHostUplinkClient({ relay, url, installationId: 'controller', name: 'Host', remoteKey: 'key',
      teamManagement: true, tasks: true, coordinatorProviders: ['codex'], providers: [{ providerId: 'codex', displayName: 'Codex' }],
      resolveSession: () => undefined, control: () => ({ status: 200, body: '{}' }) });
    close.push(() => host.close()); await host.ready; return host;
  };
  const host = await connect();
  await expect(host.teamRequest({ action: 'remember_about_person', owner, text: 'Use metric.', tier: 'profile' }))
    .resolves.toMatchObject({ pending: true });
  expect(current.snapshot()?.library?.about).toEqual([]);
  await host.teamRequest({ action: 'update_board', owner, items: [{ title: 'Canvas', status: 'working' }] });
  const read = { action: 'board', owner, item: 1 } as const;
  const before = await host.teamRequest(read) as { ifCurrent: string };
  expect(before.ifCurrent).toMatch(/^[0-9a-f]{64}$/);
  const edits = (['done', 'waiting'] as const).map(status => host.teamRequest({ action: 'update_board', owner,
    items: [{ key: 1, version: 1, status, ifCurrent: before.ifCurrent }] }));
  const results = await Promise.allSettled(edits);
  expect(results.map(row => row.status).sort()).toEqual(['fulfilled', 'rejected']);
  const after = await host.teamRequest(read) as { ifCurrent: string; item: { version: number } };
  expect(after.item.version).toBe(2);
  await host.close();
  current.restart();
  const next = await connect();
  await expect(next.teamRequest({ action: 'update_board', owner, items: [{ key: 1, version: 2, status: 'open', ifCurrent: after.ifCurrent }] }))
    .rejects.toThrow('Board or item changed');
  expect(await next.teamRequest(read)).toMatchObject({ item: after.item });
}, 10000);

test('current Relay acknowledges Team succession only when offered', async () => {
  const f = await currentRelay();
  expect((await f.connect()).packets[0].teamSuccession).toBeUndefined();
  const registered = (await f.connect(true)).packets[0];
  expect(registered.teamSuccession).toBe(1);
  expect(registered.aboutDecisions).toBeUndefined();
}, 10000);

test('the Controller offers Team succession and learns from each registration whether the Relay supports it', async () => {
  const f = await relayWithoutSuccession();
  const host = await client(f.url);
  expect(host.teamSuccession).toBe(false);
  const current = await currentRelay(), modern = createRemoteHostUplinkClient({ relay: createAgentRemoteRelay({ providers: [] }), url: await current.listen(), installationId: 'controller', name: 'Host', remoteKey: 'key',
    teamManagement: true, providers: [], resolveSession: () => undefined, control: () => ({ status: 200, body: '{}' }) });
  close.push(() => modern.close()); await modern.ready;
  expect(modern.teamSuccession).toBe(true);
}, 10000);

test('the Relay acknowledges bots when offered, and the Controller learns it from registration', async () => {
  const current = await currentRelay(), url = await current.listen();
  const connect = async (offer: { tasks?: true }) => {
    const host = createRemoteHostUplinkClient({ relay: createAgentRemoteRelay({ providers: [] }), url, installationId: 'controller', name: 'Host', remoteKey: 'key',
      teamManagement: true, ...offer, providers: [], resolveSession: () => undefined, control: () => ({ status: 200, body: '{}' }) });
    close.push(() => host.close()); await host.ready; return host;
  };
  const offered = await connect({ tasks: true });
  expect(offered.tasks).toBe(true);
  await offered.close();
  const unoffered = await connect({});
  expect(unoffered.tasks).toBe(false);
  await expect(unoffered.teamRequest({ action: 'task_status', owner: { providerId: 'codex', nativeSessionId: 'main' } })).rejects.toThrow('Update the Relay to use tasks.');
}, 10000);

test('the Relay answers a Controller that offered Team deltas with what changed since its cursor, over the real uplink (item 128)', async () => {
  const current = await currentRelay(), url = await current.listen();
  const connect = async (offer: { teamDeltas?: true }) => {
    const host = createRemoteHostUplinkClient({ relay: createAgentRemoteRelay({ providers: [] }), url, installationId: 'controller', name: 'Host', remoteKey: 'key',
      teamManagement: true, tasks: true, coordinatorProviders: ['codex'], ...offer, providers: [{ providerId: 'codex', displayName: 'Codex' }], resolveSession: () => undefined, control: () => ({ status: 200, body: '{}' }) });
    close.push(() => host.close()); await host.ready; return host;
  };
  const offered = await connect({ teamDeltas: true });
  expect(offered.teamDeltas).toBe(true);
  const first = readTeamPollDelta(await offered.teamRequest({ action: 'poll', cursor: '' }))!;
  expect(first).toMatchObject({ full: true, left: [], teams: [expect.objectContaining({ id: 'team' })] });
  expect(isTeam(first.teams[0])).toBe(true);
  const second = readTeamPollDelta(await offered.teamRequest({ action: 'poll', cursor: first.cursor }))!;
  expect(second).toEqual({ cursor: expect.any(String), teams: [], left: [] });
  // The same Team read by a full poll and by the first delta are the same.
  expect(await offered.teamRequest({ action: 'poll' })).toEqual(first.teams);
  await offered.close();
  // A Controller that did not offer it is not told, and polls in full as before.
  const unoffered = await connect({});
  expect(unoffered.teamDeltas).toBe(false);
  expect(Array.isArray(await unoffered.teamRequest({ action: 'poll' }))).toBe(true);
}, 10000);

test('a Controller that offers Team deltas to a Relay that predates them learns it from registration and keeps full polls (item 128)', async () => {
  const f = await relayWithoutSuccession();
  const relay = createAgentRemoteRelay({ providers: [] }); close.push(() => relay.close());
  const host = createRemoteHostUplinkClient({ relay, url: f.url, installationId: 'controller', name: 'Host', remoteKey: 'key', teamManagement: true, teamDeltas: true, providers: [],
    resolveSession: () => undefined, control: () => ({ status: 200, body: '{}' }), reconnectBaseDelayMs: 5, reconnectMaxDelayMs: 10 });
  close.push(() => host.close()); await host.ready;
  expect(host.teamDeltas).toBe(false);
  expect(await host.teamRequest({ action: 'poll' })).toEqual([]);
}, 10000);

test('a committed claim survives a Relay restart and an old poller without reissuing an uncertain delivery', async () => {
  const current = await currentRelay(), url = await current.listen();
  const connect = async (modern: boolean) => {
    const relay = createAgentRemoteRelay({ providers: [] });
    const host = createRemoteHostUplinkClient({ relay, url, installationId: 'controller', name: 'Host', remoteKey: 'key',
      teamManagement: true, tasks: true, coordinatorProviders: ['codex'], ...(modern ? { teamDeltas: true as const } : {}),
      providers: [{ providerId: 'codex', displayName: 'Codex' }], resolveSession: () => undefined, control: () => ({ status: 200, body: '{}' }) });
    close.push(async () => { await host.close(); await relay.close(); });
    await host.ready;
    return host;
  };
  const claim = { action: 'claim' as const, teamId: 'team', memberId: 'worker', messageId: 'message', expectedNativeSessionId: 'A' };
  const writer = await connect(true);
  const claimed = await writer.teamRequest(claim);
  expect(claimed).toMatchObject({ status: 'dispatching', resolvedTarget: { nativeSessionId: 'A' } });
  await writer.close();
  current.restart();
  const earlier = await connect(false);
  expect(earlier.teamDeltas).toBe(false);
  expect(await earlier.teamRequest({ action: 'poll' })).toMatchObject([{ messages: [{ status: 'dispatching' }] }]);
  await earlier.close();
  const recovered = await connect(true);
  expect(await recovered.teamRequest(claim)).toEqual(claimed);
  await recovered.teamRequest({ action: 'settle', teamId: 'team', memberId: 'worker', messageId: 'message', outcome: 'unknown' });
  await recovered.close();
  current.restart();
  const rejoined = await connect(true);
  await expect(rejoined.teamRequest(claim)).rejects.toThrow('already claimed');
  expect(await rejoined.teamRequest({ action: 'poll' })).toMatchObject([{ messages: [{ status: 'unknown' }] }]);
}, 10_000);
