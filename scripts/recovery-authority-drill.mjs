// Disposable SQLite and keys. Exercise separate OS processes sharing one authority file.
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { test } from 'node:test';
import { initializeRecoveryStore } from './lib/recovery-store.mjs';
import { recoveryAuthority } from './lib/recovery-authority.mjs';
import { recoveryOperation } from './lib/maintenance-rollout.mjs';

const encode = value => Buffer.from(JSON.stringify(value));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const pair = () => generateKeyPairSync('ed25519');
const der = key => key.export({ type: 'spki', format: 'der' }).toString('base64');
async function setup(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'authority-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, 'lease.sqlite');
  const { privateKey, publicKey } = pair();
  const store = initializeRecoveryStore(file, publicKey);
  const issue = (startedAt, overrides = {}, host = 'host', installation = 'a'.repeat(64)) => {
    const row = { host: sha(encode([host])), installation, generation: 6,
      acceptInterruption: true, baselineCommit: 'b'.repeat(40), baselineVersion: '0.3.66', progress: [] };
    const plan = { releaseId: 'test', hosts: [row], targetCommit: 'c'.repeat(40), targetVersion: '0.3.69' };
    const request = { version: 1, domain: 'arc-isolated-update-v1', stage: 'recover', attemptId: randomUUID(), plan,
      binding: [host, 6, [row.installation], [row.installation], recoveryOperation(plan, row),
        plan.targetVersion, plan.targetCommit, 'd'.repeat(64)] };
    const anchors = Object.fromEntries(['recoverySigner', 'ownerAuthorized', 'managementAfterRestart', 'recoveryAfterRestart']
      .map(role => [role, der(pair().publicKey)]));
    const config = encode({ action: 'seal', request, anchors });
    const active = { configDigest: sha(config), previousBoot: 'boot-before', currentBoot: 'boot-after',
      request, startedAt, expiresAt: startedAt + 100, exclusive: true };
    const grant = { domain: 'arc-recovery-lease-v1', store, machine: 'e'.repeat(64), active, baseline: 'a'.repeat(64), ...overrides };
    return { grant, signature: sign(null, encode(grant), privateKey), config, approvalKey: publicKey };
  };
  return { file, issue, approve: bytes => sign(null, bytes, privateKey) };
}

test('signed grants, external approval, clock regression, revocation and expiry survive reopen', { timeout: 5000 }, async t => {
  const { file, issue, approve } = await setup(t);
  let tick = 101;
  const options = { now: () => tick, approve };
  const start = (lease, ports = options) => recoveryAuthority(file, lease, ports);
  const first = issue(100);
  assert.throws(() => start({ ...first, signature: Buffer.alloc(64) }));
  assert.throws(() => start(issue(100, { store: randomUUID() })));
  assert.throws(() => start({ ...first, config: Buffer.concat([first.config, Buffer.from(' ')]) }));
  const a = start(first);
  const body = encode(['observed']);
  const id = sha(body);
  const active = first.grant.active;
  try {
    assert.throws(() => start(issue(100)));
    assert.throws(() => start(issue(100, {}, 'another', 'f'.repeat(64))));
    assert.throws(() => start(issue(100, { machine: 'f'.repeat(64) }, 'another')));
    assert.throws(() => start(issue(100, { machine: 'f'.repeat(64) }, 'host', 'e'.repeat(64))));
    options.approve = () => Buffer.alloc(64);
    await assert.rejects(a.retain(active, id, body));
    assert.throws(() => a.archived(active, id));
    options.approve = approve;
    await a.retain(active, id, body);
    const foreign = issue(100, { machine: 'f'.repeat(64) }, 'another', 'e'.repeat(64));
    const concurrent = start(foreign);
    try {
      assert.throws(() => concurrent.archived(foreign.grant.active, id));
      assert.throws(() => a.archived(foreign.grant.active, id));
      concurrent.revoke();
    } finally { concurrent.close(); }
    tick = 102;
    a.snapshot();
    tick = 101;
    assert.throws(a.snapshot, /regressed/);
    tick = 103;
    assert.throws(a.snapshot, /Inactive/);
  } finally { a.close(); }
  assert.throws(() => start(first));
  const second = issue(103);
  const b = start(second);
  try {
    assert.deepEqual(b.archived(second.grant.active, id), body);
    options.approve = bytes => { tick = 203; return approve(bytes); };
    const other = encode(['too late']);
    await assert.rejects(b.retain(second.grant.active, sha(other), other), /Inactive/);
  } finally { b.close(); }
  tick = 204;
  const third = issue(204);
  const c = start(third);
  try {
    assert.throws(() => c.archived(third.grant.active, sha(encode(['too late']))));
    c.revoke();
    assert.throws(c.snapshot, /Inactive/);
  } finally { c.close(); }
  assert.throws(() => start(third));
  await rm(file);
  assert.throws(() => start(issue(204)));
  await assert.rejects(readFile(file), { code: 'ENOENT' });
});

test('a revocation during independent approval prevents the mutation', { timeout: 5000 }, async t => {
  const { file, issue, approve } = await setup(t);
  const lease = issue(100);
  const pending = Promise.withResolvers();
  const a = recoveryAuthority(file, lease, { now: () => 101, approve: bytes => {
    const signature = approve(bytes);
    return pending.promise.then(() => signature);
  } });
  const body = encode(['race']);
  try {
    const write = a.retain(lease.grant.active, sha(body), body);
    a.revoke();
    pending.resolve();
    await assert.rejects(write, /Inactive/);
  } finally { a.close(); }
  const next = issue(102);
  const b = recoveryAuthority(file, next, { now: () => 103, approve });
  try { assert.throws(() => b.archived(next.grant.active, sha(body))); }
  finally { b.close(); }
});

// Test the store boundary directly at precise crash points. The HTTP/WS drill covers
// admission, witness checks, real transport, signed approvals and the business observer.
const worker = `
  import { createPublicKey } from 'node:crypto';
  import { appendFileSync } from 'node:fs';
  import { acquireStore } from './scripts/lib/recovery-store.mjs';
  process.once('message', ({ file, grant, key, signature, tick, stop }) => {
    const proof = Buffer.from(signature, 'base64');
    const anchor = createPublicKey({ key: Buffer.from(key, 'base64'), type: 'spki', format: 'der' });
    let db;
    try { db = acquireStore(file, grant, proof, anchor, () => tick); }
    catch { process.exit(11); }
    const bytes = Buffer.from('exact bytes');
    function crash(phase) { if (phase === stop) process.kill(process.pid, 'SIGKILL'); }
    try { db.claim('same-slot', bytes, proof); }
    catch { db.close(); process.exit(12); }
    crash('claim');
    db.signing('same-slot', bytes, proof);
    crash('signing');
    db.signed('same-slot', bytes, proof);
    db.dispatch('same-slot', bytes, proof, bytes, proof);
    crash('reserved');
    appendFileSync(file + '.effects', 'sent\\n', { flush: true });
    crash('lost-reply');
    db.close();
    process.exit(0);
  });
  process.send('ready');
`;
async function race(file, leases, tick, stop) {
  const children = leases.map(() => spawn(process.execPath, ['--input-type=module', '-e', worker],
    { stdio: ['ignore', 'ignore', 'inherit', 'ipc'], timeout: 5000 }));
  const results = children.map(child => once(child, 'close'));
  await Promise.all(children.map(child => once(child, 'message')));
  children.forEach((child, i) => child.send({ file, grant: leases[i].grant, tick, stop,
    signature: leases[i].signature.toString('base64'), key: der(leases[i].approvalKey) }));
  return Promise.all(results);
}
for (const stop of ['claim', 'signing', 'reserved', 'lost-reply']) {
  test('cross-process exclusion and no retry after SIGKILL at ' + stop, { timeout: 15000 }, async t => {
    const { file, issue } = await setup(t);
    const result = await race(file, [issue(100), issue(100)], 105, stop);
    assert.equal(result.filter(([code]) => code === 11).length, 1);
    assert.equal(result.filter(([, signal]) => signal === 'SIGKILL').length, 1);
    assert.deepEqual(await race(file, [issue(110)], 115), [[11, null]]);
    assert.deepEqual(await race(file, [issue(201)], 205), [[12, null]]);
    const effects = await readFile(file + '.effects', 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return '';
    });
    assert.equal(effects, stop === 'lost-reply' ? 'sent\n' : '');
  });
}
