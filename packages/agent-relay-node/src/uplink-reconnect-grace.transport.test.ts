// @vitest-environment node
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createAgentRemoteRelay, createRemoteHostUplinkClient, type RemoteHostUplinkClient } from '@orchardworks/agent-session-runtime';
import { createRemoteHostBroker } from './remote-host-broker.js';

/**
 * A Host whose uplink socket is cut and returns shows the page `reconnecting` for the length of the grace and never `offline`; one that
 * stays away longer than the grace shows `offline`. Real loopback HTTP and WebSocket, the real Relay broker and the real uplink client.
 */
const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

type HostState = 'none' | 'online' | 'reconnecting' | 'offline';

async function setup(reconnectGraceMs: number) {
  const broker = createRemoteHostBroker({ origin: 'http://127.0.0.1:6175', reconnectGraceMs, reconnectWaitMs: 100, heartbeatIntervalMs: 60_000, heartbeatTimeoutMs: 30_000 });
  const server: Server = createServer((_, response) => { response.statusCode = 404; response.end(); });
  const connections = new Set<import('node:net').Socket>();
  let held = false;
  // Registered before the broker's handlers, so a held connection is dropped before it can register.
  server.on('connection', socket => {
    if (held) { socket.destroy(); return; }
    connections.add(socket); socket.on('close', () => connections.delete(socket));
  });
  broker.install(server);
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const port = (server.address() as AddressInfo).port, base = `http://127.0.0.1:${port}`;
  let listening = true;
  cleanup.push(async () => { await broker.close(); server.closeAllConnections(); if (listening) await new Promise<void>(resolve => server.close(() => resolve())); });
  const { key } = await (await fetch(`${base}/v1/remote/pairings`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json() as { key: string };
  /** The state the page's Host list shows, from the Relay's HTTP handler. */
  const state = async (): Promise<HostState> => {
    const host = ((await (await broker.handleRequest(new Request(`${base}/v1/remote/hosts`)))!.json()) as { hosts: Array<{ online: boolean; reconnecting?: true }> }).hosts[0];
    return !host ? 'none' : host.online ? 'online' : host.reconnecting ? 'reconnecting' : 'offline';
  };
  return {
    base, key, state,
    /** Cuts every connection of the Relay, as a network failure does; the Controller's socket ends without a close handshake. */
    sever: () => { for (const socket of connections) socket.destroy(); },
    /** While held, the Relay drops each new connection, so the Controller keeps retrying and the page keeps the state it shows. */
    hold: (value: boolean) => { held = value; },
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

/** Records each distinct state the page's Host list shows, in order; `until` reads it until a state is reached. */
function observer(state: () => Promise<HostState>) {
  const seen: HostState[] = [];
  return {
    seen,
    async until(wanted: HostState) {
      while (seen.at(-1) !== wanted) {
        const current = await state();
        if (seen.at(-1) !== current) seen.push(current);
        if (current !== wanted) await new Promise(resolve => setTimeout(resolve, 4));
      }
    },
  };
}

describe('the uplink dropping and coming back', () => {
  it('shows the Host as reconnecting, never offline, when its socket is cut and it registers again within the grace', async () => {
    const { base, key, state, sever, hold } = await setup(3_000);
    const client = startController(base, key);
    await client.ready;
    const page = observer(state);
    await page.until('online');
    // The Controller cannot return until the page has shown the cut, so the test reads the state rather than racing the retry delay.
    hold(true);
    sever();
    await page.until('reconnecting');
    hold(false);
    await page.until('online');
    expect(page.seen).toEqual(['online', 'reconnecting', 'online']);
  });

  it('shows the Host as offline once it has been away for longer than the grace', async () => {
    const { base, key, state, sever, refuse } = await setup(250);
    const client = startController(base, key);
    await client.ready;
    const page = observer(state);
    await page.until('online');
    refuse(); sever();
    await page.until('offline');
    expect(page.seen).toEqual(['online', 'reconnecting', 'offline']);
  });
});
