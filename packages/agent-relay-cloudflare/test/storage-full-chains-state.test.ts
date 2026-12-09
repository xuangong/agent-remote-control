import { createHash } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { afterEach, expect, test, vi } from 'vitest';
import { buildCompleteRelayState } from '@orchardworks/agent-relay-core/testing';
import { CHAIN_LIMIT, CHAIN_RETENTION_MS, createWindowView } from '@orchardworks/agent-remote-protocol';
import { createHostedRelay, encodeValidatedHostedSnapshot } from '@orchardworks/agent-relay-core';
import { SqliteRelayStore } from '../src/storage.js';
import { SQL_SNAPSHOT_FORMAT } from '../src/storage-codec.js';
import { sqliteStorage } from './sqlite-storage.js';

const auth = { origin: 'https://relay.example', issuer: 'https://gateway.example', secret: 'workers-fixture-secret-01234567890123456789' };
const chief = 'b_' + '1'.repeat(32);
const FAR = 8_000_000_000_000;
const NOW = Date.now();
const chainId = (n: number) => `c_${n.toString(16).padStart(16, '0')}`;
const RECENT = 60, EXPIRED = CHAIN_LIMIT - RECENT;
afterEach(() => { vi.unstubAllGlobals(); });

/**
 * What the Worker before chain pruning on a new chain stored for an account at its limit: CHAIN_LIMIT chains, some past their retention,
 * a standing bot whose window view shows its session on the Host, and a Host key the Controller connects with.
 */
function previousState() {
  const state: any = structuredClone(buildCompleteRelayState(auth));
  const broker = state.tenants[0].broker;
  broker.keys.push([createHash('sha256').update('key').digest('hex'), { kind: 'device', installationId: 'installation', expires: FAR }]);
  const window = { schemaVersion: 3, id: 'g1', title: 'Chief', revision: 1, selectedViewId: 'v1', selectedPrimaryViewId: 'v1',
    views: [createWindowView('v1', { hostId: 'mapped-host', providerId: 'fixture', nativeSessionId: 'chief-session', title: 'Chief' }, 'primary')] };
  state.workspaceWindows = [{ subject: 'owner', id: 'g1', generation: 0, receipts: [], window, bots: { rank: 'm', members: { v1: { botId: chief } } } }];
  const chain = (n: number, updatedAt: number) => ({ id: chainId(n), cause: 'person', bot: chief, bots: [chief], messages: 1, turns: 1, created: 0, depth: 1, usage: { tokens: 10 }, startedAt: updatedAt, updatedAt });
  broker.chains = [
    ...Array.from({ length: RECENT }, (_, n) => chain(n, NOW - (n + 1) * 60_000)),
    ...Array.from({ length: EXPIRED }, (_, n) => chain(RECENT + n, NOW - CHAIN_RETENTION_MS - (n + 1) * 60_000)),
  ];
  state.bots = [{ subject: 'owner', botId: chief, chief: { kind: 'person' }, createdAt: 1, updatedAt: 1 }];
  return state;
}

function storePreviousState() {
  const { db, storage } = sqliteStorage();
  new SqliteRelayStore(storage, auth);
  const snapshot = encodeValidatedHostedSnapshot(previousState(), SQL_SNAPSHOT_FORMAT);
  for (const { manifest, chunks } of snapshot.records.values()) {
    db.prepare('INSERT INTO relay_snapshot_manifests (kind, identity, format, byte_length, chunk_count, digest) VALUES (?, ?, ?, ?, ?, ?)').run(manifest.kind, manifest.identity, manifest.format, manifest.byte_length, manifest.chunk_count, manifest.digest);
    for (const chunk of chunks) db.prepare('INSERT INTO relay_snapshot_chunks (kind, identity, ordinal, bytes) VALUES (?, ?, ?, ?)').run(chunk.kind, chunk.identity, chunk.ordinal, chunk.bytes);
  }
  db.exec('UPDATE relay_metadata SET version = ' + SQL_SNAPSHOT_FORMAT);
  return storage;
}

type Upgrade = { prepareUpgrade(request: Request): Promise<{ accept(socket: any): void } | Response | undefined> };

/** A Controller's socket to the Relay in memory: the Relay's upgrade decides, nothing listens on a port. */
function hostSocket(relay: Upgrade, url: string) {
  const client = new EventEmitter() as EventEmitter & { send(data: string): void; open: boolean };
  const listeners = new Set<(data: string, binary: boolean) => void | Promise<void>>();
  const closes = new Set<(details?: { code?: number }) => void>();
  client.open = false;
  const server = {
    readyState: 1, bufferedAmount: 0,
    send: (data: string) => { queueMicrotask(() => client.emit('message', data)); },
    close: (code?: number) => { client.open = false; for (const listener of closes) listener({ code: code ?? 1000 }); client.emit('close', code); },
    onMessage: (listener: (data: string, binary: boolean) => void | Promise<void>) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    onClose: (listener: (details?: { code?: number }) => void) => { closes.add(listener); return () => { closes.delete(listener); }; },
    onError: () => () => undefined,
  };
  client.send = data => { queueMicrotask(() => { for (const listener of listeners) void listener(data, false); }); };
  void relay.prepareUpgrade(new Request(url, { headers: { authorization: 'Bearer key' } })).then(prepared => {
    if (!prepared || prepared instanceof Response) { client.emit('error', new Error(`Upgrade refused: ${prepared?.status ?? 'unhandled'}`)); return; }
    prepared.accept(server); client.open = true; client.emit('open');
  });
  return client;
}

test('loads an account the previous Worker stored at its chain limit, and the person\'s choice for a new chain prunes and is recorded', async () => {
  const storage = storePreviousState();
  const loaded = new SqliteRelayStore(storage, auth);
  expect(loaded.initial.tenants[0]!.broker.chains).toHaveLength(CHAIN_LIMIT);

  // The gateway's account authority answers that the owner is active.
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ active: true, subject: 'owner', validUntil: Date.now() + 60_000 }), { status: 200 }));
  const relay = createHostedRelay({ ...auth, storage: loaded, successionEnrollment: true, scheduler: { schedule: async () => {}, cancel: async () => {} } });
  try {
    const socket = hostSocket(relay, `${auth.origin}/ws/remote-host?team=1&teamSuccession=1&tasks=1&assistants=1&coordinatorProvider=fixture`);
    await once(socket, 'open', { signal: AbortSignal.timeout(3000) });
    const registered = once(socket, 'message', { signal: AbortSignal.timeout(3000) });
    socket.send(JSON.stringify({ uplinkVersion: 2, type: 'register', installationId: 'installation', name: 'Host', providers: [{ providerId: 'fixture', displayName: 'Fixture' }] }));
    expect(JSON.parse((await registered)[0] as string)).toMatchObject({ type: 'registered', hostId: 'mapped-host' });

    const answered = new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('No team response.')), 3000);
      socket.on('message', (data: string) => { const packet = JSON.parse(data); if (packet.type === 'team_response' && packet.requestId === 'grant') { clearTimeout(timer); resolve(packet); } });
    });
    socket.send(JSON.stringify({ uplinkVersion: 2, type: 'team_request', requestId: 'grant', call: {
      action: 'chain_approval', owner: { providerId: 'fixture', nativeSessionId: 'chief-session' }, cause: { kind: 'person', messageId: 'new-turn' }, cwd: '/repo', grant: true } }));
    const response = await answered;
    expect(response.status, response.body).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ chain: expect.stringMatching(/^c_/) });
  } finally { await relay.close(); }

  const chains = new SqliteRelayStore(storage, auth).initial.tenants[0]!.broker.chains!;
  expect(chains.length).toBeLessThanOrEqual(CHAIN_LIMIT);
  expect(chains.every(chain => NOW - chain.updatedAt <= CHAIN_RETENTION_MS)).toBe(true);
  expect(chains).toHaveLength(RECENT + 1);
  expect(chains.filter(chain => chain.approvals?.length).map(chain => chain.approvals)).toEqual([[expect.objectContaining({ cwd: '/repo', applied: 0 })]]);
});
