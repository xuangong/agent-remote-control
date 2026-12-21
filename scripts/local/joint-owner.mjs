// Disposable independent signing authorities. Their public keys exist only for one isolated run.
import { setTimeout as sleep } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import { ownerKeyAtStartup, ownerKeyFile } from '../../packages/agent-controller/dist/local-owner-key.js';
import { localOwner } from '../../packages/agent-controller/dist/local-owner.js';
import { localCommand } from '../../packages/agent-controller/dist/command-client.js';
import { localObservation, inventoryObservation } from '../team-owner-observation.mjs';
import { hash } from './joint-codex.mjs';

const results = { ownerAuthorized: 'owner-approved-attempt', managementAfterRestart: 'protected-management-confirmed',
  recoveryAfterRestart: 'independent-repair-confirmed' };

export function drillOwner() {
  const roles = Object.keys(results);
  const keys = Object.fromEntries(roles.map(role => [role, generateKeyPairSync('ed25519')]));
  const local = generateKeyPairSync('ed25519');
  const anchor = local.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  function report(request, role, boots = {}) {
    const at = Date.now();
    const body = { domain: 'arc-release-owner-v1', request, role, ...boots, at, result: results[role] };
    return { at, body, signature: sign(null, Buffer.from(JSON.stringify(body)), keys[role].privateKey) };
  }
  const fingerprint = createHash('sha256').update(Buffer.from(anchor, 'base64')).digest('hex');
  async function install(machine) {
    await mkdir(machine.stateDir, { recursive: true, mode: 0o700 });
    await writeFile(join(machine.stateDir, ownerKeyFile), anchor, { mode: 0o600, flag: 'wx' });
    execFileSync(process.execPath, ['packages/agent-controller/dist/cli.js', 'owner-key-check', fingerprint],
      { env: { PATH: process.env.PATH, HOME: machine.stateDir, AGENT_HOST_STATE_DIR: machine.stateDir }, timeout: 6000 });
  }
  async function status(machine) {
    const result = await localCommand('host', { command: 'team-status' }, async payload => {
      if (payload.action === 'owner-challenge') return machine.owner.challenge();
      return machine.controller.command(payload.action, payload.request, machine.owner.caller(payload));
    }, async message => {
      const [, installation] = JSON.parse(message);
      assert.equal(installation, machine.installationId);
      return sign(null, Buffer.from(message), local.privateKey).toString('base64');
    });
    assert.equal(result.result?.hostId, machine.id, JSON.stringify(result.error));
    machine.local = result.result;
    return localObservation(result.result);
  }
  return {
    install,
    status,
    async boot(machine) {
      machine.pin = await ownerKeyAtStartup(machine.stateDir);
      await machine.pin.check();
      assert.equal(machine.pin.fingerprint, fingerprint);
      machine.previousBoot = machine.currentBoot;
      machine.currentBoot = randomUUID();
      machine.owner = localOwner(machine.installationId, machine.pin.key);
    },
    ports(stack, controls) {
      const { root, ports, find, reconnect, call } = stack;
      const journal = () => {
        const db = new DatabaseSync(join(root, 'owner/release.sqlite'), { readOnly: true });
        try { return JSON.parse(db.prepare('SELECT record FROM journal').get().record); }
        finally { db.close(); }
      };
      const retain = async (sha, bytes) => {
        const path = join(root, sha);
        try { await writeFile(path, bytes, { flag: 'wx', flush: true }); }
        catch (error) { if (error.code !== 'EEXIST') throw error; }
        return readFile(path);
      };
      return {
        ...ports, retain, now: Date.now,
        publicKeys: Object.fromEntries(roles.map(role => [role, keys[role].publicKey])),
        active() {
          const state = journal();
          const { request, at } = state.history.at(-1);
          assert.equal(state.status, 'running');
          assert.equal(request.attemptId, state.attemptId);
          const { previousBoot, currentBoot } = find(request.host);
          return { request, startedAt: at, previousBoot, currentBoot };
        },
        queue() {
          return journal().history.filter(row => row.request).map(({ request }) => ({
            id: request.attemptId + '.' + request.stage, operationId: request.operationId, progress: 0, effects: 0,
          }));
        },
        approval: request => controls.denied ? undefined : report(request, 'ownerAuthorized'),
        async repair(request) {
          const machine = find(request.host);
          if (machine.offline) {
            await install(machine);
            await stack.returnOnline(machine);
            machine.offline = false;
          }
        },
        async restartReports(request) {
          const machine = find(request.host);
          if (request.stage === 'preflight') {
            await machine.controller.close();
            await reconnect(machine);
          }
          const { previousBoot, currentBoot } = machine;
          const boots = { previousBoot, currentBoot };
          await status(machine);
          const privateState = journal();
          assert.equal(privateState.attemptId, request.attemptId);
          assert.equal((await ports.read(request.host)).installation, request.installation);
          return { managementAfterRestart: report(request, 'managementAfterRestart', boots),
            recoveryAfterRestart: report(request, 'recoveryAfterRestart', boots) };
        },
        async reconciled(request) {
          if (controls.withhold) return undefined;
          const view = await ports.read(request.host);
          assert.equal(view.completedUpdate.operation.id, find(request.host).status.operationId);
          assert.equal(view.fenced, false);
          return hash(view);
        },
        compatible: request => find(request.host).native.compatible(),
        async quiescent(request) {
          const machine = find(request.host);
          const observed = await status(machine);
          assert.deepEqual(observed.isolated, []);
          assert.equal(machine.status.operationId, (await ports.read(request.host)).completedUpdate.operation.id);
          return hash(observed);
        },
        async accounting(request, before, after) {
          const deadline = Date.now() + 5000;
          do {
            const local = await status(find(request.host));
            const inventory = inventoryObservation(after);
            assert.deepEqual(before.ledger, after.ledger);
            if (!inventory.isolated.length && !local.isolated.length) return hash([request, local, inventory, after.ledger]);
            await sleep(150);
            after = await ports.read(request.host);
          } while (Date.now() < deadline);
          throw Error('unsettled ' + JSON.stringify(after.seats));
        },
        async rollback(request) {
          const machine = find(request.host);
          const path = 'teams/maintenance/' + machine.id;
          const hold = await ports.read(request.host);
          assert.equal(hold.revision, request.targetCommit);
          assert.equal(hold.generation, 4);
          await call(path, { action: 'drain', generation: 4 });
          assert.deepEqual((await status(machine)).isolated, []);
          await call(path, { action: 'fence', generation: 5, localDrainConfirmed: true });
          await machine.controller.close();
          machine.reverted = true;
          await reconnect(machine);
          await status(machine);
          await call(path, { action: 'release', generation: 6, localDrainConfirmed: true, targetRevision: request.baselineCommit });
        },
        async restored(request) {
          const view = await ports.read(request.host);
          assert.equal(view.phase, 'open');
          assert.equal(view.fenced, false);
          assert.equal(view.generation, 7);
          assert.equal(view.revision, request.baselineCommit);
          assert.equal(view.live.revision, request.baselineCommit);
          assert.equal(view.installation, request.installation);
          return { binding: hash([request, view.live]), open: hash(view), baselineRestored: hash([request, view]) };
        },
      };
    },
  };
}
