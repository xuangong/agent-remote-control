import { generateKeyPairSync } from 'node:crypto';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import {
  isWindowsOwnerKeyAclSafe,
  ownerKeyAtStartup,
  ownerKeyFile,
  ownerPublicKey,
  parseWindowsAclOutput,
  type WindowsAclSnapshot,
} from './local-owner-key.js';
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

const userSid = 'S-1-5-21-1000-2000-3000-1001';
const otherSid = 'S-1-5-21-1000-2000-3000-1002';
const everyoneSid = 'S-1-1-0';
const safeAcl = (): WindowsAclSnapshot => ({
  currentUserSid: userSid,
  ownerSid: userSid,
  rules: [
    { sid: 'S-1-5-18', type: 'Allow', rights: 0x001f01ff },
    { sid: 'S-1-5-32-544', type: 'Allow', rights: 0x001f01ff },
    { sid: userSid, type: 'Allow', rights: 0x001f01ff },
  ],
});
const mockSafeOptions = { platform: 'win32' as const, inspectWindowsAcl: async () => safeAcl() };

it.each(['launchd', 'systemd', 'windows'])('retains the independent public anchor across %s job rewrites', async platform => {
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
    const active = await ownerKeyAtStartup(root, undefined, mockSafeOptions);
    expect(active.key).toBe(key);
    await active.check();
  }
  expect(await readFile(path, 'utf8')).toBe(key + '\r\n');
});

it('keeps legacy foreground signing transient and rejects an unpinned update', async () => {
  const root = await directory(), key = anchor();
  const active = await ownerKeyAtStartup(root, key, mockSafeOptions);
  expect(active.key).toBe(key);
  await expect(active.check()).rejects.toThrow('Owner key');
  expect((await ownerKeyAtStartup(root, undefined, mockSafeOptions)).key).toBeUndefined();
});

it('pins the startup value until restart and rejects missing, malformed and conflicting anchors', async () => {
  const root = await directory(), a = anchor(), b = anchor(), path = join(root, ownerKeyFile);
  await writeFile(path, a, { mode: 0o600 });
  const original = await ownerKeyAtStartup(root, undefined, mockSafeOptions);
  await writeFile(path, b);
  expect(original.key).toBe(a);
  await expect(original.check()).rejects.toThrow('Owner key');
  expect((await ownerKeyAtStartup(root, a, mockSafeOptions)).key).toBeUndefined();
  expect((await ownerKeyAtStartup(root, undefined, mockSafeOptions)).key).toBe(b);
  if (process.platform !== 'win32') {
    await chmod(path, 0o666);
    expect((await ownerKeyAtStartup(root)).key).toBeUndefined();
    await chmod(path, 0o600);
  }
  await writeFile(path, 'invalid');
  expect((await ownerKeyAtStartup(root, b, mockSafeOptions)).key).toBeUndefined();
  expect(ownerPublicKey(b + 'garbage')).toBeUndefined();
  expect(ownerPublicKey(generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'))).toBeUndefined();
});

it('enforces Windows NTFS owner and effective write-permission checks and fails closed when undetermined', async () => {
  const root = await directory(), key = anchor(), path = join(root, ownerKeyFile);
  await writeFile(path, key, { mode: 0o600 });

  // Trusted owner + read-only rule for another account is accepted.
  const withReadOnlyOther = {
    platform: 'win32' as const,
    inspectWindowsAcl: async (): Promise<WindowsAclSnapshot> => ({
      ...safeAcl(),
      rules: [...safeAcl().rules, { sid: otherSid, type: 'Allow', rights: 0x00120089 }],
    }),
  };
  const valid = await ownerKeyAtStartup(root, undefined, withReadOnlyOther);
  expect(valid.key).toBe(key);
  await valid.check();

  // Untrusted owner is rejected.
  const untrustedOwner = {
    platform: 'win32' as const,
    inspectWindowsAcl: async (): Promise<WindowsAclSnapshot> => ({ ...safeAcl(), ownerSid: otherSid }),
  };
  expect((await ownerKeyAtStartup(root, undefined, untrustedOwner)).key).toBeUndefined();

  // Effective write/modify grant for Everyone or another user is rejected at startup and update check.
  let permissive = false;
  const dynamicAcl = {
    platform: 'win32' as const,
    inspectWindowsAcl: async (): Promise<WindowsAclSnapshot> => permissive
      ? { ...safeAcl(), rules: [...safeAcl().rules, { sid: everyoneSid, type: 'Allow', rights: 0x001301bf }] }
      : safeAcl(),
  };
  const pinned = await ownerKeyAtStartup(root, undefined, dynamicAcl);
  expect(pinned.key).toBe(key);
  permissive = true;
  await expect(pinned.check()).rejects.toThrow('Owner key');
  expect((await ownerKeyAtStartup(root, undefined, dynamicAcl)).key).toBeUndefined();

  // Explicit Deny matching Allow write bits negates effective write for that SID.
  expect(isWindowsOwnerKeyAclSafe({
    ...safeAcl(),
    rules: [
      ...safeAcl().rules,
      { sid: everyoneSid, type: 'Allow', rights: 0x00000002 },
      { sid: everyoneSid, type: 'Deny', rights: 0x00000002 },
    ],
  })).toBe(true);

  // Undetermined / inspector failure fails closed.
  const failingInspector = {
    platform: 'win32' as const,
    inspectWindowsAcl: async () => { throw new Error('acl unavailable'); },
  };
  expect((await ownerKeyAtStartup(root, undefined, failingInspector)).key).toBeUndefined();

  // Malformed or incomplete ACL output fails parsing.
  expect(parseWindowsAclOutput(`U=${userSid}\nO=${userSid}\nR=Allow,2032127,S-1-5-18`)).toEqual({
    currentUserSid: userSid,
    ownerSid: userSid,
    rules: [{ type: 'Allow', rights: 2032127, sid: 'S-1-5-18' }],
  });
  expect(parseWindowsAclOutput('unexpected')).toBeUndefined();
  expect(parseWindowsAclOutput(`U=${userSid}`)).toBeUndefined();
});
