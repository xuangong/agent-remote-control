import { expect, test } from 'vitest';
import { createRuntimeCostLog, routeKey } from '../src/runtime-cost-log.js';
import { callRelay } from '../src/relay-call.js';
import type { RelayEnvironment } from '../src/relay-object.js';

const commit = (durationMs: number, written: number) => ({ durationMs, changeMs: 0, capacityMs: 0, storeMs: durationMs, store: { records: 10, bytes: 1000, encoded: written, written } });

test('a route names the kind of request and never its account, Host or session', () => {
  expect(routeKey('GET', 'https://relay.example/u/acct_9f2c1/v1/remote/hosts')).toBe('GET /v1/remote/hosts');
  expect(routeKey('GET', 'https://relay.example/u/acct_9f2c1/v1/remote/hosts/3f1c9a2e-1b2c-4d5e-8f90-123456789abc/catalog?providerId=pi')).toBe('GET /v1/remote/hosts/:id/catalog');
  expect(routeKey('POST', 'https://relay.example/v1/remote/bots/b_7bfad1298aa4/messages')).toBe('POST /v1/remote/bots/:id/messages');
  expect(routeKey('GET', 'https://relay.example/ws/remote-host?successionEnrollment=3')).toBe('GET /ws/remote-host');
});

test('counts the commits each route caused per minute, and the ones no running request caused as background', async () => {
  const lines: string[] = []; let now = 0, heap = 52_000_000;
  const log = createRuntimeCostLog({ runtimeInstanceId: 'runtime', workerVersionId: 'version' }, line => lines.push(line), () => now, 60_000, () => heap);
  log.started('runtime_start', { records: 974, bytes: 3_040_000 });
  // A page read that renews its session commits once; another commits nothing.
  await log.request('GET /v1/remote/hosts', async () => { await Promise.resolve(); log.commit(commit(40, 2)); });
  await log.request('GET /v1/remote/hosts', async () => {});
  // A socket's message after its upgrade finished, and an alarm.
  let later!: () => void;
  await log.request('GET /ws/remote-host', async () => { later = () => log.commit(commit(30, 1)); });
  later();
  await log.request('alarm', async () => { log.commit(commit(10, 1)); log.commit(commit(5, 1)); });
  expect(lines).toHaveLength(1);
  heap = 61_000_000; now = 60_000;
  await log.request('GET /v1/remote/teams', async () => {});
  expect(lines.map(line => JSON.parse(line))).toEqual([
    { event: 'relay_object_started', runtimeInstanceId: 'runtime', workerVersionId: 'version', reason: 'runtime_start', loaded: { records: 974, bytes: 3_040_000 }, heapUsed: 52_000_000 },
    { event: 'relay_runtime_costs', runtimeInstanceId: 'runtime', workerVersionId: 'version', windowMs: 60_000, heapUsed: 61_000_000,
      routes: {
        'GET /v1/remote/hosts': { n: 2, commits: 1, commitMs: 40, written: 2, maxCommits: 1 },
        'GET /ws/remote-host': { n: 1, commits: 0, commitMs: 0, written: 0, maxCommits: 0 },
        alarm: { n: 1, commits: 2, commitMs: 15, written: 2, maxCommits: 2 },
        'GET /v1/remote/teams': { n: 1, commits: 0, commitMs: 0, written: 0, maxCommits: 0 },
      },
      background: { n: 1, commits: 1, commitMs: 30, written: 1, maxCommits: 1 } },
  ]);
});

test('a request that throws is still counted', async () => {
  const lines: string[] = []; let now = 0;
  const log = createRuntimeCostLog({ runtimeInstanceId: 'runtime' }, line => lines.push(line), () => now, 60_000, () => undefined);
  await expect(log.request('POST /v1/remote/teams', async () => { log.commit(commit(3, 1)); throw new Error('refused'); })).rejects.toThrow('refused');
  now = 60_000; log.flush();
  expect(JSON.parse(lines[0]!).routes['POST /v1/remote/teams']).toEqual({ n: 1, commits: 1, commitMs: 3, written: 1, maxCommits: 1 });
  expect(JSON.parse(lines[0]!)).not.toHaveProperty('heapUsed');
});

test('a call the runtime fails is logged with its reason and route, then fails as before', async () => {
  const lines: string[] = [];
  const reset = Object.assign(new Error('Durable Object\'s isolate exceeded its memory limit and was reset.'), { retryable: true, remote: true });
  const env = { RELAY: { getByName: () => ({ fetch: async () => { throw reset; } }) }, CF_VERSION_METADATA: { id: 'version' } } as unknown as RelayEnvironment;
  await expect(callRelay(env, new Request('https://relay.example/u/acct_1/v1/remote/teams'), line => lines.push(line))).rejects.toBe(reset);
  expect(lines.map(line => JSON.parse(line))).toEqual([{ event: 'relay_object_failed', route: 'GET /v1/remote/teams', workerVersionId: 'version',
    reason: 'Durable Object\'s isolate exceeded its memory limit and was reset.', retryable: true, remote: true }]);
  const answered = { RELAY: { getByName: () => ({ fetch: async () => new Response('ok') }) } } as unknown as RelayEnvironment;
  expect(await (await callRelay(answered, new Request('https://relay.example/v1/remote/hosts'), line => lines.push(line))).text()).toBe('ok');
  expect(lines).toHaveLength(1);
});
