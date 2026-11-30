// @vitest-environment node
import { createServer } from 'node:http';
import { once } from 'node:events';
import { afterEach, expect, it } from 'vitest';
import { tellRelayUninstalled } from '@orchardworks/agent-remote-controller';
import { createAgentRemoteRelay, createRemoteHostUplinkClient } from '@orchardworks/agent-session-runtime';
import { createRemoteHostBroker, type RemoteHostBrokerState } from './remote-host-broker.js';

/** The uninstall notice over a real HTTP server and real WebSockets: the Controller's own client, the Node Relay's broker. */
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close(); });

async function relay(initialState?: RemoteHostBrokerState) {
  let saved: RemoteHostBrokerState | undefined;
  const server = createServer((_, res) => { res.writeHead(404); res.end(); });
  const broker = createRemoteHostBroker({ origin: 'http://localhost', durable: true, initialState, accessPolicy: { authorize: () => true },
    mutationPolicy: { validate: () => ({ status: 'allowed' }) }, onStateChange: state => { saved = structuredClone(state); } });
  broker.install(server); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); if (!address || typeof address === 'string') throw Error('No listener');
  const url = `http://127.0.0.1:${address.port}`;
  let closed = false;
  cleanups.push(async () => { if (closed) return; closed = true; await broker.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); });
  return { url, saved: () => saved, close: cleanups.at(-1)!,
    pair: async () => ((await (await fetch(`${url}/v1/remote/pairings`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json()) as { key: string }).key,
    hosts: async () => ((await (await fetch(`${url}/v1/remote/hosts`)).json()) as { hosts: Array<Record<string, unknown>> }).hosts };
}

/** A Controller that paired and holds its device credential, as the installer leaves it. */
async function pairedController(url: string, key: string, installationId: string) {
  const native = createAgentRemoteRelay({ providers: [] });
  let credential = key;
  const client = createRemoteHostUplinkClient({ relay: native, installationId, name: 'Workstation', providers: [{ providerId: 'codex', displayName: 'Codex' }],
    remoteKey: key, url: url.replace('http:', 'ws:') + '/ws/remote-host', onCredential: async value => { credential = value; },
    resolveSession: () => undefined, control: async () => ({ status: 404, body: '{}' }) });
  await client.ready; await client.close(); await native.close();
  return { credential };
}

it('records the Host as uninstalled over a real WebSocket, keeps it listed and saved, and a restart still lists it', async () => {
  const first = await relay();
  const { credential } = await pairedController(first.url, await first.pair(), 'workstation');
  expect(credential).not.toMatch(/^$/);
  const before = (await first.hosts())[0]!;
  expect(before).toMatchObject({ name: 'Workstation' });
  expect(before).not.toHaveProperty('uninstalled');

  const answer = await tellRelayUninstalled({ connection: { serverUrl: first.url, remoteKey: credential, environment: {} }, installationId: 'workstation', name: 'Workstation',
    onCredential: async () => undefined, closeWaitMs: 2000 });
  expect(answer.uninstalledAt).toBeGreaterThan(Date.now() - 60_000);
  await expect.poll(async () => (await first.hosts())[0]).toMatchObject({ id: before.id, online: false, uninstalled: true, uninstalledAt: answer.uninstalledAt });
  expect(first.saved()?.hosts).toEqual([expect.objectContaining({ id: before.id, uninstalledAt: answer.uninstalledAt })]);

  const state = first.saved(); await first.close();
  const second = await relay(state);
  expect(await second.hosts()).toEqual([expect.objectContaining({ id: before.id, online: false, uninstalled: true, uninstalledAt: answer.uninstalledAt })]);

  // A Controller that registers again as the same installation is installed again.
  const again = createAgentRemoteRelay({ providers: [] });
  const client = createRemoteHostUplinkClient({ relay: again, installationId: 'workstation', name: 'Workstation', providers: [{ providerId: 'codex', displayName: 'Codex' }],
    remoteKey: credential, url: second.url.replace('http:', 'ws:') + '/ws/remote-host', onCredential: async () => undefined, resolveSession: () => undefined, control: async () => ({ status: 404, body: '{}' }) });
  cleanups.push(async () => { await client.close(); await again.close(); });
  await client.ready;
  const [host] = await second.hosts();
  expect(host).toMatchObject({ id: before.id, online: true });
  expect(host).not.toHaveProperty('uninstalled');
}, 20000);

it('rejects, rather than hanging, when the Relay is not there', async () => {
  const gone = await relay(); const url = gone.url; await gone.close();
  await expect(tellRelayUninstalled({ connection: { serverUrl: url, remoteKey: 'arc_device_x', environment: {} }, installationId: 'workstation', name: 'Workstation',
    onCredential: async () => undefined, timeoutMs: 200, closeWaitMs: 50 })).rejects.toThrow();
}, 10000);
