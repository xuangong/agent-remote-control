// Adapter for ownerGateway. Signing and the final owner HTTP operation stay outside this process.
import { createHash, verify } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import { checkAnchors } from './owner-preflight.mjs';
import { ownerEvidence } from './owner-restart-evidence.mjs';
import { acquireStore } from './recovery-store.mjs';
import { accountingEvidence, ledgerBaseline } from './recovery-ledgers.mjs';
import { preserved, recoveryOperation } from './maintenance-rollout.mjs';

const encode = value => Buffer.from(JSON.stringify(value));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const roles = ['ownerAuthorized', 'managementAfterRestart', 'recoveryAfterRestart'];
function check(ok) {
  if (!ok) throw Error('Unapproved recovery transition');
}

export function recoveryAuthority(file, { grant, signature, config, approvalKey }, ports) {
  grant = JSON.parse(encode(grant));
  const { domain, machine, active, baseline } = grant;
  const { request, configDigest, startedAt, expiresAt } = active;
  const { action, anchors, request: recovery, offline } = JSON.parse(config);
  const { plan, binding, connection } = recovery;
  const row = plan.hosts[0];
  const operationId = recoveryOperation(plan, row);
  const keys = checkAnchors(anchors, [...roles, 'recoverySigner']);
  check(approvalKey.type === 'public' && approvalKey.asymmetricKeyType === 'ed25519'
    && Object.values(keys).every(key => !key.equals(approvalKey)) && Buffer.isBuffer(signature)
    && verify(null, encode(grant), approvalKey, signature) && hash(machine) && hash(baseline)
    && domain === 'arc-recovery-lease-v1' && digest(config) === configDigest && active.exclusive === true
    && Number.isSafeInteger(startedAt) && startedAt > 0 && Number.isSafeInteger(expiresAt)
    && expiresAt > startedAt && expiresAt - startedAt <= 120000
    && typeof request.attemptId === 'string' && /^[a-zA-Z0-9_-]{8,128}$/.test(request.attemptId)
    && recovery.domain === 'arc-isolated-update-v1' && recovery.version === 1 && recovery.stage === 'recover'
    && binding.length === 8 && binding[4] === operationId && binding[1] === row.generation
    && digest(encode([binding[0]])) === row.host && binding[3][0] === row.installation
    && binding[5] === plan.targetVersion && binding[6] === plan.targetCommit && hash(binding[7]));
  const business = request.stage === 'verify';
  if (business) {
    check(action === 'dispatch' && active.dispatchPin === configDigest && !request.plan
      && request.host === row.host && request.installation === row.installation && request.generation === row.generation
      && request.targetCommit === plan.targetCommit && request.releaseId === plan.releaseId);
  } else {
    check(same(recovery, request) && (action === 'seal' ? !connection && !request.live
      : action === 'dispatch' && hash(offline) && connection && connection !== recovery.oldConnection));
  }
  const db = acquireStore(file, grant, signature, approvalKey, ports.now);
  const lease = digest(encode(grant));
  const slot = digest(encode(['arc-update-intent-v1', row.installation, row.generation]));
  const guard = current => { check(same(active, current)); return db.time(); };
  const snapshot = () => ({ active: structuredClone(active), revoked: false, now: db.time() });
  const reports = async current => {
    guard(current);
    const value = structuredClone(await ports.reports(current));
    guard(current);
    return value;
  };
  async function permit(action, bytes) {
    db.time();
    const proposal = encode({ domain: 'arc-recovery-transition-v1', lease, action, digest: digest(bytes) });
    const proof = await ports.approve(Buffer.from(proposal), Buffer.from(bytes));
    check(Buffer.isBuffer(proof) && verify(null, proposal, approvalKey, proof));
    db.time();
    return proof;
  }
  async function retain(current, id, bytes) {
    guard(current);
    bytes = Buffer.from(bytes);
    check(bytes.length > 0 && bytes.length <= 65536 && digest(bytes) === id);
    db.retain(bytes, await permit('retain', bytes));
    return db.archived(id);
  }
  async function read(current, host) {
    guard(current);
    check(host === row.host);
    const view = await ports.read(current, host);
    guard(current);
    check(view.host === row.host && view.installation === row.installation);
    return view;
  }
  async function witness(current, record) {
    guard(current);
    check(!business && action === 'dispatch' && record.id === slot && record.pin === configDigest
      && record.operationId === operationId && hash(record.evidence) && /^[a-f0-9-]{36}$/.test(record.nonce));
    const signed = await reports(current);
    for (const role of roles) signed[role].signature = Buffer.from(signed[role].signature, 'base64');
    const proof = await ownerEvidence(request, signed, { active: () => snapshot().active, now: db.time,
      publicKeys: keys, retain: id => db.archived(id) });
    const evidence = JSON.parse(db.archived(record.evidence));
    const frozen = JSON.parse(db.archived(offline));
    check(!proof.failureReason && same(evidence.request, request) && same(proof.evidence, evidence.proof)
      && evidence.boot === active.currentBoot && hash(evidence.seal) && hash(evidence.progress)
      && frozen.domain === 'arc-frozen-slice-v1' && frozen.seal === evidence.seal
      && frozen.previousBoot === active.previousBoot && frozen.currentBoot === active.currentBoot
      && ['binding','serviceSlice','serviceUid','stateDir','launcher','launcherDigest','ownerFingerprint','oldConnection','writers']
        .every(field => Object.hasOwn(request, field) && same(frozen[field], request[field])));
    const view = await read(current, row.host);
    const item = value => [value.installation, value.version, value.revision, value.operation.id, value.operation.requestedAt];
    check(view.connection === connection && view.online === true && view.generation === row.generation
      && view.phase === 'open' && view.fenced === false && view.seats.every(seat => seat.held === false)
      && !view.isolatedUpdate && !view.approval && !view.refusedUpdate && view.revision === row.baselineCommit
      && view.live.revision === row.baselineCommit && view.live.version === row.baselineVersion
      && same(item(view.completedUpdate), binding[2]) && same(item(view.pendingUpdate), binding[3])
      && preserved(row.progress, view.progress) === evidence.progress
      && ledgerBaseline(view, await ports.local(current)) === baseline);
    guard(current);
    const at = Math.min(...roles.map(role => signed[role].at));
    return encode([request.domain, ...binding, connection, record.evidence, at]);
  }
  async function claim(current, id, bytes) {
    bytes = Buffer.from(bytes);
    check(id === slot);
    await witness(current, JSON.parse(bytes));
    db.claim(slot, bytes, await permit('claim', bytes));
  }
  async function signOnce(current, record, bytes) {
    bytes = Buffer.from(bytes);
    check(same(record, JSON.parse(db.intent(slot))) && bytes.equals(await witness(current, record)));
    db.signing(slot, bytes, await permit('sign', bytes));
    // Consume before the external effect. Any failure here leaves signing permanently spent.
    const signature = await ports.sign(lease, Buffer.from(bytes));
    check(Buffer.isBuffer(signature) && verify(null, bytes, keys.recoverySigner, signature));
    db.signed(slot, bytes, signature);
    return signature;
  }
  async function dispatchOnce(current, record, approval) {
    approval = structuredClone(approval);
    check(same(record, JSON.parse(db.intent(slot))));
    const payload = await witness(current, record);
    const signed = Buffer.from(approval.signature, 'base64');
    check(verify(null, payload, keys.recoverySigner, signed) && same(approval, { operationId,
      evidence: record.evidence, at: JSON.parse(payload).at(-1), signature: signed.toString('base64') }));
    const bytes = encode(approval);
    db.dispatch(slot, bytes, await permit('dispatch', bytes), payload, signed);
    const response = await ports.dispatch(lease, approval);
    guard(current);
    return response;
  }
  async function accounting(journal, before, after) {
    check(business && same(journal, request));
    const current = snapshot().active;
    const bytes = accountingEvidence(request, baseline, before, after, await ports.local(current));
    await retain(current, digest(bytes), bytes);
    return digest(bytes);
  }
  return {
    snapshot, reports, read, retain, claim, signOnce, dispatchOnce,
    archived(current, id) { guard(current); return db.archived(id); },
    intent(current, id) { guard(current); check(id === slot); return db.intent(slot); },
    revoke: db.revoke, close: db.close,
    supervisor() {
      check(business);
      return { active: () => snapshot().active, now: db.time, read: host => read(snapshot().active, host),
        observer: async journal => {
          check(same(journal, request));
          const current = snapshot().active;
          const options = await ports.observer(journal);
          guard(current);
          return { ...options, retain: (id, bytes) => retain(current, id, bytes) };
        }, accounting };
    },
  };
}
