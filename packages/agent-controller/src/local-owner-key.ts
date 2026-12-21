import { createHash, createPublicKey } from 'node:crypto';
import { lstat, open } from 'node:fs/promises';
import { join } from 'node:path';

// The independent owner provisions this public file. Service installation never replaces its trust anchor.
export const ownerKeyFile = 'owner-public-key.spki';
export function ownerPublicKey(value: string | undefined): string | undefined {
  if (!value || !/^[A-Za-z0-9+/]{59}=$/.test(value)) return;
  try {
    const key = createPublicKey({ key: Buffer.from(value, 'base64'), format: 'der', type: 'spki' });
    if (key.asymmetricKeyType === 'ed25519' && key.export({ type: 'spki', format: 'der' }).toString('base64') === value) return value;
  } catch { /* Invalid input disables protected commands. */ }
}

async function readAnchor(stateDir: string): Promise<string | undefined> {
  const path = join(stateDir, ownerKeyFile);
  const info = await lstat(path);
  if (!info.isFile() || info.size > 62 || (process.platform !== 'win32' && (info.mode & 0o022) !== 0)) return;
  const file = await open(path, 'r');
  try {
    const current = await file.stat();
    if (current.dev !== info.dev || current.ino !== info.ino || current.size !== info.size || current.mode !== info.mode) return;
    return ownerPublicKey((await file.readFile('utf8')).replace(/\r?\n$/, ''));
  } finally { await file.close(); }
}

export async function ownerKeyAtStartup(stateDir: string, foregroundKey?: string) {
  let key: string | undefined;
  try {
    const stored = await readAnchor(stateDir);
    if (foregroundKey === undefined || foregroundKey === stored) key = stored;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') key = ownerPublicKey(foregroundKey);
  }
  const fingerprint = key && createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex');
  async function check() {
    if (!key || await readAnchor(stateDir).catch(() => undefined) !== key)
      throw new Error('Owner key missing, invalid or changed. Restore the reviewed public file and restart before updating.');
  }
  return { key, fingerprint, check };
}
