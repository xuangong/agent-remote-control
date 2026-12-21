import { createPublicKey, randomUUID, verify, type KeyObject } from 'node:crypto';

export function needsLocalOwner(request: Record<string, unknown>): boolean {
  return request.command === 'team-status'
    || request.command === 'providers' && request.action === 'path'
    || request.command === 'note' && request.action === 'set';
}

export function ownerMessage(installationId: string, nonce: string, request: unknown): string {
  return JSON.stringify(['arc-local-host-v1', installationId, nonce, request]);
}

/** The daemon pins the owner's Ed25519 public key at startup. No private key belongs in the Controller account. */
export function localOwner(installationId: string, publicKey: string | undefined, now = () => performance.now()) {
  let key: KeyObject | undefined;
  try {
    if (publicKey) {
      const parsed = createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' });
      if (parsed.asymmetricKeyType === 'ed25519') key = parsed;
    }
  } catch { /* An invalid trust anchor disables privileged commands only. */ }
  const pending = new Map<string, number>();
  function approved(request: unknown, nonce: unknown, signature: unknown): boolean {
    if (!key || typeof nonce !== 'string' || typeof signature !== 'string') return false;
    const expires = pending.get(nonce);
    pending.delete(nonce);
    if (expires === undefined || now() >= expires) return false;
    try {
      return verify(null, Buffer.from(ownerMessage(installationId, nonce, request)), key, Buffer.from(signature, 'base64'));
    } catch { return false; }
  }

  return {
    challenge() {
      if (!key) return { error: { code: 'forbidden', message: 'No local owner public key configured on the Controller.' } };
      const nonce = randomUUID();
      if (pending.size >= 128) pending.delete(pending.keys().next().value!);
      pending.set(nonce, now() + 120_000);
      return { result: { nonce, installationId } };
    },
    caller({ action, request, nonce, signature }: { action?: unknown; request?: unknown; nonce?: unknown; signature?: unknown }) {
      return { kind: 'owner' as const, localApproval: action === 'host' && approved(request, nonce, signature) };
    },
  };
}
