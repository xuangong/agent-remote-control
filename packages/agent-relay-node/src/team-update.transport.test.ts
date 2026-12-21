import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { WebSocket } from 'ws';
import { expect, it } from 'vitest';
import { createRemoteHostBroker, type RemoteHostBrokerState } from './remote-host-broker.js';

it('restores a reviewed offline update over HTTP and WebSocket, waiting for launcher success without resending', async ({ onTestFinished }) => {
  const release = { protocolVersion: '1.8.0', version: '0.3.64', revision: 'a'.repeat(40), sha256: 'b'.repeat(64),
    asset: 'orchardworks-agent-remote-controller-0.3.64.tgz', nodeMajor: 22, platforms: ['darwin-arm64'] };
  const key = randomUUID(), installationId = 'machine', id = 'mac', operationId = randomUUID();
  const digest = (value: string) => createHash('sha256').update(value).digest('hex');
  let saved: RemoteHostBrokerState = {
    keys: [[digest(key), { installationId, kind: 'device', expires: Number.MAX_SAFE_INTEGER }]],
    hosts: [{ id, installationId, name: id, legacyDsh: false, providers: [] }], bindings: [], creations: [],
    teamHolds: [{ hostId: id, generation: 1, phase: 'drain' }],
  };
  const requests: string[] = [];
  const start = async () => {
    const server = createServer();
    const broker = createRemoteHostBroker({ origin: 'http://localhost', durable: true, initialState: structuredClone(saved),
      teamRegistration: (host, installation) => host === id && installation === installationId ? 'selected' : 'conflict',
      controllerReleases: { latest: async () => release }, heartbeatIntervalMs: 100, heartbeatTimeoutMs: 80,
      onStateChange: value => { saved = structuredClone(value); } });
    broker.install(server);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('No address');
    const url = 'http://127.0.0.1:' + address.port;
    let closed = false;
    const close = async () => {
      if (closed) return;
      closed = true;
      await broker.close();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    };
    onTestFinished(close);
    const call = (body?: object, path = 'teams/maintenance/mac') => fetch(url + '/v1/remote/' + path, {
      signal: AbortSignal.timeout(2500), ...(body ? { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}) });
    const connect = async (updated: boolean) => {
      const socket = new WebSocket(url.replace('http:', 'ws:') + '/ws/remote-host', { headers: { authorization: 'Bearer ' + key } });
      await once(socket, 'open');
      const first = once(socket, 'message');
      socket.on('message', data => {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'heartbeat') socket.send(JSON.stringify({ uplinkVersion: 2, type: 'heartbeat_ack', nonce: msg.nonce }));
        if (msg.type !== 'rpc_request') return;
        requests.push(msg.method + ' ' + msg.path);
        const phase = msg.method === 'POST' ? 'waiting' : requests.length === 2 ? 'restarting' : 'succeeded';
        socket.send(JSON.stringify({ uplinkVersion: 2, type: 'rpc_response', requestId: msg.requestId, status: msg.method === 'POST' ? 202 : 200,
          body: JSON.stringify({ phase, version: release.version, operationId, updatedAt: Date.now() }) }));
      });
      socket.send(JSON.stringify({ uplinkVersion: 2, type: 'register', credentialRotation: true, installationId, name: id, providers: [],
        controller: { remoteUpdate: true, nodeMajor: 22, platform: 'darwin', arch: 'arm64', version: updated ? release.version : '0.3.63',
          revision: updated ? release.revision : 'c'.repeat(40) } }));
      expect(JSON.parse((await first)[0].toString())).toMatchObject({ type: 'registered', hostId: id });
    };
    return { connect, call, close };
  };
  const offline = await start();
  const response = await offline.call({ action: 'authorize_update', generation: 1, version: release.version,
    targetRevision: release.revision, acceptInterruption: true, installation: digest(JSON.stringify([installationId])) });
  expect(await response.json()).toMatchObject({ phase: 'drain', generation: 2 });
  await offline.close();
  const before = await start();
  await before.connect(false);
  expect(requests).toEqual([]);
  expect((await before.call({ version: release.version, operationId }, 'hosts/mac/controller-update')).status).toBe(202);
  expect(saved.teamHolds).toMatchObject([{ phase: 'drain', generation: 3, approval: { operation: { id: operationId } } }]);
  await before.close();
  const after = await start();
  await after.connect(true);
  await expect.poll(() => saved.teamHolds?.[0]?.phase, { timeout: 2500 }).toBe('open');
  expect(requests).toEqual(['POST /remote/controller-update', 'GET /remote/controller-update', 'GET /remote/controller-update']);
  await after.close();
  const restored = await start();
  expect(await (await restored.call()).json()).toMatchObject({ phase: 'open', generation: 4, revision: release.revision,
    fenced: false, completedUpdate: { operation: { id: operationId } } });
}, 8000);
