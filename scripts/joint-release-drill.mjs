// Isolated process acceptance only. No publication, machine credentials or external endpoints.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { unlink } from 'node:fs/promises';
import { once } from 'node:events';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { businessObserver } from './lib/business-observer.mjs';
import { ownerStage } from './lib/owner-stage.mjs';
import { maintenanceStack } from './local/maintenance-stack.mjs';
import { ownerExecutor } from './local/owner-executor.mjs';
import { identity } from './local/observer-identity.mjs';
import { drillOwner } from './local/joint-owner.mjs';
import { probeOutbox } from './local/joint-queue.mjs';
import { nativeProbe } from './local/joint-codex.mjs';

const baseline = resolve(process.env.TREE64);
const revision = cwd => execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8', timeout: 3000 }).trim();
const baselineCommit = revision(baseline);
assert.equal(baselineCommit, '3856d5e7342eb9a96cd527b6d67c86ee7d0859bc');
const targetCommit = revision(process.cwd());

async function drill(t, rollback) {
  const owner = drillOwner();
  const controls = { denied: true, withhold: true, failProbe: true };
  let interrupted;
  const stack = await maintenanceStack(t, {
    baselineCommit, targetCommit,
    async prepare(machines) {
      for (const machine of machines) { await owner.install(machine); machine.native = await nativeProbe(t, machine, baseline); }
    },
    async hostOptions(machine) {
      await owner.boot(machine);
      return { succession: { controllerId: machine.installationId, stateDirectory: join(machine.stateDir, 'succession'), enrollment: true },
        registrations: [await machine.native.registration()], team: { stateDirectory: join(machine.stateDir, 'team'), tickMs: 800 } };
    },
    async interrupted(machine) {
      machine.offline = true;
      await unlink(join(machine.stateDir, 'owner-public-key.spki'));
      await assert.rejects(machine.pin.check());
      interrupted.resolve();
      await interrupted.resume;
    },
  });
  const { root, plan, machines, find } = stack;
  plan.risk = 'launcher';
  const ports = owner.ports(stack, controls);
  const readQueue = await probeOutbox(root, machines);
  const queue = async () => [...await readQueue(), ...ports.queue()];
  ports.diagnostic = error => t.diagnostic(error.stack);
  const client = identity(root, 'client'), server = identity(root, 'server');
  let approval;
  const observer = businessObserver({
    identity: { ...server, peer: client.cert }, journal: join(root, 'observer.sqlite'), approved: () => approval,
    async registration() {
      const row = await ports.read(approval.request.host);
      const { host, installation, generation, phase, fenced, online, revision } = row;
      return { host, installation, generation, phase, fenced, online, revision, session: find(host).native.session(approval.request.stage), mode: 'live' };
    },
    async collect(request, signal, policy) {
      try {
        if (controls.failProbe) throw Error('withheld-probe');
        return await find(request.host).native.collect(request, signal, policy, stack, queue);
      } catch (error) { if (!controls.failProbe) t.diagnostic(error.stack); throw error; }
    },
  });
  observer.listen(0, '127.0.0.1');
  await once(observer, 'listening');
  t.after(() => observer.close());
  ports.observer = request => {
    const active = ports.active();
    assert.deepEqual(active.request, request);
    approval = { mode: 'live', approvedAt: Date.now(), request: active.request, openGeneration: request.stage === 'restored' ? 7 : 4,
      session: find(request.host).native.session(request.stage) };
    return { identity: { ...client, peer: server.cert }, hostname: '127.0.0.1', port: observer.address().port,
      plan: structuredClone(approval), retain: ports.retain };
  };
  const executor = await ownerExecutor(t, root, plan, async request => {
    const receipt = await ownerStage(plan, request, ports);
    t.diagnostic(request.operationId + ' ' + (receipt.failureReason ?? 'passed'));
    return receipt;
  });
  await stack.start();
  for (const [index, machine] of machines.entries()) {
    const wait = Promise.withResolvers();
    interrupted = { ...Promise.withResolvers(), resume: wait.promise };
    const task = executor.start('resume');
    await Promise.race([interrupted.promise, task.read(0).then(() => assert.fail('missing interruption'))]);
    await task.kill();
    wait.resolve();
    assert.equal((await readQueue()).length, 4);
    const { uncertain } = await executor.run('status');
    assert.equal(uncertain, ['drill', index, 'maintain', plan.hosts[index].generation].join('.'));
    assert.equal((await executor.run('stop')).status, 'stopped');
    if (index === 0) {
      assert.equal((await executor.run('recover', 1)).status, 'failed');
      assert.equal(machine.offline, true);
      controls.denied = false;
      assert.equal((await executor.run('recover', 1)).history.at(-1).failureReason, 'incomplete-evidence');
      controls.withhold = false;
    }
    assert.equal((await executor.run('recover')).status, 'stopped');
    if (index === 0) {
      const failed = await executor.run('resume', 1);
      assert.equal(failed.history.at(-1).failureReason, 'business-failed');
      assert.deepEqual(machines.map(m => m.installs), [1, 0]);
      controls.failProbe = false;
      if (rollback) {
        assert.equal((await executor.run('rollback')).status, 'rolledBack');
        assert.deepEqual(machines.map(m => m.installs), [1, 0]);
        assert.equal((await executor.run('status')).status, 'rolledBack');
        return;
      }
      assert.equal((await executor.run('resume')).status, 'paused');
      assert.deepEqual(machines.map(m => m.installs), [1, 0]);
    } else assert.equal((await executor.run('resume')).status, 'complete');
  }
  assert.deepEqual(machines.map(m => m.installs), [1, 1]);
}

test('restore a compatible baseline after a failed canary', { timeout: 85000 }, t => drill(t, true));
test('recover with independent approval and advance one installation at a time', { timeout: 120000 }, t => drill(t, false));
