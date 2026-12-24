import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { test } from 'node:test';
import { createJournal, startJournal, finishJournal } from './owner-fleet.mjs';
import { journalPreflight } from './owner-preflight.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
function fixture(stage, independent) {
  const host = 'a'.repeat(64), installation = 'b'.repeat(64);
  const plan = { releaseId: 'pilot', targetCommit: 'f'.repeat(40),
    hosts: [{ host, installation, generation: 6, baselineCommit: 'c'.repeat(40) }] };
  const state = createJournal(independent ? plan : { ...plan, risk: 'launcher' }, '0'.repeat(64));
  const [request] = stage === 'recover' ? startJournal(state, 'recover', independent ? 0 : undefined) : startJournal(state, 'resume');
  const boots = { previousBoot: 'previous-boot', currentBoot: 'current-boot' };
  const reports = {}, anchors = {}, archive = new Map();
  const outcomes = { managementAfterRestart: 'protected-management-confirmed', recoveryAfterRestart: 'independent-repair-confirmed',
    baselineCompatible: { schema: true, registrations: true, holds: true, pins: true, permissions: true, history: true,
      queueIds: true, chainLedger: true, unattendedLedger: true }, ...(stage === 'recover' && { ownerAuthorized: 'owner-approved-attempt' }) };
  for (const [role, result] of Object.entries(outcomes)) {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    anchors[role] = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
    const domain = role === 'baselineCompatible' ? 'arc-release-baseline-v1' : 'arc-release-owner-v1';
    const body = { domain, role, request: structuredClone(request), result, ...(role === 'ownerAuthorized' ? {} : boots), at: 110 };
    const bytes = Buffer.from(JSON.stringify(body));
    archive.set(digest(bytes), bytes);
    reports[role] = { body, signature: sign(null, bytes, privateKey).toString('base64'), at: body.at };
  }
  const config = Buffer.from(JSON.stringify({ version: 1, plan, anchors }));
  const pin = digest(config);
  const active = { request, configDigest: pin, ...boots, exclusive: true, startedAt: 100, expiresAt: 500 };
  const ports = { snapshot: async () => active, now: () => 120, reports: async () => reports,
    archived: async id => archive.get(id), read: async () => ({ host, installation, online: true }),
    repair: () => assert.fail('reader must never repair') };
  return { state, request, active, ports, reports, archive, run: () => journalPreflight(config, pin, request, ports) };
}
for (const independent of [true, false]) for (const stage of ['preflight', 'recover']) {
  test('verify exact signed ' + stage + ' evidence, independent=' + independent, async () => {
    const f = fixture(stage, independent);
    const receipt = await f.run();
    assert.equal(receipt.failureReason, null);
    assert.deepEqual(Object.values(receipt.evidence).sort(), [...f.archive.keys()].sort());
    assert.equal(receipt.independent, f.request.independent);
    const next = finishJournal(f.state, f.request, receipt);
    if (stage === 'recover') {
      assert.equal(receipt.evidence.reconciled, undefined);
      assert.equal(f.state.history.at(-1).failureReason, 'missing-reconciled');
    } else assert.equal(next.stage, 'maintain');
  });
}
test('refuse missing approval, drift, unavailable registration, expired lease and lost archive without partial evidence', async () => {
  for (const mutate of [
    f => delete f.reports.ownerAuthorized,
    f => delete f.reports.managementAfterRestart.body.request.independent,
    f => f.active.currentBoot = f.active.previousBoot,
    f => f.ports.archived = () => Buffer.from('changed'),
    f => f.ports.now = () => 500,
    f => f.ports.snapshot = async () => ({ ...f.active, exclusive: false }),
    f => f.ports.read = () => ({ ...f.request, online: false }),
  ]) {
    const f = fixture('recover', true);
    mutate(f);
    const result = await f.run();
    assert.ok(result.failureReason);
    assert.deepEqual(result.evidence, {});
  }
});
