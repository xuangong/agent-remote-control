// Real release launchers and loopback Relay. External witness keys and foreground approval are fixtures.
import { independent } from './authority.mjs';
import { ownerRead, ownerSocket } from '../../../../scripts/lib/owner-gateway.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, writeFile, rm, symlink, readdir, lstat } from 'node:fs/promises';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID, createHash, generateKeyPairSync, sign } from 'node:crypto';
import { createServer } from 'node:http';
import { join, dirname } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createRemoteHostBroker } from '../../../../packages/agent-relay-node/dist/remote-host-broker.js';
const sha = data => createHash('sha256').update(data).digest('hex');
const text = p => readFile(p, 'utf8');
const read = async p => JSON.parse(await text(p));
const root = process.env.TEST_ARCHIVES;
const archive = (n, file) => join(root, String(n), file);
const approved = {
  66: '9985215293fe41c1600842457ad6b5a996cea90118bd513be37680c5b3f6477b',
  67: 'ad457a883d893e2472fa393fb78bc9eb4da8021b81e28a5a31f2bf4600e994a3',
  70: '4f0dc48d18596be1ce3152bbd8928684eda691ede41ae31fa544717889aa0359',
};
assert.equal(sha(await readFile(archive(70, 'install.sh'))), '09a3832984a772ee307777ab7d6a9b41753011cd384cbcd1d7ecaa861f213733');
const releases = {};
for (const n of [66, 67, 70]) {
  const r = releases[n] = await read(archive(n, 'controller-release.json'));
  assert.equal(r.version, '0.3.' + n);
  assert.equal(r.asset, 'orchardworks-agent-remote-controller-' + r.version + '.tgz');
  assert.equal(sha(await readFile(archive(n, r.asset))), approved[n]);
  assert.equal(r.sha256, approved[n]);
}
const command = promisify(execFile);
const cases = {
  ordinary: 'idle .66 without pending work rejects a stale .67 capture',
  unbound: 'retain unknown .67 with an unbound .66 receipt and idle live status',
  bound: 'retain unknown .67 with a confirmed .66 receipt and successful live status',
  control: 'a separate .70 installation advertises browser trust'
};
for (const [variant, description] of Object.entries(cases)) test(description, { timeout: 55000 }, async t => {
  const legacy = variant !== 'control';
  const home = await mkdtemp('/private/tmp/arc-legacy-owner-'), state = join(home, 'state'), updates = join(state, 'controller-updates');
  const selected = legacy ? 66 : 70, current = releases[selected], target = releases[70];
  const key = randomUUID(), installationId = randomUUID(), installation = sha(JSON.stringify([installationId]));
  const row = (n, id, requestedAt) => ({ version: releases[n].version, revision: releases[n].revision, installation, operation: { id, requestedAt } });
  const pendingUpdate = row(67, 'old-unknown', 3);
  const hold = {
    hostId: 'fixture-host', generation: 6, phase: 'open', revision: releases[66].revision,
    completedUpdate: row(66, 'prior-install', 1), ...(variant === 'ordinary' ? {} : { pendingUpdate })
  };
  let saved = {
    keys: [[sha(key), { installationId, kind: 'device', expires: Number.MAX_SAFE_INTEGER }]],
    hosts: [{ id: 'fixture-host', installationId, name: 'fixture-host', legacyDsh: false, providers: [] }],
    bindings: [], creations: [], chains: [], teamHolds: legacy ? [structuredClone(hold)] : []
  };
  const server = createServer();
  const recovery = generateKeyPairSync('ed25519');
  const broker = createRemoteHostBroker({
    durable: true, origin: 'http://localhost', ownerSubject: 'fixture', principalSubject: () => 'fixture',
    updateRecoveryKey: recovery.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    assistantGroups: () => [], initialState: structuredClone(saved), controllerReleases: { latest: async () => target },
    teamRegistration: (id, inst) => id === 'fixture-host' && inst === installationId ? 'selected' : 'conflict',
    onStateChange: next => { saved = structuredClone(next) }
  });
  let running, exit, observer;
  t.after(async () => {
    if (running?.exitCode === null && running.signalCode === null) { running.kill(); await exit; }
    observer?.close();
    await broker.close(); server.closeAllConnections(); server.close();
    await rm(home, { recursive: true, force: true, maxRetries: 3 });
  });
  broker.install(server); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port;
  const api = async (path, body) => {
    const response = await fetch(url + '/v1/remote/' + path, { signal: AbortSignal.timeout(4000), ...(body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) });
    return [response.status, await response.json()];
  };
  const env = {
    HOME: home, TMPDIR: home, PATH: dirname(process.execPath) + ':/usr/bin:/bin', npm_config_userconfig: '/dev/null',
    npm_config_globalconfig: join(home, 'global'), npm_config_cache: join(home, 'cache'), AGENT_HOST_STATE_DIR: state, AGENT_HOST_WORKSPACE: home,
    AGENT_HOST_CODEX_ONLY: '1', AGENT_HOST_PROVIDERS: 'codex', AGENT_HOST_CODEX: join(home, 'codex.cjs'), AGENT_HOST_CODEX_SOCKET: join(home, 'unused.sock'),
    AGENT_HOST_CODEX_AUTO_START: '0', AGENT_HOST_CODEX_USER_SKILLS: '0', AGENT_HOST_LAUNCHD: '1', AGENT_HOST_OPENCODE_AUTO_START: '0',
    AGENT_HOST_SERVER: url, AGENT_HOST_REMOTE_KEY: key
  };
  const exec = (file, args) => command(file, args, { cwd: home, env, timeout: 12000 });
  await writeFile(join(home, 'test-only'), '');
  await writeFile(env.AGENT_HOST_CODEX, "console.log('codex-cli 0.155.0');");
  const pkg = join(updates, 'packages', current.version, 'node_modules/@orchardworks/agent-remote-controller');
  await mkdir(pkg, { recursive: true }); await mkdir(join(home, 'bin'));
  await exec('/usr/bin/tar', ['-xzf', archive(selected, current.asset), '-C', pkg, '--strip-components=1']);
  const launcher = join(pkg, 'dist/launcher.js'), cli = join(home, 'bin/agent-remote-controller');
  await symlink(launcher, cli);
  const head = JSON.stringify({ phase: 'succeeded', version: current.version, operationId: 'prior-install', updatedAt: 2, ...(variant === 'bound' ? { activation: { installationId, clean: false, dispatched: true } } : {}) });
  const pointer = JSON.stringify({ version: current.version });
  await writeFile(join(state, 'installation-id'), installationId);
  await writeFile(join(updates, 'current.json'), pointer);
  await writeFile(join(updates, 'status.json'), head);
  running = spawn(process.execPath, [launcher, '_serve'], { detached: true, cwd: home, env, timeout: 50000, stdio: ['ignore', 'ignore', 'inherit'] });
  exit = once(running, 'exit');
  const path = 'hosts/fixture-host/controller-update';
  let result;
  for (let i = 0; i < 80; i++) {
    assert.equal(running.exitCode, null);
    result = await api(path);
    if (result[0] === 200) break;
    await sleep(100);
  }
  assert.equal(result[0], 200, JSON.stringify(result));
  const device = () => broker.deviceTargets('fixture')[0];
  const availability = { persistent: device().persistent, updates: device().updates, connectedForTrust: !!device().connectionId };
  console.log(current.version, availability);
  assert.equal(device().installationId, installationId);
  assert.equal(device().persistent, !legacy);
  assert.equal(device().updates, !legacy);
  assert.equal(!!device().connectionId, !legacy);
  if (!legacy) return;
  const snapshot = async (published = false) => {
    const [status, view] = await api('teams/maintenance/fixture-host');
    assert.equal(status, 200);
    assert.deepEqual(view.completedUpdate, hold.completedUpdate);
    assert.deepEqual(view.pendingUpdate, hold.pendingUpdate);
    assert.equal(view.generation, hold.generation);
    assert.deepEqual(saved.teamHolds, [hold]);
    assert.equal(await text(join(state, 'installation-id')), installationId);
    assert.equal(await text(join(updates, 'current.json')), pointer);
    assert.equal(await text(join(updates, 'status.json')), head);
    assert.deepEqual(await readdir(join(updates, 'packages')), [current.version]);
    if (!published) await assert.rejects(lstat(join(state, 'owner-public-key.spki')), { code: 'ENOENT' });
    return { pid: (await read(join(state, 'daemon.json'))).pid, files: await readdir(updates), credentials: sha(await readFile(join(state, 'connection.json'))) };
  };
  const before = await snapshot();
  const check = JSON.parse((await exec(cli, ['update', '--check', '--version', target.version])).stdout);
  assert.equal(check.current, current.version); assert.equal(check.available, false);
  assert.match(check.message, /persistent owner public key/); console.log('local check', check);
  await assert.rejects(exec('/bin/sh', [archive(70, 'install.sh'), '--yes', '--state-dir', state, '--bin-dir', join(home, 'bin'), '--version', target.version]), e => {
    console.log('installer', e.code, e.stderr.trim()); return e.code === 1 && /persistent owner public key/.test(e.stderr);
  });
  if (hold.pendingUpdate) {
    const [status, refused] = await api(path, { version: target.version, operationId: 'fresh-test-operation' });
    console.log('new .70 update', status, refused);
    assert.equal(status, 409);
    assert.match(JSON.stringify(refused), /previous Team update/);
  }
  assert.deepEqual(await snapshot(), before);
  const after = await api(path);
  assert.equal(after[0], 200);
  assert.equal(after[1].phase, variant === 'bound' ? 'succeeded' : 'idle');
  delete after[1].health.generatedAt;
  delete result[1].health.generatedAt;
  assert.deepEqual(after, result);

  const evidence = join(home, 'observer');
  await mkdir(evidence, { mode: 0o700 });
  const bytes = x => Buffer.from(JSON.stringify(x));
  const retained = generateKeyPairSync('ed25519');
  const bridge = generateKeyPairSync('ed25519');
  const publicBridge = bridge.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  const anchor = retained.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  const boot = (await exec('/usr/sbin/sysctl', ['-n', 'kern.bootsessionuuid'])).stdout.trim();
  const [code, { connection }] = await api(path + '/recover-team');
  assert.equal(code, 200);
  const host = sha(bytes([hold.hostId]));
  const request = {
    domain: 'arc-mac-owner-retained-v1', machine: sha('fixture-machine'), host, hostId: hold.hostId,
    installation, generation: hold.generation, stateDir: state, attemptId: randomUUID(), oldConnection: connection,
    node: process.execPath, launcher, launcherDigest: sha(await readFile(launcher)), headDigest: sha(head), boot, serviceUid: process.getuid(),
    writers: { launcher: running.pid, controller: before.pid, groups: [running.pid], children: [] },
    completedUpdate: hold.completedUpdate, pendingUpdate
  };
  function observation(request) {
    const capture = bytes({ request, anchors: { retained: anchor, bridge: publicBridge } });
    const pin = sha(capture), at = Date.now();
    const body = { domain: 'arc-shutdown-retained-v1', captureDigest: pin, at };
    const receipt = { body, signature: sign(null, bytes(body), retained.privateKey).toString('base64') };
    const archived = new Map([[pin, capture], [sha(bytes(receipt)), bytes(receipt)]]);
    const active = { request, configDigest: pin, currentBoot: request.boot, startedAt: at - 100, expiresAt: at + 119000, exclusive: true };
    return { active, receipt, archived, pin };
  }
  let { active, receipt, archived, pin } = observation(request);
  let fault, reads = 0;
  const fixture = {
    snapshot: () => ({ active, revoked: fault === 'revoked', now: Date.now() }),
    reports: () => ({ retained: fault === 'signature' ? { ...receipt, signature: Buffer.alloc(64).toString('base64') } : receipt }),
    archived: (_, id) => fault === 'missing' && id !== pin ? undefined : archived.get(id),
    async read() {
      const [, view] = await api('teams/maintenance/fixture-host');
      const [, { connection: live }] = await api(path + '/recover-team');
      reads++;
      return {
        ...view, host, hostId: hold.hostId, installation, online: true, live: current,
        connection: fault === 'connection' || (fault === 'late' && reads > 4) ? randomUUID() : live,
        ...(fault === 'binding' ? { generation: view.generation + 1 } : {})
      };
    },
  };
  let previous, previousActive;
  observer = await ownerSocket(evidence, async (method, path, _, nonce) => {
    assert.equal(method, 'GET');
    const result = await ownerRead(fixture, path);
    const payload = bytes(['arc-mac-owner-read-v1', pin, nonce, path, sha(result)]);
    const signer = fault === 'wrong-key' ? retained : bridge;
    const signature = sign(null, payload, signer.privateKey).toString('base64');
    if (path.includes('/inventory/')) {
      if (fault === 'altered') return { result: Buffer.concat([result, Buffer.from(' ')]), signature };
      if (fault === 'repeat' && reads === 2) return previous;
      previous = { result, signature };
    }
    if (path === '/v1/active') {
      if (fault === 'stale-active' && reads > 0) return previousActive;
      previousActive = { result, signature };
    }
    if (fault === 'unsigned') return { result };
    return { result, signature };
  });
  async function review(mode, issue, expectedPin = pin) {
    fault = issue; reads = 0;
    return (await exec(process.env.TEST_REVIEW, [home, expectedPin, mode])).stdout.trim();
  }
  if (variant === 'ordinary') {
    // A valid retention signature alone cannot authorize a missing Relay operation.
    assert.equal(await review('refuse'), 'refused');
    assert.ok(reads > 0);
    assert.deepEqual(await snapshot(), before);
    assert.equal((await api(path + '/recover-team'))[1].connection, connection);
    return;
  }
  assert.equal(await review('refuse', undefined, '0'.repeat(64)), 'refused');
  for (const issue of ['missing', 'signature', 'connection', 'revoked', 'binding', 'wrong-key', 'unsigned', 'altered', 'repeat', 'stale-active']) {
    assert.equal(await review('refuse', issue), 'refused', issue);
    assert.deepEqual(await snapshot(), before);
  }
  // A valid archive and timestamp for the wrong live installation must also fail.
  for (const changed of [{ boot: randomUUID() }, { installation: sha('other') }, { headDigest: sha('changed') },
    { launcherDigest: sha('changed') }, { writers: { ...request.writers, controller: before.pid + 1 } }]) {
    ({ active, receipt, archived, pin } = observation({ ...request, ...changed }));
    assert.equal(await review('refuse'), 'refused');
    assert.deepEqual(await snapshot(), before);
  }
  ({ active, receipt, archived, pin } = observation(request));
  assert.equal(await review('cancel'), 'cancelled');
  assert.equal(await review('late', 'late'), 'refused');
  assert.deepEqual(await snapshot(), before);
  await new Promise(resolve => observer.close(resolve));
  observer = undefined;
  fault = undefined;
  assert.equal(await review('refuse'), 'refused');
  const acquire = () => independent(t, evidence, { ...request, attemptId: randomUUID() }, fixture.read);
  for (const issue of variant === 'bound' ? ['tamper', 'offline', 'expire', 'revoked', 'wrong-peer', 'wrong-client', 'disconnect', 'mid-sign'] : ['connection', 'replay', 'revoke', 'database', 'boot']) {
    const service = await acquire();
    await service.stop(issue);
    assert.equal(await review('refuse', undefined, service.pin), 'refused', issue);
    await service.finish();
    assert.deepEqual(await snapshot(), before);
  }
  const service = await acquire();
  pin = service.pin;
  const fingerprint = await review('accept');
  assert.match(fingerprint, /^[0-9a-f]{64}$/);
  const file = join(state, 'owner-public-key.spki');
  const original = await readFile(file);
  assert.equal(sha(Buffer.from(original.toString().trim(), 'base64')), fingerprint);
  assert.equal((await lstat(file)).mode & 0o777, 0o600);
  const inspected = JSON.parse((await exec(cli, ['owner-key-check', fingerprint])).stdout);
  assert.equal(inspected.fingerprint, fingerprint);
  assert.equal(await review('conflict'), 'conflict');
  await service.finish();
  assert.deepEqual(await readFile(file), original);
  assert.deepEqual(await snapshot(true), before);
  assert.equal(JSON.parse((await exec(cli, ['update', '--check', '--version', target.version])).stdout).available, false);
  assert.equal((await api(path + '/recover-team'))[1].connection, connection);
  assert.deepEqual(await snapshot(true), before);
});
