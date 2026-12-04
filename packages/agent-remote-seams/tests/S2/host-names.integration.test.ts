import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentProviderAdapter } from '@orchardworks/agent-provider-sdk';
import { createAgentHost, runHostRequest, runSessionCommand, type AgentHostDirectory, type HostAccess } from '@orchardworks/agent-remote-controller';
import { connectToRelay } from '@orchardworks/agent-remote-fixtures';
import { createHostBroker } from '@orchardworks/agent-relay-core';
import { createRemoteHostUplinkClient, type RemoteHostUplinkClientOptions } from '@orchardworks/agent-session-runtime';

/**
 * S2, a Host's name over the real Relay and the real Controller host joined by an in-memory socket. What only the two decide: the owner's name is kept
 * by the Relay beside the machine-reported one, a Controller that registers again does not overwrite it, and the command line's `session read` says
 * which computer the session is on by that name.
 */
const closers: Array<() => Promise<void> | void> = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });

describe('S2 Host names over the uplink', () => {
  it('renames a Host through the Relay, and session read then names it; clearing goes back to the machine name', async () => {
    const broker = createHostBroker({ origin: 'http://relay.test', rpcTimeoutMs: 1000, ownerSubject: 'owner' });
    closers.push(() => broker.close());
    const owner = { principalSubject: () => 'owner' };
    const { key } = await (await broker.handleRequest(new Request('http://relay.test/v1/remote/pairings', { method: 'POST', body: '{}' }), owner))!.json();
    const adapter: AgentProviderAdapter = { descriptor: { providerId: 'codex', displayName: 'CODEX' }, async createSession() { throw new Error('unused'); }, async resumeSession() { throw new Error('unused'); } };
    const directory: AgentHostDirectory = { providerId: 'codex', create: async () => 'codex-1', workspaces: async () => [], async open() { throw new Error('unused'); }, async close() {},
      list: async () => [{ nativeSessionId: 'native-1', providerId: 'codex', title: 'Fix billing', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', state: 'idle' as const }] };
    const stateDir = await mkdtemp(join(tmpdir(), 'seam-host-names-'));
    closers.push(() => rm(stateDir, { recursive: true, force: true, maxRetries: 5 }));
    const connect = connectToRelay(broker, closers);
    const relayRequest = async (method: string, path: string, body?: unknown) => {
      const reply = await broker.handleRequest(new Request(`http://relay.test${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), owner);
      return { status: reply!.status, data: await reply!.json() };
    };
    const host = createAgentHost({ registrations: [{ adapter, directory }], installationId: 'named-host', name: 'homelab', incidents: { stateDir, controllerVersion: '9.9.9' },
      uplink: { url: 'ws://relay.test/ws/remote-host', remoteKey: key as string },
      uplinkClient: (options: RemoteHostUplinkClientOptions) => createRemoteHostUplinkClient({ reconnectBaseDelayMs: 10, reconnectMaxDelayMs: 40, ...options, connect }),
      relayRequest: relayRequest as never,
      // The command line's sign-in reaches the Relay's Host list as the owner.
      forwardCommand: async (_scope, hostId, request) => runHostRequest(request, { id: async () => hostId || undefined, host: async () => ({ status: 404, data: {} }), relay: relayRequest as never, describe: async () => ({}) }) });
    closers.push(() => host.close());
    const { hostId } = await host.ready;

    const access: HostAccess = { id: async () => hostId, host: async () => ({ status: 404, data: {} }), relay: relayRequest as never, describe: async () => ({}) };
    expect(await runHostRequest({ command: 'rename', name: 'Main Mac' }, access)).toEqual({ result: { host: { id: hostId, name: 'Main Mac', machineName: 'homelab', nameSet: true } } });

    const readSession = async () => {
      let output = '';
      const channel = { caller: 'owner' as const, call: async (scope: string, request: Record<string, unknown>) => host.command(scope, request, { kind: 'owner' }) };
      expect(await runSessionCommand(['read', `${hostId}/codex/native-1`, '--limit', '0'], {}, text => { output += text; }, { channel })).toBe(0);
      return JSON.parse(output);
    };
    expect(await readSession()).toMatchObject({ session: { address: `${hostId}/codex/native-1`, title: 'Fix billing' }, host: { id: hostId, name: 'Main Mac' } });
    expect((await relayRequest('GET', '/v1/remote/hosts')).data.hosts).toEqual([expect.objectContaining({ id: hostId, name: 'Main Mac', machineName: 'homelab', nameSet: true })]);

    expect(await runHostRequest({ command: 'rename', name: null }, access)).toEqual({ result: { host: { id: hostId, name: 'homelab', machineName: 'homelab', nameSet: false } } });
    expect(await readSession()).toMatchObject({ host: { id: hostId, name: 'homelab' } });
  });
});
