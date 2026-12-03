import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentProviderAdapter } from '@orchardworks/agent-provider-sdk';
import { createAgentHost, runHostRequest, type AgentHostDirectory, type HostAccess } from '@orchardworks/agent-remote-controller';
import { connectToRelay } from '@orchardworks/agent-remote-fixtures';
import { createHostBroker } from '@orchardworks/agent-relay-core';
import { createRemoteHostUplinkClient, type RemoteHostUplinkClientOptions } from '@orchardworks/agent-session-runtime';
import type { SessionRequestSummary } from '@orchardworks/agent-remote-protocol';

/**
 * S2, one request id from the page to the Controller's records, with the real Controller host and the real Relay joined by an in-memory socket.
 * What is asserted is what only the two decide: the Relay adopts the page's id for its request to the Host, the Controller observes the open under
 * it and answers with a precise code, and `host incidents read` merges the Controller's record with the Relay's leg of the same request.
 */
const closers: Array<() => Promise<void> | void> = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });
const pause = () => new Promise(resolve => setTimeout(resolve, 20));

describe('S2 session observability over the uplink', () => {
  it('carries the page request id to the Relay leg and the Controller incident, and reads both legs together', async () => {
    const broker = createHostBroker({ origin: 'http://relay.test', rpcTimeoutMs: 1000, ownerSubject: 'owner' });
    closers.push(() => broker.close());
    const owner = { principalSubject: () => 'owner' };
    const pairing = await broker.handleRequest(new Request('http://relay.test/v1/remote/pairings', { method: 'POST', body: '{}' }), owner);
    const { key } = await pairing!.json();
    const adapter: AgentProviderAdapter = { descriptor: { providerId: 'codex', displayName: 'CODEX' },
      async createSession() { throw new Error('unused'); }, async resumeSession() { throw new Error('unused'); } };
    const directory: AgentHostDirectory = { providerId: 'codex', list: async () => [], workspaces: async () => [], create: async () => 'codex-1',
      async open() { throw new Error('the CLI refused the resume: SECRET CONVERSATION TEXT'); }, async close() {} };
    const stateDir = await mkdtemp(join(tmpdir(), 'seam-incidents-'));
    closers.push(() => rm(stateDir, { recursive: true, force: true, maxRetries: 5 }));
    const diagnostics: Array<{ requestId: string; event: string }> = [];
    const summaries: SessionRequestSummary[] = [];
    const connect = connectToRelay(broker, closers);
    const host = createAgentHost({ registrations: [{ adapter, directory }], installationId: 'observed-host', name: 'Host', incidents: { stateDir, controllerVersion: '9.9.9' },
      uplink: { url: 'ws://relay.test/ws/remote-host', remoteKey: key as string },
      uplinkClient: (options: RemoteHostUplinkClientOptions) => createRemoteHostUplinkClient({ reconnectBaseDelayMs: 10, reconnectMaxDelayMs: 40, ...options, connect }),
      onRequestDiagnostic(diagnostic) { diagnostics.push(diagnostic); }, onRequestSummary(summary) { summaries.push(summary); } });
    closers.push(() => host.close());
    const { hostId } = await host.ready;
    const call = (path: string, init?: RequestInit) => broker.handleRequest(new Request(`http://relay.test/v1/remote/hosts/${hostId}/${path}`, init), owner);

    const response = await call('attach', { method: 'POST', headers: { 'x-arc-request-id': 'req-page-1' }, body: JSON.stringify({ providerId: 'codex', nativeSessionId: 'native-1' }) });
    expect(response?.status).toBe(503);
    expect(await response!.json()).toMatchObject({ code: 'resume_rejected', requestId: 'req-page-1' });
    expect(diagnostics).toContainEqual(expect.objectContaining({ event: 'host_request_started', requestId: 'req-page-1' }));
    expect(summaries).toMatchObject([{ event: 'session_open_completed', requestId: 'req-page-1', outcome: 'failed', code: 'resume_rejected' }]);
    expect(summaries[0]!.stages.map(stage => [stage.name, stage.outcome])).toContainEqual(['open', 'failed']);

    let list: { incidents: Array<{ id: string }> } = { incidents: [] };
    for (let attempt = 0; attempt < 50 && !list.incidents.length; attempt++) { await pause(); list = await (await call('incidents'))!.json(); }
    expect(list.incidents).toHaveLength(1);

    const answer = (path: string) => call(path)!.then(async reply => ({ status: reply!.status, data: await reply!.json() }));
    const access: HostAccess = { id: async () => hostId, host: (_method, path) => answer(path), relay: (_method, path) => answer(path.replace(`/v1/remote/hosts/${hostId}/`, '')), describe: async () => ({}) };
    const read = await runHostRequest({ command: 'incidents', action: 'read', incidentId: list.incidents[0]!.id }, access);
    expect(read).toMatchObject({ result: {
      controller: { requestId: 'req-page-1', code: 'resume_rejected', trigger: 'open_failed', stoppedAt: 'open', operation: 'session_attach', controller: { version: '9.9.9' } },
      relay: { requestId: 'req-page-1', kind: 'attach', outcome: 'answered', events: expect.arrayContaining([expect.objectContaining({ event: 'rpc_sent' }), expect.objectContaining({ event: 'rpc_answered', status: 503 })]) } } });
    expect(JSON.stringify(read)).not.toContain('SECRET CONVERSATION TEXT');
    expect((await call('incidents', { method: 'GET' }))?.status).toBe(200);
  });
});
