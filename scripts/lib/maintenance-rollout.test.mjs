import assert from 'node:assert/strict';
import test from 'node:test';
import { begin, createRelease, finish } from "./owner-release.mjs";
import { maintenanceStage, preserved, reconcileApplied, withdraw } from './maintenance-rollout.mjs';

const baselineCommit = 'b'.repeat(40), targetCommit = 'a'.repeat(40);
const backlog = [
  { id: '1'.repeat(64), sequence: 2, dispatches: 0, uncertain: false },
  { id: '2'.repeat(64), sequence: 8, dispatches: 1, uncertain: true, isolated: true },
  { id: '3'.repeat(64), sequence: 4, dispatches: 1, uncertain: false },
];
const evidence = Object.fromEntries(['accounting', 'codexResume', 'permissions', 'messages', 'teamTask', 'history',
  'managementAfterRestart', 'recoveryAfterRestart', 'baselineCompatible', 'ownerAuthorized', 'quiescent']
  .map(key => [key, 'e'.repeat(64)]));
const pass = request => ({ ...request, evidence, failureReason: null });

function fixture(generations = [2]) {
  const hosts = generations.map((generation, index) => ({ host: String(index).repeat(64),
    installation: String(index + 5).repeat(64), baselineCommit, baselineVersion: '0.3.64', generation,
    progress: structuredClone(backlog), acceptInterruption: true }));
  const plan = { releaseId: 'upgrade', targetCommit, targetVersion: '0.3.65', hosts };
  const views = hosts.map(({ host, installation, generation }) => ({
    host, installation, generation, online: true, fenced: false, seats: [{ held: generation === 1 }],
    phase: generation === 1 ? 'drain' : 'open', revision: generation === 1 ? undefined : baselineCommit,
    progress: structuredClone(backlog), live: { version: '0.3.64', revision: baselineCommit },
  }));
  const calls = [];
  const ports = {
    read: host => structuredClone(views.find(view => view.host === host)),
    inventory: () => structuredClone(views),
    probe: pass, reconciliation: pass,
    once(request, expected, body) {
      const view = views.find(item => item.host === request.host);
      assert.deepEqual(view, expected);
      calls.push(body);
      view.generation++;
      if (body.action === 'authorize_update') {
        view.approval = { installation: body.installation, version: body.version, revision: body.targetRevision };
      } else if (body.action === 'revoke_update') {
        delete view.pendingUpdate;
        delete view.approval;
      } else {
        const intent = { installation: view.installation, version: body.version, revision: targetCommit,
          operation: { id: body.operationId, requestedAt: 100 } };
        view[view.approval ? 'approval' : 'pendingUpdate'] = intent;
        if (ports.disconnect) view.online = false;
        else reconnect(view);
      }
    },
  };
  const request = (stage, index = 0) => {
    const { host, installation, generation } = hosts[index];
    return { version: 1, releaseId: plan.releaseId, targetCommit, host, installation, generation,
      baselineCommit, attemptId: 'attempt', stage, operationId: ['upgrade', index, stage, generation].join('.') };
  };
  return { views, ports, calls, plan, request, run: (stage, index) => maintenanceStage(plan, request(stage, index), ports) };
}

function reconnect(view) {
  view.online = true;
  view.completedUpdate = view.approval ?? view.pendingUpdate;
  delete view.approval;
  delete view.pendingUpdate;
  view.generation++;
  view.phase = 'open';
  view.revision = targetCommit;
  view.live = { revision: targetCommit, version: '0.3.65' };
  view.seats[0].held = false;
}

test('pending, uncertain and failed notifications survive admission and final inventory', async () => {
  const f = fixture([1, 2]);
  for (const index of [0, 1]) {
    for (const stage of ['maintain', 'verify']) assert.equal((await f.run(stage, index)).failureReason, null);
    assert.deepEqual(f.views[index].progress, backlog);
  }
  assert.equal((await f.run('final', 1)).failureReason, null);
  assert.equal(f.calls.length, 3);
  assert.equal(f.calls[0].action, 'authorize_update');
  assert.notEqual(f.calls[1].operationId, f.calls[2].operationId);
  f.ports.inventory = () => [f.views[1]];
  assert.equal((await f.run('final', 1)).failureReason, 'fleet-changed');
});

test('old open pin, stale generation, wrong installation and leftover hold stop expansion', async () => {
  for (const change of [{ revision: baselineCommit }, { generation: 3 }, { installation: 'f'.repeat(64) },
    { seats: [{ held: true }] }, { fenced: true }, { pendingUpdate: {} }, { live: { revision: targetCommit } }]) {
    const f = fixture([2, 2]);
    await f.run('maintain');
    Object.assign(f.views[0], change);
    assert.ok((await f.run('maintain', 1)).failureReason);
    assert.equal(f.calls.length, 1);
  }
});

test('the same offline operation is observed on reconnect without replay', async () => {
  for (const generation of [1, 2]) {
    const f = fixture([generation]);
    f.ports.disconnect = true;
    assert.equal((await f.run('maintain')).failureReason, 'offline');
    f.views[0].online = true;
    assert.equal((await f.run('maintain')).failureReason, 'awaiting-receipt');
    reconnect(f.views[0]);
    const receipt = await reconcileApplied(f.plan, { ...f.request('reconcile'), pendingOperationId: f.request('maintain').operationId }, f.ports);
    assert.equal(receipt.outcome, 'applied');
    assert.equal((await f.run('verify')).failureReason, null);
    assert.equal(f.calls.filter(body => body.operationId).length, 1);
  }
});

test('withdrawal requires the exact operation and invalidates late attempts even across offline first admission', async () => {
  for (const generation of [1, 2]) {
    const f = fixture([generation]);
    f.ports.disconnect = true;
    await f.run('maintain');
    const view = f.views[0];
    if (generation === 2) view.online = true;
    const pending = view.approval ?? view.pendingUpdate;
    const id = pending.operation.id;
    pending.operation.id = 'other';
    await assert.rejects(withdraw(f.plan, f.request('recover'), f.ports), /foreign-operation/);
    pending.operation.id = id;
    await withdraw(f.plan, f.request('recover'), f.ports);
    assert.equal(f.calls.at(-1).action, 'revoke_update');
    assert.equal(view.phase, generation === 1 ? 'drain' : 'open');
    view.online = true;
    assert.equal((await f.run('maintain')).failureReason, 'authorization-changed');
    assert.equal(f.calls.at(-1).action, 'revoke_update');
  }
});

test('missing or repeated progress fails, original IDs can advance once and uncertainty must stay isolated', () => {
  const advance = structuredClone(backlog);
  advance[0].sequence++;
  advance[0].dispatches++;
  assert.ok(preserved(backlog, advance));
  for (const mutate of [
    rows => rows.shift(), rows => rows.push(rows[0]), rows => rows[1].dispatches++,
    rows => rows[0].sequence--, rows => rows[1].isolated = false,
  ]) {
    const after = structuredClone(backlog);
    mutate(after);
    assert.throws(() => preserved(backlog, after));
  }
});

test('actual owner cursor halts on a failed canary probe, reconciles on restart and rejects a final residual lock', async () => {
  const f = fixture([2, 1]);
  let state = createRelease(f.plan, 'd'.repeat(64));
  async function run() {
    let request = begin(state, 'resume');
    while (request) {
      const receipt = request.stage === 'preflight' ? pass(request)
        : request.stage === 'reconcile' ? await reconcileApplied(f.plan, request, f.ports)
        : await maintenanceStage(f.plan, request, f.ports);
      request = finish(state, request, receipt);
    }
    return state.status;
  }
  f.ports.disconnect = true;
  assert.equal(await run(), 'failed');
  state = JSON.parse(JSON.stringify(state));
  reconnect(f.views[0]);
  f.ports.disconnect = false;
  f.ports.probe = request => ({ ...pass(request), failureReason: 'resume-rejected' });
  assert.equal(await run(), 'failed');
  assert.equal(state.cursor, 0);
  assert.equal(f.calls.length, 1);
  f.ports.probe = pass;
  assert.equal(await run(), 'paused');
  assert.equal(f.calls.length, 1);
  const inventory = f.ports.inventory;
  f.ports.inventory = () => {
    const rows = inventory();
    rows[0].fenced = true;
    return rows;
  };
  assert.equal(await run(), 'failed');
  assert.equal(state.history.at(-1).failureReason, 'residual-hold');
  f.ports.inventory = inventory;
  assert.equal(await run(), 'complete');
  assert.equal(f.calls.length, 3);
});

test('an offline earlier installation does not block another ordinary update, but prevents fleet acceptance', async () => {
  const f = fixture([2, 2]);
  f.run = (stage, index) => maintenanceStage(f.plan, { ...f.request(stage, index), independent: true }, f.ports);
  f.views[0].online = false;
  assert.equal((await f.run('maintain', 1)).failureReason, null);
  assert.equal((await f.run('verify', 1)).failureReason, null);
  assert.equal((await f.run('final', 1)).failureReason, 'offline');
  f.views[0].online = true;
  assert.equal((await f.run('maintain', 0)).failureReason, null);
  assert.equal((await f.run('final', 1)).failureReason, null);
  assert.equal(f.calls.length, 2);
});

test('parallel business checks distinguish explicit failure from observation loss and respect driver risk', async () => {
  const f = fixture();
  const run = stage => maintenanceStage(f.plan, { ...f.request(stage), independent: true }, f.ports);
  f.plan.risk = 'launcher';
  assert.equal((await run('maintain')).failureReason, 'guarded-release');
  assert.equal(f.calls.length, 0);
  delete f.plan.risk;
  assert.equal((await run('maintain')).failureReason, null);
  for (const [reason, expected] of [['business-evidence-unavailable', 'business-unconfirmed'], ['failed-history', 'business-failed']]) {
    f.ports.probe = request => ({ ...pass(request), failureReason: reason });
    assert.equal((await run('verify')).failureReason, expected);
  }
});
