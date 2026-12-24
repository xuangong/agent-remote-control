// Runs only disposable launcher children. No service manager, real CLI credentials or system prompt.
import { test } from 'node:test';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { promisify } from "node:util";
import { spawn, execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join, resolve, dirname } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';

const { WebSocketServer } = createRequire(resolve('packages/agent-controller/package.json'))('ws');
const root = import.meta.dirname;
const archive = suffix => resolve(process.env.TEST_ARCHIVES, suffix + '.tgz');
const sha = {
  66: '9985215293fe41c1600842457ad6b5a996cea90118bd513be37680c5b3f6477b',
  67: 'ad457a883d893e2472fa393fb78bc9eb4da8021b81e28a5a31f2bf4600e994a3',
};
for (const suffix of ['66', '67']) assert.equal(createHash('sha256').update(await readFile(archive(suffix))).digest('hex'), sha[suffix]);

for (const suffix of ['66', '67']) test('local owner setup on released Controller 0.3.' + suffix, { timeout: 95000 }, async t => {
  const home = await mkdtemp('/private/tmp/arc-owner-test-');
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  let installation, running, wizard, exit;
  server.on('connection', socket => socket.on('message', raw => {
    const message = JSON.parse(String(raw));
    if (message.type !== 'register') return;
    installation ??= message.installationId;
    assert.equal(message.installationId, installation);
    socket.send(JSON.stringify({ uplinkVersion: 2, type: 'registered', hostId: 'fixture-host',
      pairingPurpose: 'host-only', heartbeat: { intervalMs: 30000, timeoutMs: 10000 } }));
  }));
  t.after(async () => {
    if (wizard?.exitCode === null) wizard.kill();
    if (running?.exitCode === null) { running.kill(); await exit; }
    for (const socket of server.clients) socket.terminate();
    server.close();
    await rm(home, { recursive: true, force: true, maxRetries: 4 });
  });
  const env = { HOME: home, TMPDIR: home, PATH: dirname(process.execPath) + ':/usr/bin:/bin',
    npm_config_userconfig: '/dev/null', npm_config_globalconfig: home + '/globals', npm_config_cache: home + '/cache',
    TEST_ARCHIVE: archive('67'), AGENT_HOST_STATE_DIR: home, AGENT_HOST_WORKSPACE: home,
    AGENT_HOST_CODEX_ONLY: '1', AGENT_HOST_PROVIDERS: 'codex', AGENT_HOST_CODEX: join(home, 'codex.cjs'),
    AGENT_HOST_CODEX_SOCKET: join(home, 'unused.sock'), AGENT_HOST_CODEX_AUTO_START: '0', AGENT_HOST_CODEX_USER_SKILLS: '0',
    AGENT_HOST_LAUNCHD: '1', AGENT_HOST_OPENCODE_AUTO_START: '0', AGENT_HOST_SERVER: 'http://127.0.0.1:' + server.address().port,
    AGENT_HOST_REMOTE_KEY: 'synthetic-loopback', NODE_OPTIONS: '--import=' + new URL('./catalog.mjs', import.meta.url).href };
  const exec = (file, args, timeout = 15000) => execFileSync(file, args, { cwd: home, env, timeout, encoding: 'utf8', stdio: 'pipe' });
  await writeFile(join(home, 'test-only'), '');
  await writeFile(join(home, 'codex.cjs'), "console.log('codex-cli 0.155.0');");
  exec('tar', ['-xzf', archive(suffix)]);
  const launcher = join(home, 'package/dist/launcher.js');
  const bin = join(home, 'bin');
  await mkdir(bin);
  await symlink(launcher, join(bin, 'agent-remote-controller'));
  const start = async () => {
    running = spawn(process.execPath, [launcher, '_serve'], { env, cwd: home, stdio: ['ignore', 'ignore', 'inherit'] });
    exit = once(running, 'exit');
    for (let count = 0; count < 100; count++) {
      assert.equal(running.exitCode, null);
      if (await readFile(home + '/daemon.json').then(() => true, () => false)) return;
      await delay(100);
    }
    throw Error('Controller startup deadline');
  };
  await start();
  const install = () => promisify(execFile)('/bin/sh', [resolve('install.sh'), '--yes', '--state-dir', home, '--bin-dir', bin,
    '--version', '0.3.67'], { cwd: home, env, timeout: 45000 });
  await assert.rejects(install, e => e.code === 1 && /persistent owner public key/.test(e.stderr));
  wizard = spawn(resolve(process.env.TEST_WIZARD), [home], { env, cwd: home, stdio: ['pipe', 'pipe', 'inherit'] });
  const finished = once(wizard, 'exit');
  const lines = createInterface({ input: wizard.stdout })[Symbol.asyncIterator]();
  const read = async () => (await lines.next()).value;
  const first = await read();
  assert.match(first, /^registered [a-f0-9]{64}$/);
  const fingerprint = first.split(' ')[1];
  assert.equal(JSON.parse(exec(process.execPath, [launcher, 'owner-key-check', fingerprint])).fingerprint, fingerprint);
  await assert.rejects(install, e => e.code === 1 && /persistent owner public key/.test(e.stderr));
  wizard.stdin.write('restart\n');
  assert.equal(await read(), 'stopped');
  assert.equal((await exit)[0], 0);
  await start();
  wizard.stdin.write('ready\n');
  assert.equal(await read(), 'verified 0.3.' + suffix);
  const result = await install();
  if (suffix === '66') assert.match(result.stdout, /Controller 0.3.67 update completed/);
  else assert.match(result.stdout, /No compatible newer release/);
  wizard.stdin.write('readback\n');
  assert.equal(await read(), 'readback 0.3.67');
  assert.equal((await finished)[0], 0);
});
