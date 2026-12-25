// Run on the independent operator host. Never expose the acquisition ports on the Mac bridge.
import { createHash, randomUUID, verify } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import { checkAnchors } from './owner-preflight.mjs';
import { ownerRead } from './owner-gateway.mjs';
import { acquireStore } from './recovery-store.mjs';

const encode = value => Buffer.from(JSON.stringify(value));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const id = value => typeof value === 'string' && /^[A-Za-z0-9_-]{8,128}$/.test(value);
const positive = n => Number.isSafeInteger(n) && n > 0;
function check(ok) {
  if (!ok) throw Error('Independent Mac observation unavailable');
}
function signed(bytes, key, proof) {
  check(Buffer.isBuffer(proof) && proof.length === 64 && verify(null, bytes, key, proof));
}

function validate(grant) {
  const { active, machine } = grant;
  const { request, startedAt, expiresAt } = active;
  const { hostId, installation, oldConnection, writers, completedUpdate: old, pendingUpdate: pending } = request;
  check(grant.domain === 'arc-mac-owner-lease-v1' && active.exclusive === true
    && positive(startedAt) && positive(expiresAt) && expiresAt > startedAt && expiresAt - startedAt <= 120000
    && request.domain === 'arc-mac-owner-retained-v1' && !Object.hasOwn(request, 'plan') && !Object.hasOwn(request, 'stage')
    && [hostId, oldConnection, request.attemptId, request.boot].every(id)
    && request.host === digest(encode([hostId])) && machine === request.machine && request.boot === active.currentBoot
    && [machine, installation, request.launcherDigest, request.headDigest].every(hash)
    && [request.serviceUid, request.generation, writers.controller, writers.launcher].every(positive)
    && writers.controller !== writers.launcher && writers.groups.length > 0 && writers.groups.every(positive)
    && writers.children.every(positive) && [request.stateDir, request.node, request.launcher].every(p => p.startsWith('/'))
    && old.installation === installation && pending.installation === installation
    && old.version === '0.3.66' && old.revision === '2665e0eb0b77c5f0004239a3bc93febf0a6ac82a'
    && pending.version === '0.3.67' && pending.revision === '51c093529481d750064ed492051c4589663a3739'
    && id(old.operation.id) && id(pending.operation.id) && old.operation.id !== pending.operation.id
    && positive(old.operation.requestedAt) && positive(pending.operation.requestedAt)
    && old.operation.requestedAt < pending.operation.requestedAt && pending.operation.requestedAt < startedAt);
}

function inventory(request, view) {
  check(view.hostId === request.hostId && view.host === request.host && view.installation === request.installation
    && view.connection === request.oldConnection && view.generation === request.generation
    && view.online === true && view.fenced === false && view.phase === 'open'
    && ['approval', 'isolatedUpdate', 'refusedUpdate'].every(k => !Object.hasOwn(view, k))
    && view.revision === request.completedUpdate.revision && view.live.revision === view.revision
    && view.live.version === request.completedUpdate.version
    && same(view.completedUpdate, request.completedUpdate) && same(view.pendingUpdate, request.pendingUpdate));
}

// A signed grant pins the independently reviewed capture and the two external witnesses.
// The approval key is provisioned with the store, never taken from the grant.
function approved({ grant, signature, approvalKey }) {
  grant = JSON.parse(encode(grant));
  signature = Buffer.from(signature);
  check(approvalKey.type === 'public' && approvalKey.asymmetricKeyType === 'ed25519');
  signed(encode(grant), approvalKey, signature);
  validate(grant);
  const { retained, collector, bridge } = checkAnchors(grant.anchors, ['retained', 'collector', 'bridge']);
  check(!bridge.equals(approvalKey) && !retained.equals(approvalKey) && !collector.equals(approvalKey));
  const { active } = grant;
  const { request, configDigest } = active;
  const capture = encode({ request, anchors: { retained: grant.anchors.retained, bridge: grant.anchors.bridge } });
  const lease = digest(encode(grant));
  check(digest(capture) === configDigest && capture.length <= 65536);
  return { grant, active, signature, approvalKey, collector, retained, bridge, lease, capture };
}

// Install separately on the collector. Its probes and authorization check are operator-owned.
export function macOwnerCollector(approval, ports) {
  const { active, lease, collector } = approved(approval);
  return async bytes => {
    const challenge = JSON.parse(bytes);
    check(same(challenge, { domain: 'arc-mac-owner-observation-v1', lease, nonce: challenge.nonce })
      && id(challenge.nonce));
    const request = structuredClone(await ports.measure(lease));
    check(same(request, active.request));
    const view = structuredClone(await ports.inventory(lease));
    inventory(request, view);
    check(await ports.authorized(lease) === true);
    const at = ports.now();
    check(positive(at) && active.startedAt <= at && at < active.expiresAt);
    const body = encode({ challenge, request, inventory: view, authorized: true, at });
    check(body.length <= 65536);
    const proof = await ports.sign(lease, Buffer.from(body));
    signed(body, collector, proof);
    return { bytes: body, signature: proof };
  };
}

// Install on the time witness. Read the immutable copies using its own access, never caller bytes.
export function macOwnerTimeWitness(approval, ports) {
  const { active, lease, collector, retained, capture } = approved(approval);
  return async (current, source, captureDigest) => {
    check(current === lease && hash(source) && captureDigest === active.configDigest);
    const bytes = await ports.load(lease, source);
    check(Buffer.isBuffer(bytes) && bytes.length <= 65536 && digest(bytes) === source
      && capture.equals(await ports.load(lease, captureDigest)));
    const { body, signature } = JSON.parse(bytes);
    signed(encode(body), collector, Buffer.from(signature, 'base64'));
    check(body.challenge.domain === 'arc-mac-owner-observation-v1' && body.challenge.lease === lease
      && id(body.challenge.nonce) && body.authorized === true && same(body.request, active.request));
    inventory(active.request, body.inventory);
    check(await ports.authorized(lease) === true);
    const at = ports.now();
    check(positive(at) && positive(body.at) && active.startedAt <= body.at && body.at <= at && at < active.expiresAt);
    const payload = encode({ domain: 'arc-shutdown-retained-v1', captureDigest, at });
    const proof = await ports.signOnce(lease, Buffer.from(payload));
    signed(payload, retained, proof);
    return { at, signature: proof };
  };
}

export async function macOwnerAuthority(file, approval, ports) {
  const { grant, active, signature, approvalKey, collector, retained, bridge, lease, capture } = approved(approval);
  const { request, configDigest } = active;
  check(['now', 'observe', 'append', 'load', 'stamp', 'signRead'].every(name => typeof ports[name] === 'function'));
  const db = acquireStore(file, grant, signature, approvalKey, ports.now);
  const guard = current => { check(same(current, active)); return db.time(); };

  async function observe() {
    const before = db.time();
    const challenge = { domain: 'arc-mac-owner-observation-v1', lease, nonce: randomUUID() };
    const result = await ports.observe(encode(challenge));
    const bytes = Buffer.from(result.bytes);
    check(bytes.length <= 65536);
    const signature = Buffer.from(result.signature);
    signed(bytes, collector, signature);
    const body = JSON.parse(bytes);
    check(encode(body).equals(bytes) && same(body.challenge, challenge) && same(body.request, request) && body.authorized === true
      && positive(body.at) && body.at >= before && body.at <= db.time() && db.time() - before < 2000);
    inventory(request, body.inventory);
    return { bytes, signature, view: body.inventory };
  }

  async function load(id) {
    db.time();
    const bytes = db.archived(id);
    const remote = await ports.load(lease, id);
    check(Buffer.isBuffer(remote) && bytes.equals(remote));
    db.time();
    return bytes;
  }
  async function retain(bytes) {
    check(bytes.length <= 65536);
    const id = digest(bytes);
    db.time();
    const proof = await ports.append(lease, id, Buffer.from(bytes));
    signed(encode({ domain: 'arc-recovery-transition-v1', lease, action: 'retain', digest: id }), approvalKey, proof);
    db.retain(bytes, proof);
    await load(id);
    return id;
  }

  try {
    const first = await observe();
    const source = await retain(encode({ body: JSON.parse(first.bytes), signature: first.signature.toString('base64') }));
    await retain(capture);
    // Only the independent archive witness chooses the timestamp, after both durable readbacks.
    const before = db.time();
    const { at, signature: proof } = await ports.stamp(lease, source, configDigest);
    const body = { domain: 'arc-shutdown-retained-v1', captureDigest: configDigest, at };
    check(positive(at) && before <= at && at <= db.time());
    signed(encode(body), retained, proof);
    const receipt = encode({ body, signature: proof.toString('base64') });
    const receiptID = await retain(receipt);
    let stopped = false;
    async function live() {
      check(!stopped);
      try {
        await Promise.all([source, configDigest, receiptID].map(load));
        const { view } = await observe();
        check(!stopped);
        return view;
      } catch (error) {
        stopped = true;
        throw error;
      }
    }
    await live();
    // Only these four methods cross the gateway boundary. The full source is operator-only.
    const gateway = {
      async snapshot() {
        await live();
        return { active: structuredClone(active), now: db.time(), revoked: false };
      },
      async read(current, host) {
        guard(current);
        check(host === request.host);
        const view = await live();
        const { hostId, installation, connection, generation, online, fenced, phase, revision,
          completedUpdate, pendingUpdate, live: { version } } = view;
        return { host, hostId, installation, connection, generation, online, fenced, phase, revision,
          completedUpdate, pendingUpdate, live: { version, revision } };
      },
      async reports(current) {
        guard(current);
        return { retained: JSON.parse(await load(receiptID)) };
      },
      async archived(current, id) {
        guard(current);
        check(id === configDigest || id === receiptID);
        return load(id);
      },
    };
    async function read(path, nonce) {
      check(typeof nonce === 'string' && /^[a-f0-9-]{36}$/.test(nonce));
      const result = await ownerRead(gateway, path);
      check(!stopped && result.length <= 65536);
      const payload = encode(['arc-mac-owner-read-v1', configDigest, nonce, path, digest(result)]);
      db.time();
      const proof = await ports.signRead(lease, Buffer.from(payload));
      signed(payload, bridge, proof);
      await live();
      return { result, signature: proof.toString('base64') };
    }
    return { read, source, receiptID, revoke: db.revoke, close: db.close };
  } catch (error) {
    // Never reclaim a partially completed attempt. Its original expiry still applies.
    db.close();
    throw error;
  }
}
