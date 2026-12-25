// Isolated HTTP/WS drill. Boot witnesses and package contents are synthetic. No user state is read.
import { lostDispatch, checkBusiness } from './local/recovery-supervisor.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createRemoteHostBroker } from '../packages/agent-relay-node/dist/remote-host-broker.js';
import { maintenanceStage, recoveryOperation } from './lib/maintenance-rollout.mjs';
import { approveLegacyUpdate, kernelBoot, sealLegacyUpdate } from './lib/legacy-update-recovery.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const pair = () => generateKeyPairSync('ed25519');
const der = key => key.export({ type: 'spki', format: 'der' });
const source = { version: '0.3.66', revision: 'c'.repeat(40) };
const release = { version: '0.3.69', revision: 'd'.repeat(40), protocolVersion: '1.8.0', sha256: 'b'.repeat(64),
  asset: 'orchardworks-agent-remote-controller-0.3.69.tgz', platforms: ['darwin-arm64'], nodeMajor: 22 };
const legacy = { ...release, version: '0.3.67', revision: 'a'.repeat(40), asset: 'orchardworks-agent-remote-controller-0.3.67.tgz' };
const old = resolve(process.env.ARC_LEGACY_CHECKOUT);
const path = 'hosts/first/controller-update';
const maintenance = 'teams/maintenance/first';
const recovery = path + '/recover-team';
const read = file => readFile(file, 'utf8');
const json = file => read(file).then(JSON.parse);
const save = (file, data) => writeFile(file, JSON.stringify(data), { mode: 0o600 });
async function until(check) {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await delay(80);
  }
  assert.fail('condition not reached');
}
const previousBoot = randomUUID();
async function witnesses(request, signer, prior = previousBoot) {
  const boots = { previousBoot: prior, currentBoot: await kernelBoot() };
  const active = { request, ...boots, startedAt: Date.now() };
  const reports = {}, publicKeys = {};
  for (const [role, result] of Object.entries({ recoveryAfterRestart: 'independent-repair-confirmed',
    managementAfterRestart: 'protected-management-confirmed', ownerAuthorized: 'owner-approved-attempt' })) {
    const { publicKey, privateKey } = pair();
    publicKeys[role] = publicKey;
    const at = Date.now();
    const body = { domain: 'arc-release-owner-v1', request, role, ...(role === 'ownerAuthorized' ? {} : boots), at, result };
    reports[role] = { body, at, signature: sign(null, Buffer.from(JSON.stringify(body)), privateKey) };
  }
  const ports = { active: async () => active, publicKeys, now: Date.now, retain: async (_, bytes) => bytes,
    sign: async bytes => sign(null, bytes, signer.privateKey) };
  return [request, reports, ports];
}

// Lose the manager after publication but before it can return or record its result.
async function interruptSeal(request, reports, ports) {
  const evidence = { context: await ports.active(), reports: {}, publicKeys: {} };
  for (const [role, report] of Object.entries(reports)) {
    evidence.reports[role] = { ...report, signature: report.signature.toString('base64') };
    evidence.publicKeys[role] = ports.publicKeys[role].export({ type: 'spki', format: 'pem' });
  }
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { createPublicKey } from 'node:crypto';
    import { readdir } from 'node:fs/promises';
    import { sealLegacyUpdate } from './scripts/lib/legacy-update-recovery.mjs';
    let input = '';
    for await (const chunk of process.stdin) input += chunk;
    const { context, reports, publicKeys } = JSON.parse(input);
    for (const role of Object.keys(reports)) {
      reports[role].signature = Buffer.from(reports[role].signature, 'base64');
      publicKeys[role] = createPublicKey(publicKeys[role]);
    }
    await sealLegacyUpdate(context.request, reports, {
      publicKeys, now: Date.now, retain: async (_, bytes) => bytes,
      active: async () => {
        const files = await readdir(context.request.stateDir + '/controller-updates/operations').catch(() => []);
        if (files.some(name => name.endsWith('.json'))) process.kill(process.pid, 'SIGKILL');
        return context;
      },
    });
  `], { stdio: ['pipe', 'ignore', 'inherit'], timeout: 5000 });
  const closed = once(child, 'close');
  child.stdin.end(JSON.stringify(evidence));
  assert.deepEqual(await closed, [null, 'SIGKILL']);
}

test('isolate surviving writers, resume the seal and update once through the old runtime', { timeout: 35000 }, async t => {
  assert.equal((await json(join(old, 'packages/agent-controller/package.json'))).version, source.version);
  const root = await realpath(await mkdtemp(join(tmpdir(), 'legacy-update-')));
  const updates = join(root, 'controller-updates');
  const dist = join(updates, 'packages', source.version, 'node_modules/@orchardworks/agent-remote-controller/dist');
  const installationId = randomUUID(), installation = sha(JSON.stringify([installationId])), key = randomUUID();
  const owner = der(pair().publicKey), signer = pair();
  const launcher = resolve('scripts/controller-launcher.mjs');
  const completedUpdate = { ...source, installation, operation: { id: 'prior-install', requestedAt: 1 } };
  let saved = {
    keys: [[sha(key), { installationId, kind: 'device', expires: Number.MAX_SAFE_INTEGER }]],
    hosts: [{ id: 'first', installationId, name: 'first', legacyDsh: false, providers: [] }],
    bindings: [], creations: [], chains: [], teamHolds: [{ hostId: 'first', generation: 5, phase: 'open', revision: source.revision, completedUpdate }],
  };
  let server, broker, child, writer, url, target = legacy;
  async function stopLauncher() {
    if (child && child.exitCode === null && child.signalCode === null) {
      const closed = once(child, 'close');
      child.kill();
      await closed;
    }
  }
  async function stopRelay() {
    await broker?.close();
    server?.closeAllConnections();
    if (server?.listening) await new Promise(resolve => server.close(resolve));
  }
  t.after(async () => {
    if (writer) { try { process.kill(writer); } catch {} }
    await stopLauncher();
    await stopRelay();
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(dist, { recursive: true });
  await cp('scripts/local/legacy-update-host.mjs', join(dist, 'cli.js'));
  await save(join(dist, '../build-info.json'), { ...source, dirty: false });
  await writeFile(join(root, 'installation-id'), installationId);
  await writeFile(join(root, 'owner-public-key.spki'), owner.toString('base64'), { mode: 0o600 });
  await save(join(updates, 'status.json'), { phase: 'succeeded', version: source.version, operationId: completedUpdate.operation.id, updatedAt: 2 });
  await save(join(updates, 'current.json'), { version: source.version });
  async function startRelay() {
    server = createServer();
    broker = createRemoteHostBroker({ assistantGroups: () => [], origin: 'http://localhost', durable: true, initialState: structuredClone(saved),
      updateRecoveryKey: der(signer.publicKey).toString('base64'), controllerReleases: { latest: async () => target },
      heartbeatIntervalMs: 250, heartbeatTimeoutMs: 220,
      teamRegistration: (host, installation) => host === 'first' && installation === installationId ? 'selected' : 'conflict',
      onStateChange: value => { saved = structuredClone(value); },
    });
    broker.install(server);
    server.listen(url ? Number(new URL(url).port) : 0, '127.0.0.1');
    await once(server, 'listening');
    url = 'http://127.0.0.1:' + server.address().port;
  }
  const call = async (path, body, status = 200) => {
    const response = await fetch(url + '/v1/remote/' + path, { signal: AbortSignal.timeout(4000),
      ...(body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
    const result = await response.json();
    assert.equal(response.status, status, path + ' ' + JSON.stringify(result));
    return result;
  };
  async function launch(block = false) {
    await rm(join(root, 'controller'), { force: true });
    await save(join(root, 'fixture.json'), { key, installationId, block, url: url.replace('http:', 'ws:') + '/ws/remote-host',
      current: process.cwd(), old, release, source });
    child = spawn(process.execPath, [launcher, 'foreground'], { detached: true, stdio: ['ignore', 'ignore', 'inherit'],
      timeout: 32000, env: { HOME: root, AGENT_HOST_STATE_DIR: root } });
    await until(() => read(join(root, 'controller')).catch(() => false));
    return (await call(recovery)).connection;
  }
  await startRelay();
  const oldConnection = await launch(true);
  const original = { version: legacy.version, operationId: 'old-unknown' };
  const rowPlan = { host: sha(JSON.stringify(['first'])), generation: 6, installation, acceptInterruption: true,
    baselineCommit: source.revision, baselineVersion: source.version, progress: [] };
  const plan = { releaseId: 'drill', targetVersion: release.version, targetCommit: release.revision, hosts: [rowPlan] };
  const operationId = recoveryOperation(plan, rowPlan);
  const suspended = call(path, original, 503).catch(error => error);
  await until(() => read(join(root, 'writer')).catch(() => false));
  writer = Number(await read(join(root, 'writer')));
  const writers = { launcher: child.pid, controller: Number(await read(join(root, 'controller'))), groups: [child.pid], children: [writer] };
  const view = await call(maintenance);
  const row = item => [item.installation, item.version, item.revision, item.operation.id, item.operation.requestedAt];
  const request = { plan, version: 1, stage: 'recover', attemptId: randomUUID(), domain: 'arc-isolated-update-v1', stateDir: root, serviceSlice: 'controller.slice', serviceUid: process.getuid(),
    launcher, launcherDigest: sha(await readFile(launcher)), writers, ownerFingerprint: sha(owner), oldConnection,
    binding: ['first', view.generation, row(view.completedUpdate), row(view.pendingUpdate), operationId, release.version, release.revision, release.sha256] };
  const offline = await witnesses(request, signer);
  await assert.rejects(sealLegacyUpdate(...offline), /writer is still present/);
  await stopLauncher();
  await suspended;
  await assert.rejects(sealLegacyUpdate(...offline), /writer is still present/);
  await writeFile(join(root, 'release-writer'), '');
  await until(() => read(join(root, 'late')).catch(() => false));
  process.kill(writer);
  const previous = writer;
  writer = undefined;
  await until(() => { try { process.kill(previous, 0); } catch (error) { return error.code === 'ESRCH'; } });
  const late = await read(join(root, 'late'));
  await stopRelay();
  await assert.rejects(sealLegacyUpdate(request, {}, offline[2]));
  await save(join(updates, 'activation.json'), {});
  await assert.rejects(sealLegacyUpdate(...offline), /Conflicting package/);
  await rm(join(updates, 'activation.json'));
  await interruptSeal(...offline);
  const markerPath = join(updates, 'operations', sha(JSON.stringify([installationId, original.operationId])) + '.json');
  const beforeResume = await read(markerPath);
  await assert.rejects(sealLegacyUpdate(...await witnesses(request, signer, randomUUID())), /Conflicting isolation/);
  await assert.rejects(sealLegacyUpdate(...await witnesses(request, signer, await kernelBoot())), /missing-boot-pair/);
  const seal = await sealLegacyUpdate(...offline);
  assert.equal(await read(markerPath), beforeResume);
  assert.equal(await sealLegacyUpdate(...offline), seal);
  const { createControllerUpdater } = await import(old + '/packages/agent-controller/dist/controller-update.js');
  const updater = createControllerUpdater({ installationId, stateDir: root, identity: { ...source, remoteUpdate: true } });
  assert.deepEqual(await updater.operation(original.operationId), { outcome: 'unknown' });
  await assert.rejects(updater.request(original.version, original.operationId), /contradictory/);
  await updater.close();
  target = release;
  await startRelay();
  const first = await launch();
  const inventory = async live => ({ ...await call(maintenance), live, online: true, connection: (await call(recovery)).connection,
    host: rowPlan.host, installation, progress: [] });
  const online = async connection => {
    const args = await witnesses({ ...request, connection,
      live: { controller: Number(await read(join(root, 'controller'))), launcher: child.pid, mode: 'foreground' } }, signer);
    args[2].read = () => inventory(source);
    return args;
  };
  const approval = await approveLegacyUpdate(...await online(first));
  await stopLauncher();
  await stopRelay();
  await startRelay();
  const connection = await launch();
  await call(recovery, approval, 409);
  assert.deepEqual({ chains: [], ...await call(maintenance) }, view);
  await call(path, { version: release.version, operationId }, 409);
  const fresh = await approveLegacyUpdate(...await online(connection));
  await call(recovery, { ...fresh, operationId: 'substituted' }, 409);
  const dispatch = await lostDispatch(t, await online(connection), signer, seal, async approval => {
    const accepted = await call(recovery, approval, 202);
    assert.equal(accepted.operationId, operationId);
  });
  await call(recovery, fresh, 409);
  const pending = await call(maintenance);
  assert.equal(pending.revision, source.revision);
  assert.deepEqual(pending.completedUpdate, completedUpdate);
  assert.deepEqual(pending.isolatedUpdate.original, view.pendingUpdate);
  await call(maintenance, { action: 'revoke_update', generation: pending.generation, operationId }, 409);
  await stopRelay();
  await startRelay();
  assert.deepEqual((await call(maintenance)).isolatedUpdate, pending.isolatedUpdate);
  await until(async () => (await call(maintenance)).completedUpdate.operation.id === operationId);
  await stopLauncher();
  await stopRelay();
  await startRelay();
  await launch();
  const after = await call(maintenance);
  assert.equal(after.revision, release.revision);
  const resumed = await maintenanceStage(plan, { ...rowPlan, stage: 'maintain', operationId: 'drill.0.maintain.6',
    version: 1, releaseId: plan.releaseId, targetCommit: plan.targetCommit, attemptId: randomUUID() },
  { read: () => inventory(release), once: () => assert.fail('resumed maintenance must read only') });
  assert.equal(resumed.failureReason, null);
  await checkBusiness(dispatch, () => inventory(release));
  assert.equal(after.fenced, false);
  assert.equal(after.isolatedUpdate.outcome, 'unknown');
  assert.deepEqual(after.isolatedUpdate, pending.isolatedUpdate);
  assert.equal(await read(join(root, 'late')), late);
  assert.equal(await read(join(root, 'installs')), source.version + '\n');
  assert.equal((await json(join(updates, 'current.json'))).version, release.version);
});
