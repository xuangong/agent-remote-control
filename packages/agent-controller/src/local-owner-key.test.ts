import { generateKeyPairSync } from 'node:crypto';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { ownerKeyAtStartup, ownerKeyFile, ownerPublicKey } from './local-owner-key.js';
import { createLaunchdAutostart } from './platform/services/macos.js';
import { createSystemdAutostart } from './platform/services/linux.js';
import { createWindowsAutostart } from './platform/services/windows.js';

const anchor = () => generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const roots: string[] = [];
async function directory() {
  const root = await mkdtemp(join(tmpdir(), 'owner-key-'));
  roots.push(root);
  return root;
}
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

it.each(['launchd','systemd','windows'])('retains the independent public anchor across %s job rewrites', async platform => {
  const root = await directory(), key = anchor();
  const options = { stateDir: root, home: root, path: root, cwd: root, cliPath: join(root, 'cli.js'), nodePath: process.execPath,
    run: async () => ({ code: 0, stdout: '', stderr: '' }) };
  const job = platform === 'launchd' ? createLaunchdAutostart({ ...options, uid: 501 })
    : platform === 'systemd' ? createSystemdAutostart(options)
    : createWindowsAutostart({ ...options, startupDirectory: join(root, 'Startup') });
  const path = join(root, ownerKeyFile);
  await writeFile(path, key + '\r\n', { mode: 0o600 });
  for (let i = 0; i < 2; i++) {
    await job.install();
    expect((await job.status()).installed).toBe(true);
    const active = await ownerKeyAtStartup(root);
    expect(active.key).toBe(key);
    await active.check();
  }
  expect(await readFile(path, 'utf8')).toBe(key + '\r\n');
});

it('keeps legacy foreground signing transient and rejects an unpinned update', async () => {
  const root = await directory(), key = anchor();
  const active = await ownerKeyAtStartup(root, key);
  expect(active.key).toBe(key);
  await expect(active.check()).rejects.toThrow('Owner key');
  expect((await ownerKeyAtStartup(root)).key).toBeUndefined();
});

it('pins the startup value until restart and rejects missing, malformed and conflicting anchors', async () => {
  const root = await directory(), a = anchor(), b = anchor(), path = join(root, ownerKeyFile);
  await writeFile(path, a, { mode: 0o600 });
  const original = await ownerKeyAtStartup(root);
  await writeFile(path, b);
  expect(original.key).toBe(a);
  await expect(original.check()).rejects.toThrow('Owner key');
  expect((await ownerKeyAtStartup(root, a)).key).toBeUndefined();
  expect((await ownerKeyAtStartup(root)).key).toBe(b);
  if (process.platform !== 'win32') {
    await chmod(path, 0o666);
    expect((await ownerKeyAtStartup(root)).key).toBeUndefined();
    await chmod(path, 0o600);
  }
  await writeFile(path, 'invalid');
  expect((await ownerKeyAtStartup(root, b)).key).toBeUndefined();
  expect(ownerPublicKey(b + 'garbage')).toBeUndefined();
  expect(ownerPublicKey(generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'))).toBeUndefined();
});
