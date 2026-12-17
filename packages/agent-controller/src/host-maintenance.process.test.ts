import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import { afterEach, expect, it } from 'vitest';

const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step(); });

/** A Relay that registers whatever Controller connects, then asks it what the test says, and answers what the Controller answers. */
async function fakeRelay() {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const address = server.address();
  if (typeof address === 'string') throw new Error('Expected a local port.');
  let socket: WebSocket | undefined; const waiting = new Map<string, (answer: { status: number; body: any }) => void>(); let registered: (() => void) | undefined, connections = 0;
  server.on('connection', (client, request) => {
    // The Controller first enrolls on a plain connection, then serves on one that declares its capabilities.
    if (!request.url?.includes('maintenance=1')) { client.on('message', raw => { if (JSON.parse(String(raw)).type === 'register') client.send(JSON.stringify({ uplinkVersion: 2, type: 'registered', hostId: 'maintenance-fixture', pairingPurpose: 'host-only', heartbeat: { intervalMs: 30000, timeoutMs: 10000 } })); }); return; }
    socket = client; connections += 1;
    client.on('message', raw => {
      const message = JSON.parse(String(raw));
      if (message.type === 'register') client.send(JSON.stringify({ uplinkVersion: 2, type: 'registered', hostId: 'maintenance-fixture', pairingPurpose: 'host-only', heartbeat: { intervalMs: 30000, timeoutMs: 10000 } }));
      if (message.type === 'rpc_response') waiting.get(message.requestId)?.({ status: message.status, body: message.body ? JSON.parse(message.body) : undefined });
      if (message.type === 'rpc_response' || message.type === 'register') registered?.();
    });
  });
  cleanup.push(async () => { for (const client of server.clients) client.terminate(); await new Promise<void>(done => server.close(() => done())); });
  return { port: address.port, get connections() { return connections; },
    async ask(method: 'GET' | 'POST', path: string, body?: unknown) {
      const requestId = `ask-${Math.random().toString(36).slice(2)}`;
      const answer = new Promise<{ status: number; body: any }>(done => waiting.set(requestId, done));
      socket!.send(JSON.stringify({ uplinkVersion: 2, type: 'rpc_request', requestId, method, path, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
      return answer;
    },
    async connected(count: number) { await expect.poll(() => connections, { timeout: 15_000 }).toBeGreaterThanOrEqual(count); await new Promise(done => setTimeout(done, 300)); } };
}

/** The Controller as a service manager runs it: a real process with the supervisor named in its environment; the test plays the manager. */
function startController(root: string, port: number, supervisor: 'systemd' | undefined): ChildProcess & { output: string } {
  const child = spawn(process.execPath, [resolve('dist/cli.js'), '_serve'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, AGENT_HOST_STATE_DIR: root, AGENT_HOST_WORKSPACE: root, AGENT_HOST_SERVER: `http://127.0.0.1:${port}`, AGENT_HOST_REMOTE_KEY: 'maintenance-fixture-key',
      AGENT_HOST_PROVIDERS: 'codex', AGENT_HOST_CODEX_ONLY: '1', AGENT_HOST_CODEX: join(root, 'codex.cjs'), AGENT_HOST_CODEX_CONNECTION: 'private', AGENT_HOST_OPENCODE_URL: 'http://127.0.0.1:1', AGENT_HOST_OPENCODE_AUTO_START: '0',
      AGENT_HOST_SUPERVISOR: supervisor, AGENT_HOST_LAUNCHD: undefined, AGENT_HOST_LAUNCHER: undefined, AGENT_HOST_MANAGED_UPDATES: undefined } }) as ChildProcess & { output: string };
  child.output = '';
  child.stdout!.on('data', data => { child.output += data; }); child.stderr!.on('data', data => { child.output += data; });
  cleanup.push(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
  return child;
}

it.skipIf(process.platform === 'win32')('restarts through its service manager: runs a clean shutdown, exits, and is confirmed in the history when the manager starts it again', async () => {
  const root = await mkdtemp(join(tmpdir(), 'controller maintenance '));
  cleanup.push(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  await writeFile(join(root, 'codex.cjs'), "console.log('codex-cli 0.155.0');");
  const relay = await fakeRelay();
  const first = startController(root, relay.port, 'systemd');
  await relay.connected(1);
  const status = await relay.ask('GET', '/remote/maintenance/status');
  expect(status).toMatchObject({ status: 200, body: { controller: { pid: first.pid, supervisor: 'systemd' } } });
  const startedAt = status.body.controller.startedAt as number;
  expect(await relay.ask('POST', '/remote/maintenance/restart', { operationId: 'restart-op-0001' })).toMatchObject({ status: 202, body: { supervisor: 'systemd', startedAt } });
  expect(await relay.ask('POST', '/remote/maintenance/restart', { operationId: 'restart-op-0002' })).toMatchObject({ status: 409, body: { code: 'restart_pending' } });
  await once(first, 'exit');
  expect(first.exitCode).toBe(0);
  await expect(readFile(join(root, 'daemon.json'))).rejects.toMatchObject({ code: 'ENOENT' });

  const second = startController(root, relay.port, 'systemd');
  await relay.connected(2);
  const later = await relay.ask('GET', '/remote/maintenance/status');
  expect(later.body.controller.pid).toBe(second.pid);
  expect(later.body.controller.startedAt).toBeGreaterThan(startedAt);
  const history = await relay.ask('GET', '/remote/maintenance/history');
  expect(history.body.entries[0]).toMatchObject({ action: 'restart', outcome: 'completed' });
  expect(history.body.entries[0].note.code).toBe('restart_back');
  second.kill('SIGTERM'); await once(second, 'exit');
}, 40_000);

it.skipIf(process.platform === 'win32')('refuses to restart a Controller that runs in the foreground, and keeps running', async () => {
  const root = await mkdtemp(join(tmpdir(), 'controller maintenance '));
  cleanup.push(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  await writeFile(join(root, 'codex.cjs'), "console.log('codex-cli 0.155.0');");
  const relay = await fakeRelay();
  const controller = startController(root, relay.port, undefined);
  await relay.connected(1);
  const answer = await relay.ask('POST', '/remote/maintenance/restart', { operationId: 'restart-op-0001' });
  expect(answer).toMatchObject({ status: 409, body: { code: 'unsupervised' } });
  await new Promise(done => setTimeout(done, 1500));
  expect(controller.exitCode).toBeNull();
  expect((await relay.ask('GET', '/remote/maintenance/status')).status).toBe(200);
  controller.kill('SIGTERM'); await once(controller, 'exit');
}, 30_000);
