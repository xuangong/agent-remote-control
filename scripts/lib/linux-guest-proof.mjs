// Independent operator-side attestations. Neither snapshots nor the proof file can supply trust anchors.
import { createHash, createPublicKey, verify } from 'node:crypto';
import { open } from 'node:fs/promises';
import { constants } from 'node:fs';
import { userInfo } from 'node:os';
import { join } from 'node:path';

const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const valid = condition => { if (!condition) throw Error('invalid-guest-proof'); };
const stages = ['pre-reboot', 'post-login', 'post-reboot'];

function trustedKey(encoded) {
  const key = createPublicKey({ key: Buffer.from(encoded, 'base64'), type: 'spki', format: 'der' });
  valid(key.asymmetricKeyType === 'ed25519' && key.export({ type: 'spki', format: 'der' }).toString('base64') === encoded);
  return key;
}

function signed(key, body, signature) {
  valid(verify(null, Buffer.from(JSON.stringify(body)), key, Buffer.from(signature, 'base64')));
}

// Pure proof check. Only the verifier's independently provisioned current enrollment can enable a verdict.
export function checkGuestProof(snapshots, expected, proof, enrollment, now) {
  try {
    const { owner, collector, runId, guestId, instance, expectedSha256, user, stateDir, unitName, issuedAt, expiresAt } = enrollment;
    valid(owner !== collector && /^[a-f0-9]{64}$/.test(runId) && /^[a-f0-9]{64}$/.test(instance));
    valid(expectedSha256 === expected && /^[a-f0-9]{64}$/.test(expected) && typeof user === 'string' && user.length > 0);
    valid(typeof stateDir === 'string' && stateDir.startsWith('/') && typeof unitName === 'string' && unitName.endsWith('.service'));
    valid(Number.isSafeInteger(issuedAt) && Number.isSafeInteger(expiresAt) && issuedAt <= now && now < expiresAt);
    const ownerKey = trustedKey(owner), sourceKey = trustedKey(collector);
    valid([owner, collector].every(key => createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex') !== expected));
    signed(ownerKey, ['arc-disposable-guest-v1', enrollment], proof.approval);
    const scope = sha(enrollment);
    for (const stage of stages) {
      const record = snapshots[stage];
      valid(record.stage === stage && record.guestId === guestId && record.runId === runId && record.user === user
        && record.stateDir === stateDir && record.unitName === unitName && record.ownerKey.fingerprint === expected
        && record.capturedAt >= issuedAt && record.capturedAt <= now && record.executionMode === 'disposable-guest-readonly');
      signed(sourceKey, ['arc-guest-observation-v1', scope, stage, sha(record)], proof.signatures[stage]);
    }
    return true;
  } catch { return false; }
}

export async function authenticatedGuest(snapshots, expected, proof) {
  if (!proof || typeof process.getuid !== 'function') return false;
  try {
    const { homedir, uid } = userInfo();
    const file = await open(join(homedir, '.arc-disposable-guest.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      valid(stat.isFile() && stat.uid === uid && (stat.mode & 0o777) === 0o600 && stat.size < 8192);
      return checkGuestProof(snapshots, expected, proof, JSON.parse(await file.readFile('utf8')), Date.now());
    } finally { await file.close(); }
  } catch { return false; }
}
