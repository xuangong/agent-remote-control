import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import test from 'node:test';
import { shutdownPreflight } from './shutdown-preflight.mjs';

const encode = value => Buffer.from(JSON.stringify(value));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function sample(at = 110) {
  const request = { domain: 'arc-before-shutdown-v1', machine: 'a'.repeat(64), host: 'b'.repeat(64),
    installation: 'c'.repeat(64), generation: 7, pendingOperationId: 'pending-01', attemptId: 'check-01',
    serviceUid: 1001, writers: { launcher: 21, controller: 22, children: [], groups: [21] } };
  const linux = { boot: '7539b390-ca11-41f8-8284-06e272bff503', uid: 1001,
    namespaces: { pid: 'pid:[4026531836]', user: 'user:[4026531837]', mnt: 'mnt:[4026531841]' },
    tasks: [{ pid: 21, group: 21, start: 17 }, { pid: 22, group: 21, start: 20 }] };
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const anchors = { retained: publicKey.export({ format: 'der', type: 'spki' }).toString('base64') };
  const bytes = encode({ request, anchors });
  const pin = digest(bytes);
  const active = { request, configDigest: pin, currentBoot: linux.boot, exclusive: true, startedAt: 100, expiresAt: 150 };
  const capture = encode({ request, linux });
  const captureDigest = digest(capture);
  const body = { domain: 'arc-shutdown-retained-v1', captureDigest, at };
  const retained = { body, signature: sign(null, encode(body), privateKey).toString('base64') };
  const receipt = encode(retained);
  const receiptDigest = digest(receipt);
  const archive = new Map([[captureDigest, capture], [receiptDigest, receipt]]);
  const ports = { archived: async key => archive.get(key), snapshot: async () => active,
    reports: async () => ({ retained }), now: () => 120 };
  return { linux, active, retained, ports, archive, captureDigest, receiptDigest,
    run: (measure = () => linux, expected = pin) => shutdownPreflight(bytes, expected, ports, measure) };
}

test('only an exact capture and archived signed time receipt return both digests', async () => {
  const f = sample();
  assert.deepEqual(await f.run(), { captureDigest: f.captureDigest, receiptDigest: f.receiptDigest, failureReason: null });
  assert.deepEqual(await f.run(undefined, '0'.repeat(64)), { failureReason: 'invalid-config' });
  assert.deepEqual(await f.run(() => { throw Error(); }), { failureReason: 'capture-unavailable' });
});

test('refuse missing evidence, tampering, wrong boot, lease or installation without partial evidence', async () => {
  for (const change of [
    f => f.active.request.installation = 'd'.repeat(64), f => f.active.currentBoot = 'other',
    f => f.active.exclusive = false, f => f.active.expiresAt = 120,
    f => f.archive.delete(f.captureDigest), f => f.archive.set(f.captureDigest, Buffer.from('wrong')),
    f => f.ports.reports = () => ({}), f => delete f.retained.signature,
    f => f.retained.body.at++, f => f.retained.signature = Buffer.alloc(64).toString('base64'),
    f => f.archive.delete(f.receiptDigest), f => f.archive.set(f.receiptDigest, Buffer.from('wrong')),
  ]) {
    const f = sample();
    change(f);
    const result = await f.run();
    assert.ok(result.failureReason);
    assert.deepEqual(Object.keys(result), ['failureReason']);
  }
  const tampered = sample();
  tampered.retained.body.at++;
  assert.deepEqual(await tampered.run(), { failureReason: 'unverified-retention-time' });
  for (const at of [99, 121]) assert.deepEqual(await sample(at).run(), { failureReason: 'unverified-retention-time' });
});

test('reject a changing inventory, lease, expired window or clock rollback during readback', async () => {
  for (const end of [119, 150]) {
    const f = sample();
    const times = [120, end];
    f.ports.now = () => times.shift();
    assert.deepEqual(await f.run(), { failureReason: 'observation-changed' });
  }
  const f = sample();
  let measured = false;
  assert.deepEqual(await f.run(() => {
    if (measured) return { ...f.linux, uid: 2000 };
    measured = true;
    return f.linux;
  }), { failureReason: 'observation-changed' });
  let n = 0;
  f.ports.snapshot = () => ({ ...f.active, sequence: n++ });
  assert.deepEqual(await f.run(), { failureReason: 'observation-changed' });
});
