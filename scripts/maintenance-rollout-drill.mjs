// Loopback acceptance drill with real Relay and Controller runtimes. The installer, launcher, progress data and business probes are synthetic.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { ownerKeyAtStartup } from '../packages/agent-controller/dist/local-owner-key.js';
import { maintenanceStack } from './local/maintenance-stack.mjs';
import { createJournal, startJournal, finishJournal } from './lib/owner-fleet.mjs';
import { begin, createRelease, finish } from './lib/owner-release.mjs';
import { maintenanceStage, reconcileApplied } from './lib/maintenance-rollout.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const proof = request => ({ ...request, failureReason: null, evidence: Object.fromEntries([
  'ownerAuthorized', 'quiescent', 'managementAfterRestart', 'recoveryAfterRestart', 'baselineCompatible',
  'codexResume', 'permissions', 'messages', 'teamTask', 'history', 'accounting',
].map(key => [key, digest(JSON.stringify([key, request]))])) });

test('two Controllers reconnect to a restarted Relay and a rejected canary keeps the second installation intact', async t => {
  const { plan, ports, start, machines, returnOnline } = await maintenanceStack(t);
  ports.probe = request => ({ ...proof(request), failureReason: 'resume-rejected' });
  ports.reconciliation = proof;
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

test('ordinary dispatch reaches both Controllers before either restart, lost receipts do not repeat installation', { timeout: 12000 }, async t => {
  const { plan, ports, start, call, find, machines } = await maintenanceStack(t);
  await start();
  const journal = createJournal(plan, digest('parallel'));
  ports.once = async (request, view, body) => {
    const { id } = find(request.host);
    if (body.action === 'authorize_update') return call('teams/maintenance/' + id, body);
    const result = await call('hosts/' + id + '/controller-update', body);
    assert.equal(result.operationId, body.operationId);
    await Promise.all(machines.map(machine => machine.restart.promise));
    throw Error('lost receipt');
  };
  await Promise.all(startJournal(journal, 'resume').map(async request => {
    const write = finishJournal(journal, request, proof(request));
    const receipt = await maintenanceStage(plan, write, ports);
    assert.equal(receipt.failureReason, 'observation-failed');
    finishJournal(journal, write, receipt);
  }));
  assert.deepEqual(machines.map(machine => machine.installs), [1, 1]);
  for (const index of [0, 1]) {
    const [check] = startJournal(journal, 'resume', index);
    assert.equal(check.stage, 'reconcile');
    assert.equal(check.pendingOperationId, journal.installations[index].uncertain);
  }
});

test('a missing owner key leaves a correlated refusal across Relay restart', { timeout: 12000 }, async t => {
  const { start, stop, call, machines, plan } = await maintenanceStack(t);
  const machine = machines[0];
  machine.pin = await ownerKeyAtStartup(machine.stateDir);
  await start();
  const request = { version: plan.targetVersion, operationId: 'refused-update' };
  const result = await call('hosts/first/controller-update', request, 409);
  assert.deepEqual(result, { ...request, code: 'owner_key_required', dispatched: false,
    error: 'Owner key missing, invalid or changed. Restore the reviewed public file and restart before updating.' });
  assert.equal((await call('hosts/first/controller-update')).phase, 'idle');
  assert.equal(machine.installs, 0);
  await stop();
  await start();
  const view = await call('teams/maintenance/first');
  assert.equal(view.revision, plan.hosts[0].baselineCommit);
  assert.equal(view.pendingUpdate, undefined);
  assert.equal(view.refusedUpdate.operation.id, request.operationId);
  assert.equal(view.refusedUpdate.code, result.code);
  assert.equal(view.generation, 4);
});
