// Test-only independent ports. Never accept an operator identity, endpoint or archive from the environment.
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { macOwnerAuthority, macOwnerCollector, macOwnerTimeWitness } from '../../../../scripts/lib/mac-owner-authority.mjs';
import { initializeRecoveryStore } from '../../../../scripts/lib/recovery-store.mjs';
import { recoveryPorts } from '../../../../scripts/lib/owner-observation.mjs';
import { macOwnerBridge, macOwnerEndpoint } from '../../../../scripts/lib/mac-owner-bridge.mjs';
import { identity } from '../../../../scripts/local/observer-identity.mjs';
import { once } from 'node:events';

const encode = value => Buffer.from(JSON.stringify(value));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const pair = () => generateKeyPairSync('ed25519');
const key = pair => pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');

export async function independent(t, directory, request, read) {
  const root = await mkdtemp('/private/tmp/arc-authority-');
  const file = join(root, 'authority.sqlite');
  const approval = pair(), retained = pair(), collector = pair(), bridge = pair();
  const store = initializeRecoveryStore(file, approval.publicKey);
  const anchors = { retained: key(retained), collector: key(collector), bridge: key(bridge) };
  const pin = sha(encode({ request, anchors: { retained: anchors.retained, bridge: anchors.bridge } }));
  const startedAt = Date.now() - 100;
  const active = { request, configDigest: pin, currentBoot: request.boot, exclusive: true, startedAt, expiresAt: startedAt + 120000 };
  const grant = { domain: 'arc-mac-owner-lease-v1', store, machine: request.machine, active, anchors };
  const lease = sha(encode(grant));
  const args = { grant, approvalKey: approval.publicKey, signature: sign(null, encode(grant), approval.privateKey) };
  const archive = new Map();
  let fault, now, stamps = 0;
  const ports = {
    now: () => now ?? Date.now(),
    signRead(current, bytes) {
      assert.equal(current, lease);
      if (fault === 'mid-sign') authority.revoke();
      return sign(null, bytes, bridge.privateKey);
    },
    append(current, id, bytes) {
      assert.equal(current, lease);
      assert.equal(sha(bytes), id);
      assert.equal(archive.has(id), false);
      archive.set(id, Buffer.from(bytes));
      return sign(null, encode({ domain: 'arc-recovery-transition-v1', lease, action: 'retain', digest: id }), approval.privateKey);
    },
    load(current, id) {
      assert.equal(current, lease);
      return fault === 'tamper' && id === pin ? Buffer.from('bad') : archive.get(id);
    },
  };
  const authorized = current => current === lease && fault !== 'revoked';
  const observe = macOwnerCollector(args, {
    authorized, now: ports.now,
    measure: () => fault === 'boot' ? { ...request, boot: 'other-boot' } : structuredClone(request),
    async inventory() {
      if (fault === 'offline') throw Error('no observation');
      const inventory = await read();
      if (fault === 'connection') inventory.connection = 'changed-connection';
      return inventory;
    },
    sign: (_, body) => sign(null, body, collector.privateKey),
  });
  ports.observe = bytes => observe(fault === 'replay' ? encode({ ...JSON.parse(bytes), nonce: 'old-challenge' }) : bytes);
  ports.stamp = macOwnerTimeWitness(args, {
    authorized, now: ports.now, load: ports.load,
    signOnce(current, body) {
      assert.equal(current, lease);
      assert.equal(archive.size, 2);
      assert.equal(stamps++, 0);
      return sign(null, body, retained.privateKey);
    },
  });
  const start = (options = ports) => macOwnerAuthority(file, args, options);
  let authority, server, endpoint;
  const remote = identity(root, 'remote'), local = identity(root, 'local');
  const startBridge = (client, peer) => macOwnerBridge(directory, {
    identity: { ...client, peer: peer.cert }, hostname: '127.0.0.1', port: endpoint.address().port,
  });
  t.after(async () => {
    server?.close();
    endpoint?.close();
    authority?.close();
    await rm(root, { recursive: true, force: true });
  });
  await assert.rejects(start({ ...ports, stamp: undefined }));
  await assert.rejects(macOwnerAuthority(file, { ...args, signature: Buffer.alloc(64) }, ports));
  authority = await start();
  endpoint = macOwnerEndpoint({ ...remote, peer: local.cert }, authority);
  endpoint.listen(0, '127.0.0.1');
  await once(endpoint, 'listening');
  server = await startBridge(local, remote);
  const client = recoveryPorts(directory);
  await assert.rejects(client.archived(authority.source));
  await assert.rejects(client.store(pin, archive.get(pin)));
  assert.equal(archive.size, 3);
  assert.equal(stamps, 1);
  return {
    pin,
    async stop(issue) {
      fault = issue;
      if (issue === 'disconnect') await new Promise(resolve => endpoint.close(resolve));
      if (issue === 'wrong-client' || issue === 'wrong-peer') {
        await new Promise(resolve => server.close(resolve));
        const wrong = identity(root, 'wrong');
        server = issue === 'wrong-client' ? await startBridge(wrong, remote) : await startBridge(local, wrong);
      }
      if (issue === 'expire') now = active.expiresAt;
      if (issue === 'revoke') authority.revoke();
      if (issue === 'database') {
        const db = new DatabaseSync(file);
        try {
          assert.equal(db.prepare('UPDATE archive SET body=? WHERE digest=?').run(Buffer.from('bad'), pin).changes, 1);
        } finally { db.close(); }
      }
    },
    async finish() {
      await new Promise(resolve => server.close(resolve));
      if (endpoint.listening) await new Promise(resolve => endpoint.close(resolve));
      authority.close();
      authority = undefined;
      await assert.rejects(start(), /Inactive recovery lease/);
      assert.equal(stamps, 1);
      assert.equal(archive.size, 3);
    },
  };
}
