// @vitest-environment node
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer } from 'ws';
import { afterEach, describe, expect, it } from 'vitest';
import { createAgentRemoteRelay, createRemoteHostUplinkClient, type RemoteHostUplinkClient } from '@orchardworks/agent-session-runtime';
import { createRemoteHostBroker } from './remote-host-broker.js';

/**
 * A Host whose uplink socket is cut and returns shows the page `reconnecting` for the length of the grace and never `offline`; one that
 * stays away longer than the grace shows `offline`. Real loopback HTTP and WebSocket, the real Relay broker and the real uplink client.
 */
const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

async function setup(reconnectGraceMs: number) {
  const broker = createRemoteHostBroker({ origin: 'http://127.0.0.1:6175', reconnectGraceMs, reconnectWaitMs: 100, heartbeatIntervalMs: 60_000, heartbeatTimeoutMs: 30_000 });
  const server: Server = createServer((_, response) => { response.statusCode = 404; response.end(); });
  broker.install(server);
  const connections = new Set<import('node:net').Socket>();
  server.on('connection', socket => { connections.add(socket); socket.on('close', () => connections.delete(socket)); });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const port = (server.address() as AddressInfo).port, base = `http://127.0.0.1:${port}`;
  let listening = true;
  cleanup.push(async () => { await broker.close(); server.closeAllConnections(); if (listening) await new Promise<void>(resolve => server.close(() => resolve())); });
  const { key } = await (await fetch(`${base}/v1/remote/pairings`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json() as { key: string };
  /** The page's Host list, from the Relay's HTTP handler. */
  const listed = async () => ((await (await broker.handleRequest(new Request(`${base}/v1/remote/hosts`)))!.json()) as { hosts: Array<{ online: boolean; reconnecting?: true }> }).hosts[0];
  return {
    base, key, listed,
    /** Cuts every connection of the Relay, as a network failure does; the Controller's socket ends without a close handshake. */
    sever: () => { for (const socket of connections) socket.destroy(); },
    /** The Relay stops accepting connections, so a Controller that was cut cannot return. */
    refuse: () => { listening = false; server.close(); },
  };
}

function startController(base: string, key: string) {
  const relay = createAgentRemoteRelay({ providers: [] });
  const client: RemoteHostUplinkClient = createRemoteHostUplinkClient({ relay, url: `${base.replace('http:', 'ws:')}/ws/remote-host`, remoteKey: key, installationId: 'machine', name: 'Machine', providers: [],
    resolveSession: () => undefined, control: async () => ({ status: 404, body: '{}' }), reconnectBaseDelayMs: 20, reconnectMaxDelayMs: 40 });
  cleanup.push(async () => { await client.close(); await relay.close(); });
  return client;
}

/** The distinct states the page's Host list showed, in order, while `during` ran. */
async function observe(listed: () => Promise<{ online: boolean; reconnecting?: true } | undefined>, during: () => Promise<void>, atLeastMs: number) {
  const seen: string[] = [];
  let running = true;
  const work = during().finally(() => { running = false; });
  const until = Date.now() + atLeastMs;
  while (running || Date.now() < until) {
    const host = await listed().catch(() => undefined);
    const state = !host ? 'none' : host.online ? 'online' : host.reconnecting ? 'reconnecting' : 'offline';
    if (seen.at(-1) !== state) seen.push(state);
    await new Promise(resolve => setTimeout(resolve, 4));
  }
  await work;
  return seen;
}

describe('the uplink dropping and coming back', () => {
  it('shows the Host as reconnecting, never offline, when its socket is cut and it registers again within the grace', async () => {
    const { base, key, listed, sever } = await setup(3_000);
    const client = startController(base, key);
    await client.ready;
    const seen = await observe(listed, async () => { sever(); }, 600);
    expect(seen).not.toContain('offline');
    expect(seen.at(-1)).toBe('online');
    expect(seen).toContain('reconnecting');
  });

  it('shows the Host as offline once it has been away for longer than the grace', async () => {
    const { base, key, listed, sever, refuse } = await setup(250);
    const client = startController(base, key);
    await client.ready;
    const seen = await observe(listed, async () => { refuse(); sever(); }, 600);
    expect(seen).toEqual(['online', 'reconnecting', 'offline']);
  });
});
