// Loopback acceptance drill with real Relay and Controller runtimes. The installer, launcher, progress data and business probes are synthetic.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { maintenanceStack } from './local/maintenance-stack.mjs';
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
