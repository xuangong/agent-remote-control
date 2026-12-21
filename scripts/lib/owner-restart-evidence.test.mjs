import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { test } from 'node:test';
import { begin, createRelease, finish } from './owner-release.mjs';
import { ownerEvidence } from './owner-restart-evidence.mjs';

function fixture(command = 'recover') {
  const state = createRelease({ releaseId: 'synthetic', targetCommit: 'a'.repeat(40),
    hosts: [{ host: 'b'.repeat(64), installation: 'c'.repeat(64), generation: 2, baselineCommit: 'd'.repeat(40) }] }, 'f'.repeat(64));
  const request = begin(state, command);
  const boots = { previousBoot: 'boot-previous', currentBoot: 'boot-current' };
  const active = { request, ...boots, startedAt: 500 };
  const reports = {}, publicKeys = {}, saved = [];
  for (const [role, result] of Object.entries({ recoveryAfterRestart: 'independent-repair-confirmed',
    managementAfterRestart: 'protected-management-confirmed', ownerAuthorized: 'owner-approved-attempt' })) {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    publicKeys[role] = publicKey;
    const body = { domain: 'arc-release-owner-v1', request: structuredClone(request), role,
      ...(role === 'ownerAuthorized' ? {} : boots), at: 990, result };
    reports[role] = { body, at: 990, signature: sign(null, Buffer.from(JSON.stringify(body)), privateKey) };
  }
  const ports = { active: async () => active, now: () => 1000, publicKeys,
    retain: async (key, bytes) => { saved.push(bytes.toString()); return bytes; } };
  return { state, request, active, reports, saved, ports, evaluate: () => ownerEvidence(request, reports, ports) };
}

for (const command of ['resume', 'recover']) test(command + ' evidence cannot close the external stage alone', async () => {
  const f = fixture(command), partial = await f.evaluate();
  assert.equal(partial.failureReason, null);
  assert.equal(f.saved.length, command === 'recover' ? 3 : 2);
  assert.ok(f.saved.every(text => !text.includes('signature')));
  finish(f.state, f.request, { ...f.request, ...partial });
  assert.equal(f.state.status, 'failed');
  assert.equal(f.state.history.at(-1).failureReason, command === 'recover' ? 'missing-reconciled' : 'missing-baselineCompatible');
});

test('reject missing, stale, rebound, shared and unretained observations without partial receipts', async () => {
  for (const mutate of [
    f => delete f.reports.ownerAuthorized, f => delete f.reports.managementAfterRestart,
    f => delete f.reports.recoveryAfterRestart, f => f.active.currentBoot = f.active.previousBoot,
    f => f.ports.now = () => 120990, f => f.request.generation++,
    f => f.request.attemptId = 'new-attempt', f => f.reports.ownerAuthorized.body.request.host = 'other-host',
    f => f.ports.publicKeys.recoveryAfterRestart = f.ports.publicKeys.managementAfterRestart,
    f => f.ports.retain = async () => Buffer.from('incomplete'),
    f => f.ports.retain = async (_, bytes) => { f.active.currentBoot = 'next-boot'; return bytes; },
  ]) {
    const f = fixture();
    mutate(f);
    const result = await f.evaluate();
    assert.ok(result.failureReason);
    assert.deepEqual(result.evidence, {});
  }
});
