// Run in the protected supervisor, never as the Controller account.
import { createHash, randomUUID, verify } from 'node:crypto';
import { open, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual as same } from 'node:util';
import { approveLegacyUpdate, guardWriterInventory, sealLegacyUpdate } from './legacy-update-recovery.mjs';
import { linuxWriterFence } from './linux-writer-fence.mjs';
import { checkAnchors } from './owner-preflight.mjs';
import { operatorDirectory, recoveryPorts } from './owner-observation.mjs';
import { ownerStage } from './owner-stage.mjs';
import { recoveryOperation } from './maintenance-rollout.mjs';

const encode = value => Buffer.from(JSON.stringify(value));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const witnesses = ['managementAfterRestart', 'recoveryAfterRestart', 'ownerAuthorized'];
function requireProof(ok) {
  if (!ok) throw Error('Independent recovery proof unavailable');
}

async function connect(directory, config, pin, stage) {
  requireProof(hash(config) === pin);
  const { request, anchors, action } = JSON.parse(config);
  requireProof(typeof request.serviceSlice === 'string' && request.serviceSlice.length > 0 &&
    Number.isSafeInteger(request.serviceUid) && request.serviceUid > 0);
  requireProof(action === stage && request.domain === 'arc-isolated-update-v1' && request.stage === 'recover'
    && request.version === 1 && request.plan.hosts.length === 1);
  const publicKeys = checkAnchors(anchors, [...witnesses, 'recoverySigner']);
  const socket = recoveryPorts(directory);
  const initial = await socket.snapshot();
  const { previousBoot, currentBoot, startedAt, expiresAt } = initial;
  requireProof(same(initial, { request, configDigest: pin, previousBoot, currentBoot, startedAt, expiresAt, exclusive: true })
    && Number.isSafeInteger(expiresAt) && Number.isSafeInteger(startedAt) && startedAt <= socket.now());
  const recheck = request.writers?.linux !== undefined ? guardWriterInventory(request, initial) : undefined;
  async function active() {
    if (action === 'seal') await linuxWriterFence(request.serviceSlice, request.serviceUid, request.stateDir);
    requireProof(same(initial, await socket.snapshot()) && socket.now() >= startedAt);
    recheck?.();
    return initial;
  }
  async function retain(id, bytes) {
    requireProof(hash(bytes) === id);
    await active();
    requireProof(bytes.equals(await socket.store(id, bytes)));
    const copy = await socket.archived(id);
    requireProof(bytes.equals(copy));
    return copy;
  }
  const reports = await socket.reports();
  requireProof(same(Object.keys(reports).sort(), [...witnesses].sort()));
  for (const role of witnesses) {
    const signature = Buffer.from(reports[role].signature, 'base64');
    requireProof(signature.length === 64 && signature.toString('base64') === reports[role].signature);
    reports[role].signature = signature;
  }
  const row = request.plan.hosts[0];
  const id = hash(encode(['arc-update-intent-v1', row.installation, row.generation]));
  const intent = join(directory, id + '.intent');
  const ports = { active, publicKeys, retain, now: socket.now, read: socket.read };
  return { request, reports, ports, socket, id, intent, initial };
}

function isolation(request, context, seal) {
  const { serviceSlice, serviceUid, binding, stateDir, launcher, launcherDigest, ownerFingerprint, oldConnection, writers } = request;
  return encode({ domain: 'arc-frozen-slice-v1', serviceSlice, serviceUid, binding, stateDir, launcher, launcherDigest, ownerFingerprint,
    oldConnection, writers, seal, previousBoot: context.previousBoot, currentBoot: context.currentBoot });
}

export async function sealOffline(directory, config, pin) {
  const { request, reports, ports, initial } = await connect(directory, config, pin, 'seal');
  requireProof(!request.connection && !request.live);
  const seal = await sealLegacyUpdate(request, reports, ports);
  const bytes = isolation(request, initial, seal);
  const id = hash(bytes);
  await ports.retain(id, bytes);
  await ports.active();
  return id;
}

// A crash, including a partial local reservation, consumes the slot. Never open an existing slot for writing.
async function reserve(directory, intent, bytes) {
  operatorDirectory(directory);
  const file = await open(intent, 'wx', 0o600);
  try { await file.writeFile(bytes); await file.sync(); } finally { await file.close(); }
  const parent = await open(directory, 'r');
  try { await parent.sync(); } finally { await parent.close(); }
  requireProof(bytes.equals(await readFile(intent)));
}

export async function dispatchOnce(directory, config, pin) {
  const { request, reports, ports, socket, id, intent, initial } = await connect(directory, config, pin, 'dispatch');
  const nonce = randomUUID();
  ports.sign = async payload => {
    const evidence = JSON.parse(payload).at(-2);
    const archived = await socket.archived(evidence);
    requireProof(hash(archived) === evidence);
    const frozen = isolation(request, initial, JSON.parse(archived).seal);
    requireProof(hash(frozen) === JSON.parse(config).offline && frozen.equals(await socket.archived(hash(frozen))));
    const record = encode({ id, nonce, pin, evidence, operationId: request.binding[4] });
    await ports.active();
    await reserve(directory, intent, record);
    await ports.active();
    requireProof(record.equals(await socket.claim(id, record)));
    await ports.active();
    const signature = await socket.sign(payload);
    requireProof(verify(null, payload, ports.publicKeys.recoverySigner, signature));
    return signature;
  };
  const approval = await approveLegacyUpdate(request, reports, ports);
  await ports.active();
  try {
    const reply = JSON.parse(await socket.dispatch(encode({ id, nonce, pin, approval })));
    if (reply.operationId === approval.operationId && reply.status === 202) return 'awaiting-receipt';
  } catch { /* A closed channel cannot establish whether the Relay accepted the request. */ }
  return 'unknown';
}

// A fresh journal verify attempt uses the original dispatch configuration. The observer has
// its own approved binding and mTLS identity. No update, withdrawal or repair port is provided.
export async function verifyRecovery(directory, config, pin, journal, supervisor) {
  requireProof(hash(config) === pin);
  const { request, action } = JSON.parse(config);
  const { plan, binding } = request;
  const row = plan.hosts[0];
  const operationId = recoveryOperation(plan, row);
  requireProof(action === 'dispatch' && journal.stage === 'verify' && operationId === binding[4]);
  operatorDirectory(directory);
  const id = hash(encode(['arc-update-intent-v1', row.installation, row.generation]));
  const intent = JSON.parse(await readFile(join(directory, id + '.intent')));
  requireProof(intent.pin === pin && intent.id === id && intent.operationId === operationId);
  const original = structuredClone(await supervisor.active());
  const active = async () => {
    const lease = await supervisor.active();
    requireProof(same(lease, original) && lease.exclusive === true && lease.dispatchPin === pin && same(lease.request, journal)
      && Number.isSafeInteger(lease.expiresAt) && supervisor.now() < lease.expiresAt);
    return lease;
  };
  const item = value => [value.installation, value.version, value.revision, value.operation.id, value.operation.requestedAt];
  const read = async host => {
    await active();
    const view = await supervisor.read(host);
    const record = view.isolatedUpdate;
    requireProof(record?.outcome === 'unknown' && record.generation === row.generation && record.evidence === intent.evidence
      && record.sha256 === binding[7] && same(item(record.source), binding[2]) && same(item(record.original), binding[3])
      && same(record.replacement, view.completedUpdate) && view.completedUpdate.operation.id === operationId
      && typeof view.connection === 'string' && view.connection.length >= 8
      && ![request.oldConnection, request.connection].includes(view.connection));
    return view;
  };
  const result = await ownerStage(plan, journal, { active, read, observer: supervisor.observer, accounting: supervisor.accounting });
  await active();
  return result;
}
