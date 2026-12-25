// Local release regression on macOS. Use a built Relay and public GitHub release access.
// timeout 620 node --test scripts/local/controller-upgrade-history.mjs
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { createDeviceTrust } from '../../packages/agent-relay-core/dist/gateway-trusted-devices.js';
import { createRemoteHostBroker } from '../../packages/agent-relay-node/dist/remote-host-broker.js';

const sha = data => createHash('sha256').update(data).digest('hex');
const read = async path => JSON.parse(await readFile(path, 'utf8'));
for (const [next, supportsTrust] of [['0.3.66', false], ['0.3.70', true]]) {
  test('keyless 0.3.65 to ' + next + (supportsTrust ? ' advertises trust' : ' blocks the next upgrade'), {
    timeout: 290000, skip: process.platform !== 'darwin',
  }, async t => {
    const home = await mkdtemp('/private/tmp/arc-upgrade-');
    const state = join(home, 'state'), updates = join(state, 'controller-updates');
    const installationId = randomUUID(), key = randomUUID();
    const server = createServer();
    const broker = createRemoteHostBroker({
      durable: true, origin: 'http://localhost', ownerSubject: 'fixture', principalSubject: () => 'fixture',
      initialState: {
        keys: [[sha(key), { installationId, kind: 'device', expires: Number.MAX_SAFE_INTEGER }]],
        hosts: [{ id: 'first', installationId, name: 'first', legacyDsh: false, providers: [] }],
        bindings: [], creations: [], chains: [],
      },
    });
    let running;
    t.after(async () => {
      if (running?.exitCode === null && !running.signalCode) {
        const exit = once(running, 'exit');
        running.kill();
        await exit;
      }
      await broker.close();
      server.closeAllConnections();
      server.close();
      await rm(home, { recursive: true, force: true, maxRetries: 3 });
    });
    broker.install(server);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const env = {
      HOME: home, TMPDIR: home, PATH: dirname(process.execPath) + ':/usr/bin:/bin',
      npm_config_userconfig: '/dev/null', npm_config_globalconfig: join(home, 'global'), npm_config_cache: join(home, 'cache'),
      AGENT_HOST_STATE_DIR: state, AGENT_HOST_WORKSPACE: home, AGENT_HOST_CODEX_ONLY: '1', AGENT_HOST_PROVIDERS: 'codex',
      AGENT_HOST_CODEX: join(home, 'unused'), AGENT_HOST_CODEX_SOCKET: join(home, 'unused.sock'),
      AGENT_HOST_CODEX_AUTO_START: '0', AGENT_HOST_CODEX_USER_SKILLS: '0', AGENT_HOST_LAUNCHD: '1',
      AGENT_HOST_OPENCODE_AUTO_START: '0', AGENT_HOST_SERVER: 'http://127.0.0.1:' + server.address().port, AGENT_HOST_REMOTE_KEY: key,
    };
    const run = (file, args) => promisify(execFile)(file, args, { cwd: home, env, timeout: 180000 });
    const version = '0.3.65';
    const asset = 'orchardworks-agent-remote-controller-' + version + '.tgz';
    const pkg = join(updates, 'packages', version, 'node_modules/@orchardworks/agent-remote-controller');
    await mkdir(pkg, { recursive: true });
    if (process.env.ARC_RELEASE_DIR) await copyFile(join(process.env.ARC_RELEASE_DIR, asset), join(home, asset));
    else await run('/usr/bin/curl', ['-q', '-fsSL', '--max-time', '60', '-o', asset,
      'https://github.com/xuangong/agent-remote-control/releases/download/controller-v' + version + '/' + asset]);
    assert.equal(sha(await readFile(join(home, asset))), '1d9af5e20f6cdd81f25338e06625b3cc56f8cea22c7262c5dc72b4f032fad966');
    await run('/usr/bin/tar', ['-xzf', asset, '-C', pkg, '--strip-components=1']);
    await writeFile(join(state, 'installation-id'), installationId);
    const current = join(updates, 'current.json');
    await writeFile(current, JSON.stringify({ version }));
    const launcher = join(pkg, 'dist/launcher.js');
    const target = () => broker.deviceTargets('fixture')[0];
    async function start() {
      running = spawn(process.execPath, [launcher, '_serve'], { cwd: home, env, timeout: 250000, stdio: 'inherit' });
      for (let i = 0; i < 100; i++) {
        const response = await fetch(env.AGENT_HOST_SERVER + '/v1/remote/hosts/first/controller-update', { signal: AbortSignal.timeout(3000) });
        await response.text();
        if (response.ok && target()?.installationId === installationId) return;
        await sleep(100);
      }
      assert.fail('the original installation did not reconnect');
    }
    await start();
    const pid = async () => (await read(join(state, 'daemon.json'))).pid;
    const original = await pid();
    const update = next => run(process.execPath, [launcher, 'update', '--version', next, '--yes']);
    const first = await update(next);
    t.diagnostic(first.stdout);
    assert.ok(first.stdout.includes(next + ' update completed'), 'Activation was not confirmed. Last CLI output ' + first.stdout);
    assert.equal((await read(current)).version, next);
    const active = await pid();
    assert.notEqual(active, original);
    assert.equal(target().installationId, installationId);
    assert.equal(target().updates, supportsTrust);
    assert.equal(target().persistent, supportsTrust);
    assert.equal(Boolean(target().connectionId), supportsTrust);
    assert.deepEqual(broker.deviceTargets('different-account'), []);
    assert.equal(await readFile(join(state, 'installation-id'), 'utf8'), installationId);
    await assert.rejects(readFile(join(state, 'owner-public-key.spki')), { code: 'ENOENT' });
    if (supportsTrust) return;
    const receipt = await readFile(join(updates, 'status.json'));
    await assert.rejects(update('0.3.70'), error => {
      t.diagnostic(error.stderr);
      assert.equal(error.code, 1);
      assert.match(error.stderr, /owner (public )?key/i);
      return true;
    });
    assert.equal(await pid(), active);
    assert.equal((await read(current)).version, '0.3.66');
    assert.deepEqual(await readFile(join(updates, 'status.json')), receipt);

    // This isolated installation has no pending request. Measure the load boundary only.
    const pub = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' });
    const fingerprint = sha(pub);
    await writeFile(join(state, 'owner-public-key.spki'), pub.toString('base64') + '\n', { flag: 'wx', mode: 0o600 });
    const verified = await run(process.execPath, [launcher, 'owner-key-check', fingerprint]);
    assert.deepEqual(JSON.parse(verified.stdout), { configured: true, fingerprint });
    const check = async () => JSON.parse((await run(process.execPath, [launcher, 'update', '--check', '--version', '0.3.70'])).stdout);
    const stale = await check();
    assert.equal(stale.available, false);
    assert.match(stale.message, /owner public key/i);
    const exit = once(running, 'exit');
    running.kill();
    await exit;
    await start();
    const ready = await check();
    t.diagnostic(JSON.stringify({ beforeRestart: stale, afterRestart: ready }));
    assert.equal(ready.current, next);
    assert.equal(ready.version, '0.3.70');
    assert.equal(ready.available, true);
    assert.deepEqual(await readFile(join(updates, 'status.json')), receipt);
  });
}

test('an installation ID cannot enroll a browser without an authenticated session', { timeout: 1000 }, async () => {
  const origin = 'https://relay.example';
  const handle = createDeviceTrust({
    origin, available: () => true, browser: () => undefined,
    broker: () => assert.fail('an anonymous request reached the account broker'),
  });
  const response = await handle(new Request(origin + '/auth/trusted-devices/challenge', {
    method: 'POST', headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ version: 'arc-device-v2', action: 'enroll', scope: 'controller-update', hostId: 'first', installationId: randomUUID() }),
  }));
  assert.equal(response.status, 403);
});
