import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentProviderAdapter } from '@orchardworks/agent-provider-sdk';
import type { RemoteHostUplinkClientOptions, RemoteHostUplinkDiagnostic } from '@orchardworks/agent-session-runtime';
import { afterEach, describe, expect, it } from 'vitest';
import { createAgentHost, type AgentHostDirectory, type AgentHostUplinkDiagnostic } from './host.js';

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

const adapter: AgentProviderAdapter = { descriptor: { providerId: 'codex', displayName: 'Codex' },
  async createSession() { throw new Error('unused'); }, async resumeSession() { throw new Error('unused'); } };
const directory: AgentHostDirectory = { providerId: 'codex', list: async () => [], workspaces: async () => [], async create() { return 'x'; }, async open() { throw new Error('unused'); }, async close() {} };

async function controller() {
  const stateDir = await mkdtemp(join(tmpdir(), 'arc-drops-')); roots.push(stateDir);
  let uplink!: RemoteHostUplinkClientOptions;
  const seen: AgentHostUplinkDiagnostic[] = [];
  const host = createAgentHost({ registrations: [{ adapter, directory }], installationId: 'installation', name: 'Host', uplink: { url: 'ws://relay.test/ws', remoteKey: 'key' },
    incidents: { stateDir, controllerVersion: '0.3.32' }, onDiagnostic: diagnostic => { seen.push(diagnostic); },
    uplinkClient: options => { uplink = options; return { ready: Promise.resolve({ hostId: 'host' }), close: async () => {}, teamSuccession: false } as never; } });
  const drop = (reason: RemoteHostUplinkDiagnostic['reason'], connectionMs?: number) => uplink.onDiagnostic!({ event: 'disconnected', connectionId: 1, registered: true, reason, ...(connectionMs === undefined ? {} : { connectionMs }) });
  const incidents = async () => { try { return await readdir(join(stateDir, 'incidents')); } catch { return []; } };
  return { host, drop, seen, stateDir, incidents };
}

describe('the Controller over repeated uplink drops', () => {
  it('logs each drop with the machine facts, and leaves a host_flapping incident at the fifth within ten minutes', async () => {
    const run = await controller();
    for (const reason of ['registration_timeout', 'heartbeat_timeout', 'registration_timeout', 'socket_closed'] as const) run.drop(reason, 30_000);
    expect(run.seen.filter(diagnostic => diagnostic.drop)).toHaveLength(4);
    expect(run.seen[0]!.drop).toMatchObject({ previousConnectionMs: 30_000, loadAverage: expect.any(Array), freeMemoryRatio: expect.any(Number) });
    expect(await run.incidents()).toEqual([]);
    run.drop('heartbeat_timeout', 61_000);
    await expect.poll(async () => (await run.incidents()).length, { timeout: 4000 }).toBeGreaterThan(0);
    const files = (await run.incidents()).filter(name => name.endsWith('.json'));
    const record = JSON.parse(await readFile(join(run.stateDir, 'incidents', files[0]!), 'utf8'));
    expect(record).toMatchObject({ trigger: 'host_flapping', flapping: { drops: 5, byReason: [{ reason: 'registration_timeout', count: 2 }, { reason: 'heartbeat_timeout', count: 2 }, { reason: 'socket_closed', count: 1 }] } });
    await run.host.close();
  });

  it('adds nothing of the sort to events that are not drops', async () => {
    const run = await controller();
    await run.host.ready;
    await run.host.close();
    expect(run.seen.every(diagnostic => diagnostic.drop === undefined)).toBe(true);
  });
});
