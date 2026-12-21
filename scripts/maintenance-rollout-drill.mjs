// Loopback acceptance drill with real Relay and Controller runtimes. The installer, launcher, progress data and business probes are synthetic.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createAgentHost } from '../packages/agent-controller/dist/host.js';
import { createRemoteHostBroker } from '../packages/agent-relay-node/dist/remote-host-broker.js';
import { begin, createRelease, finish } from './lib/owner-release.mjs';
import { maintenanceStage, reconcileApplied } from './lib/maintenance-rollout.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const registration = id => digest(JSON.stringify([id]));
const baselineCommit = 'c'.repeat(40), targetCommit = 'a'.repeat(40);
const release = { version: '0.3.65', revision: targetCommit, protocolVersion: '1.8.0', sha256: 'b'.repeat(64),
  asset: 'orchardworks-agent-remote-controller-0.3.65.tgz', platforms: ['darwin-arm64'], nodeMajor: 22 };
const proof = request => ({ ...request, failureReason: null, evidence: Object.fromEntries([
  'ownerAuthorized', 'quiescent', 'managementAfterRestart', 'recoveryAfterRestart', 'baselineCompatible',
  'codexResume', 'permissions', 'messages', 'teamTask', 'history', 'accounting',
].map(key => [key, digest(JSON.stringify([key, request]))])) });

test('two Controllers reconnect to a restarted Relay and a rejected canary keeps the second installation intact', async t => {
  const root = await mkdtemp(join(tmpdir(), 'maintenance-drill-'));
  const machines = ['first', 'next'].map(id => ({
    id, installationId: randomUUID(), key: randomUUID(), stateDir: join(root, id),
    installs: 0, restart: Promise.withResolvers(),
  }));
  const plan = { releaseId: 'drill', targetCommit, targetVersion: release.version, hosts: machines.map(m => ({
    host: registration(m.id), installation: registration(m.installationId), baselineCommit, baselineVersion: '0.3.64',
    generation: m.id === 'first' ? 2 : 1, acceptInterruption: true, progress: [{ id: registration('waiting-' + m.id), sequence: 1, dispatches: 0, uncertain: false }],
  })) };
  let saved = {
    keys: machines.map(m => [digest(m.key), { installationId: m.installationId, kind: 'device', expires: Number.MAX_SAFE_INTEGER }]),
    hosts: machines.map(({ id, installationId }) => ({ id, installationId, name: id, legacyDsh: false, providers: [] })),
    bindings: [], creations: [], teamHolds: machines.map(m => m.id === 'first'
      ? { hostId: m.id, generation: 2, phase: 'open', revision: baselineCommit }
      : { hostId: m.id, generation: 1, phase: 'drain' }),
  };
  let url, server, broker;
  async function stop() {
    for (const machine of machines) await machine.controller?.close();
    await broker?.close();
    server?.closeAllConnections();
    if (server?.listening) await new Promise(resolve => server.close(resolve));
  }
  t.after(async () => { await stop(); await rm(root, { recursive: true, force: true }); });
  async function connect(machine) {
    const { id, key, installationId, stateDir } = machine;
    const identity = { platform: 'darwin', arch: 'arm64', nodeMajor: 22, remoteUpdate: true,
      version: machine.installs ? release.version : '0.3.64', revision: machine.installs ? targetCommit : baselineCommit };
    machine.controller = createAgentHost({
      registrations: [], providerEnabled: id => id === 'codex', name: id, installationId,
      uplink: { url: url.replace('http:', 'ws:') + '/ws/remote-host', remoteKey: key },
      controller: { identity, stateDir, release: async () => release,
        async install() { machine.installs++; }, restart: () => machine.restart.resolve() },
    });
    assert.equal((await machine.controller.ready).hostId, id);
  }
  async function start() {
    server = createServer();
    broker = createRemoteHostBroker({ origin: 'http://localhost', durable: true, initialState: structuredClone(saved),
      controllerReleases: { latest: async () => release }, heartbeatIntervalMs: 150, heartbeatTimeoutMs: 120,
      teamRegistration: (host, installation) => machines.some(m => m.id === host && m.installationId === installation)
        ? 'selected' : 'conflict',
      onStateChange: value => { saved = structuredClone(value); },
    });
    broker.install(server);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    url = 'http://127.0.0.1:' + server.address().port;
    for (const machine of machines) await connect(machine);
  }
  const call = async (path, body) => {
    const response = await fetch(url + '/v1/remote/' + path, { signal: AbortSignal.timeout(2500),
      ...(body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
    assert.equal(response.ok, true, path + ' ' + response.status);
    return response.json();
  };
  const find = host => machines.find(m => registration(m.id) === host);
  async function read(host) {
    const machine = find(host);
    const view = await call('teams/maintenance/' + machine.id);
    return { ...view, host: registration(view.hostId), installation: registration(machine.installationId),
      live: (await machine.controller.controllerInfo()).identity, online: machine.controller.state === 'registered',
      progress: plan.hosts.find(row => row.host === host).progress };
  }
  const ports = {
    read, inventory: () => Promise.all(plan.hosts.map(row => read(row.host))),
    probe: request => ({ ...proof(request), failureReason: 'resume-rejected' }),
    reconciliation: proof,
    async once(request, view, body) {
      const machine = find(request.host);
      assert.deepEqual(await read(request.host), view);
      if (body.action === 'authorize_update') return call('teams/maintenance/' + machine.id, body);
      const result = await call('hosts/' + machine.id + '/controller-update', body);
      assert.equal(result.operationId, body.operationId);
      await machine.restart.promise;
      await stop();
      const path = join(machine.stateDir, 'controller-updates/status.json');
      const status = JSON.parse(await readFile(path, 'utf8'));
      assert.equal(status.phase, 'restarting');
      assert.equal(status.operationId, body.operationId);
      machine.path = path;
      machine.status = status;
      throw Error('management connection interrupted');
    },
  };
  async function returnOnline(machine) {
    await start();
    const before = await read(registration(machine.id));
    if (machine.id === 'first') assert.equal(before.fenced, true);
    else assert.equal(before.phase, 'drain');
    assert.equal((before.pendingUpdate ?? before.approval).operation.id, machine.status.operationId);
    await writeFile(machine.path, JSON.stringify({ ...machine.status, phase: 'succeeded', updatedAt: Date.now() }));
    const deadline = Date.now() + 3000;
    while (!saved.teamHolds.find(item => item.hostId === machine.id).completedUpdate && Date.now() < deadline) await delay(25);
    const after = await read(registration(machine.id));
    assert.equal(after.phase, 'open');
    assert.equal(after.fenced, false);
    assert.equal(after.generation, 4);
    assert.equal(after.completedUpdate.operation.id, machine.status.operationId);
  }
  let state = createRelease(plan, digest('drill'));
  async function run() {
    let request = begin(state, 'resume');
    while (request) {
      const receipt = request.stage === 'preflight' ? proof(request)
        : request.stage === 'reconcile' ? await reconcileApplied(plan, request, ports)
        : await maintenanceStage(plan, request, ports);
      request = finish(state, request, receipt);
    }
    state = JSON.parse(JSON.stringify(state));
    return state.status;
  }
  await start();
  for (const [index, machine] of machines.entries()) {
    assert.equal(await run(), 'failed');
    assert.ok(machine.path, JSON.stringify(state.history.at(-1)));
    await returnOnline(machine);
    if (index === 0) {
      assert.equal(await run(), 'failed');
      assert.equal(state.history.at(-1).failureReason, 'business-failed');
      assert.equal(state.cursor, 0);
      assert.deepEqual(machines.map(m => m.installs), [1, 0]);
      ports.probe = proof;
      assert.equal(await run(), 'paused');
      assert.deepEqual(machines.map(m => m.installs), [1, 0]);
    } else assert.equal(await run(), 'complete');
  }
  assert.deepEqual(machines.map(m => m.installs), [1, 1]);
});
