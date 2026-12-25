// The packed candidate must retain an update path after landing on a keyless Mac.
// This offline probe uses a disposable public key. It never approves a browser or sends an update.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { controllerBuildProvenance } from './lib/build-provenance.mjs';

const root = resolve(import.meta.dirname, '..');
const require = createRequire(join(root, 'packages/agent-controller/package.json'));
const { WebSocketServer } = require('ws');
const { version } = require('./package.json');
const artifact = join(root, 'dist/agent-remote-controller', 'orchardworks-agent-remote-controller-' + version + '.tgz');
const json = async path => JSON.parse(await readFile(path, 'utf8'));

// The same read-only query the CLI uses before contacting the public release catalog.
async function controllerInfo(state) {
  const { socket, token } = await json(join(state, 'daemon.json'));
  const client = createConnection(socket);
  client.setTimeout(5000, () => client.destroy(new Error('Controller info timed out')));
  client.end(JSON.stringify({ action: 'controller-info', token }));
  let data = '';
  for await (const chunk of client.setEncoding('utf8')) data += chunk;
  return JSON.parse(data);
}

test('the managed candidate preserves a keyless installation and admits the owner key after restart', {
  timeout: 50000, skip: process.platform === 'win32',
}, async t => {
  const home = await mkdtemp(join(process.platform === 'darwin' ? '/private/tmp' : tmpdir(), 'arc-continuity-'));
  const state = join(home, 'state'), updates = join(state, 'controller-updates');
  const pkg = join(updates, 'packages', version, 'node_modules/@orchardworks/agent-remote-controller');
  const launcher = join(pkg, 'dist/launcher.js');
  const installationId = randomUUID();
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  let running;
  async function stop() {
    if (running?.exitCode === null && !running.signalCode) {
      const exit = once(running, 'exit');
      running.kill();
      await exit;
    }
  }
  t.after(async () => {
    await stop();
    for (const socket of server.clients) socket.terminate();
    server.close();
    await rm(home, { recursive: true, force: true, maxRetries: 3 });
  });
  const registrations = [];
  server.on('connection', (socket, request) => {
    socket.on('message', raw => {
      const message = JSON.parse(String(raw));
      if (message.type !== 'register') return;
      registrations.push({ message, params: new URL(request.url, 'http://localhost').searchParams });
      socket.send(JSON.stringify({ uplinkVersion: 2, type: 'registered', hostId: 'fixture', heartbeat: { intervalMs: 30000, timeoutMs: 15000 } }));
    });
  });
  await once(server, 'listening');
  const env = {
    HOME: home, TMPDIR: home, PATH: dirname(process.execPath) + ':/usr/bin:/bin',
    AGENT_HOST_STATE_DIR: state, AGENT_HOST_WORKSPACE: home, AGENT_HOST_CODEX_ONLY: '1', AGENT_HOST_PROVIDERS: 'codex',
    AGENT_HOST_CODEX: join(home, 'unused'), AGENT_HOST_CODEX_SOCKET: join(home, 'unused.sock'),
    AGENT_HOST_CODEX_AUTO_START: '0', AGENT_HOST_CODEX_USER_SKILLS: '0', ...(process.platform === 'darwin' ? { AGENT_HOST_LAUNCHD: '1' } : { AGENT_HOST_SUPERVISOR: 'systemd' }),
    AGENT_HOST_OPENCODE_AUTO_START: '0', AGENT_HOST_SERVER: 'http://127.0.0.1:' + server.address().port, AGENT_HOST_REMOTE_KEY: randomUUID(),
  };
  const exec = (file, args) => promisify(execFile)(file, args, { cwd: home, env, timeout: 12000 });
  const cli = (...args) => exec(process.execPath, [launcher, ...args]);
  await mkdir(pkg, { recursive: true });
  if (process.argv.includes('--workspace')) {
    // The pre-push gate already built the workspace. Use its real dependencies without fetching a package.
    const source = join(root, 'packages/agent-controller');
    await cp(join(source, 'dist'), join(pkg, 'dist'), { recursive: true });
    await copyFile(join(root, 'scripts/controller-launcher.mjs'), launcher);
    await copyFile(join(source, 'package.json'), join(pkg, 'package.json'));
    await symlink(join(source, 'node_modules'), join(pkg, 'node_modules'), 'dir');
    await writeFile(join(pkg, 'build-info.json'), JSON.stringify({ version, ...await controllerBuildProvenance(root) }));
  } else {
    await exec('tar', ['-xzf', artifact, '-C', pkg, '--strip-components=1']);
  }
  await writeFile(join(state, 'installation-id'), installationId);
  await writeFile(join(updates, 'current.json'), JSON.stringify({ version }));
  const receipt = JSON.stringify({ phase: 'succeeded', operationId: 'legacy-install', version, updatedAt: 1 });
  await writeFile(join(updates, 'status.json'), receipt);

  async function start() {
    const before = registrations.length;
    running = spawn(process.execPath, [launcher, '_serve'], { cwd: home, env, timeout: 40000, stdio: 'inherit' });
    for (let attempt = 0; attempt < 100; attempt++) {
      assert.equal(running.exitCode, null);
      if (registrations.length > before && await readFile(join(state, 'daemon.json')).catch(() => undefined)) break;
      await sleep(100);
    }
    assert.ok(registrations.length > before, 'the candidate did not reconnect');
    const { message, params } = registrations.at(-1);
    assert.equal(message.installationId, installationId);
    assert.equal(message.controller.version, version);
    assert.equal(message.controller.remoteUpdate, true);
    assert.equal(message.providerExecutables, true, 'the Relay needs executable discovery for browser enrollment');
    assert.equal(params.get('trustedDevice'), '1', 'missing browser enrollment route');
    assert.equal(params.get('persistentTrust'), '1', 'missing durable update grant route');
  }
  await start();
  const pub = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' });
  const fingerprint = createHash('sha256').update(pub).digest('hex');
  const check = () => cli('owner-key-check', fingerprint);
  await assert.rejects(check(), /Owner key missing/);
  assert.equal((await controllerInfo(state)).ownerKeyReady, false);
  await writeFile(join(state, 'owner-public-key.spki'), pub.toString('base64') + '\n', { flag: 'wx', mode: 0o600 });
  assert.deepEqual(JSON.parse((await check()).stdout), { configured: true, fingerprint });
  assert.equal((await controllerInfo(state)).ownerKeyReady, false, 'a running daemon must not adopt a new key');
  await stop();
  await start();
  const info = await controllerInfo(state);
  assert.equal(info.ownerKeyReady, true, 'the verified public key must enable update checks on restart');
  assert.equal(info.identity.remoteUpdate, true);
  assert.equal(await readFile(join(updates, 'status.json'), 'utf8'), receipt);
});
