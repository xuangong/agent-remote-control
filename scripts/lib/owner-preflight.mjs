// Read-only admission for an independent operator. No write ports are installed.
import { createHash, createPublicKey, verify } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import { checks, createRelease } from './owner-release.mjs';
import { ownerEvidence } from './owner-restart-evidence.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const roles = recovery => recovery ? [...checks.preflight, 'ownerAuthorized'] : checks.preflight;
function requireValid(ok) {
  if (!ok) throw Error('invalid owner preflight input');
}

function decode(value, size) {
  requireValid(typeof value === 'string');
  const bytes = Buffer.from(value, 'base64');
  requireValid(bytes.length === size && bytes.toString('base64') === value);
  return bytes;
}

export function checkOwnerConfig(bytes, pin) {
  requireValid(digest(bytes) === pin);
  const config = JSON.parse(bytes);
  const { plan, anchors } = config;
  const { releaseId, targetCommit, hosts } = createRelease(plan, pin);
  requireValid(hosts.every(row => Number.isSafeInteger(row.generation + 3)));
  requireValid(same(config, { version: 1, plan: { releaseId, targetCommit, hosts }, anchors }));
  const required = roles(Object.hasOwn(anchors, 'ownerAuthorized'));
  return { plan, publicKeys: checkAnchors(anchors, required) };
}

export function checkAnchors(anchors, required) {
  requireValid(same(Object.keys(anchors).sort(), [...required].sort()));
  const publicKeys = {};
  for (const role of required) {
    const key = createPublicKey({ key: decode(anchors[role], 44), format: 'der', type: 'spki' });
    requireValid(key.asymmetricKeyType === 'ed25519' &&
      key.export({ format: 'der', type: 'spki' }).toString('base64') === anchors[role]);
    publicKeys[role] = key;
  }
  requireValid(new Set(Object.values(anchors)).size === required.length);
  return publicKeys;
}

// Only echo fields a v1 journal can dispatch, including when the configuration is unavailable.
function journalBinding(request) {
  try {
    const { version, releaseId, targetCommit, host, installation, generation, baselineCommit,
      stage, operationId, attemptId } = request;
    const row = { host, installation, generation, baselineCommit };
    createRelease({ releaseId, targetCommit, hosts: [row] }, '0'.repeat(64));
    const cursor = Number(operationId.split('.')[1]);
    requireValid(Number.isSafeInteger(cursor) && cursor >= 0 && typeof attemptId === 'string' &&
      /^[A-Za-z0-9_-]{8,128}$/.test(attemptId) && version === 1 && ['preflight', 'recover'].includes(stage) &&
      operationId === [releaseId, cursor, stage, generation].join('.'));
    const binding = { version, releaseId, targetCommit, ...row, stage, operationId, attemptId };
    if (request.independent === true) binding.independent = true;
    requireValid(same(request, binding));
    return binding;
  } catch {
    return null;
  }
}

export function unavailablePreflight(request) {
  return { ...journalBinding(request), evidence: {}, failureReason: 'preflight-unavailable' };
}

export async function ownerPreflight(bytes, pin, input, ports) {
  const request = journalBinding(input?.request);
  const refused = failureReason => ({ ...request, evidence: {}, failureReason });
  try {
    requireValid(request);
    const { snapshot, archived, now } = ports;
    const { plan, publicKeys } = checkOwnerConfig(bytes, pin);
    const { releaseId, targetCommit, hosts } = plan;
    const cursor = hosts.findIndex(row => row.host === request.host);
    const { stage, attemptId, independent } = request;
    requireValid(cursor >= 0 && same(request, { version: 1, releaseId, targetCommit, ...hosts[cursor], stage,
      operationId: [releaseId, cursor, stage, hosts[cursor].generation].join('.'), attemptId,
      ...(independent && { independent }) }));
    const required = roles(stage === 'recover');
    if (independent) {
      const view = await ports.read(request.host);
      requireValid(view.host === request.host && view.installation === request.installation);
      if (view.online === false) return refused('offline');
      requireValid(view.online === true);
    }
    const reports = structuredClone(input.reports);
    requireValid(same(Object.keys(reports).sort(), [...required].sort()));
    for (const role of required) reports[role].signature = decode(reports[role].signature, 64);

    const initial = structuredClone(await snapshot());
    const { previousBoot, currentBoot, startedAt, expiresAt } = initial;
    const active = async () => {
      const current = await snapshot();
      const time = now();
      requireValid(same(initial, current) && same(current, { request, configDigest: pin, previousBoot,
        currentBoot, startedAt, expiresAt, exclusive: true }) && Number.isSafeInteger(expiresAt)
        && Number.isSafeInteger(time) && time >= startedAt && time < expiresAt && time - startedAt < 120000);
      return current;
    };
    const retain = async (id, body) => {
      const saved = await archived(id);
      requireValid(body.equals(saved));
      return saved;
    };
    const compatible = async () => {
      const { body, signature, at } = reports.baselineCompatible;
      requireValid(Number.isSafeInteger(at) && at >= startedAt && at <= now());
      requireValid(same(body, { domain: 'arc-release-baseline-v1', request, previousBoot, currentBoot, at,
        role: 'baselineCompatible', result: { schema: true, registrations: true, holds: true, pins: true,
          permissions: true, history: true, queueIds: true, chainLedger: true, unattendedLedger: true } }));
      const raw = Buffer.from(JSON.stringify(body));
      requireValid(verify(null, raw, publicKeys.baselineCompatible, signature));
      const id = digest(raw);
      await retain(id, raw);
      return id;
    };
    const receipt = await ownerEvidence(request, reports, { active, publicKeys, now, retain });
    if (receipt.failureReason) return refused(receipt.failureReason);
    receipt.evidence.baselineCompatible = await compatible();
    await active();
    const end = now();
    requireValid(end < expiresAt && end - startedAt < 120000 && required.every(role =>
      reports[role].at <= end && /^[a-f0-9]{64}$/.test(receipt.evidence[role])));
    return { ...request, ...receipt };
  } catch {
    return refused('preflight-unavailable');
  }
}

// The journal supplies only its request. Signatures stay on the independent operator channel.
export async function journalPreflight(bytes, pin, request, ports) {
  const binding = journalBinding(request);
  if (!binding) throw Error('invalid preflight request');
  try {
    checkOwnerConfig(bytes, pin);
    const current = await ports.snapshot();
    if (!same(current.request, binding) || current.configDigest !== pin) return unavailablePreflight(binding);
    const reports = await ports.reports();
    return await ownerPreflight(bytes, pin, { request: binding, reports }, ports);
  } catch {
    return unavailablePreflight(binding);
  }
}
