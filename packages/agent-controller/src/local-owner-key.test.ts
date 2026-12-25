import { generateKeyPairSync } from 'node:crypto';
import { chmod, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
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
  daclPresent: true,
  canonical: true,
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

it('enforces Windows NTFS owner, DACL order, inheritance, and fail-closed checks', async () => {
  const root = await directory(), key = anchor(), path = join(root, ownerKeyFile);
  await writeFile(path, key, { mode: 0o600 });

  // Trusted owner + read-only rule (specific or GenericRead) for another account is accepted.
  const withReadOnlyOther = {
    platform: 'win32' as const,
    inspectWindowsAcl: async (): Promise<WindowsAclSnapshot> => ({
      ...safeAcl(),
      rules: [
        ...safeAcl().rules,
        { sid: otherSid, type: 'Allow', rights: 0x00120089 },
        { sid: everyoneSid, type: 'Allow', rights: 0x80000000 },
      ],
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

  // Preceding Deny matching later Allow write bits for the same SID blocks effective write.
  expect(isWindowsOwnerKeyAclSafe({
    ...safeAcl(),
    rules: [
      { sid: everyoneSid, type: 'Deny', rights: 0x00000002 },
      ...safeAcl().rules,
      { sid: everyoneSid, type: 'Allow', rights: 0x00000002, inherited: true },
    ],
  })).toBe(true);

  // Explicit Allow appearing before Inherited Deny (canonical Windows order) grants write -> must reject.
  expect(isWindowsOwnerKeyAclSafe({
    ...safeAcl(),
    rules: [
      { sid: everyoneSid, type: 'Allow', rights: 0x00000002, inherited: false },
      { sid: everyoneSid, type: 'Deny', rights: 0x00000002, inherited: true },
      ...safeAcl().rules,
    ],
  })).toBe(false);

  // InheritOnly Deny does not apply to the file itself -> must not mask later Allow.
  expect(isWindowsOwnerKeyAclSafe({
    ...safeAcl(),
    rules: [
      { sid: everyoneSid, type: 'Deny', rights: 0x00000002, inheritOnly: true },
      ...safeAcl().rules,
      { sid: everyoneSid, type: 'Allow', rights: 0x00000002 },
    ],
  })).toBe(false);

  // NULL DACL, non-canonical DACL, callback/unknown ACE, and uncertain access masks fail closed.
  expect(isWindowsOwnerKeyAclSafe({ ...safeAcl(), daclPresent: false })).toBe(false);
  expect(isWindowsOwnerKeyAclSafe({ ...safeAcl(), canonical: false })).toBe(false);
  expect(isWindowsOwnerKeyAclSafe({
    ...safeAcl(),
    rules: [...safeAcl().rules, { sid: '', type: 'Unknown', rights: 0 }],
  })).toBe(false);
  expect(isWindowsOwnerKeyAclSafe({
    ...safeAcl(),
    rules: [...safeAcl().rules, { sid: otherSid, type: 'Allow', rights: 0x02000000 }],
  })).toBe(false);
  expect(isWindowsOwnerKeyAclSafe({
    ...safeAcl(),
    rules: [
      { sid: everyoneSid, type: 'Deny', rights: 0x00000002 },
      ...safeAcl().rules,
      { sid: everyoneSid, type: 'Allow', rights: 0x40000000 },
    ],
  })).toBe(false);

  // Undetermined / inspector failure fails closed.
  const failingInspector = {
    platform: 'win32' as const,
    inspectWindowsAcl: async () => { throw new Error('acl unavailable'); },
  };
  expect((await ownerKeyAtStartup(root, undefined, failingInspector)).key).toBeUndefined();

  // RawSecurityDescriptor parser validates headers, flags, and fails closed on malformed input.
  expect(parseWindowsAclOutput(`U=${userSid}\nO=${userSid}\nD=1,1\nA=AccessAllowed,16,2032127,S-1-5-18\nA=Unknown,0,0,`)).toEqual({
    currentUserSid: userSid,
    ownerSid: userSid,
    daclPresent: true,
    canonical: true,
    rules: [
      { type: 'Allow', rights: 2032127, sid: 'S-1-5-18', inherited: true, inheritOnly: false },
      { type: 'Unknown', rights: 0, sid: '', inherited: false, inheritOnly: false },
    ],
  });
  expect(parseWindowsAclOutput('unexpected')).toBeUndefined();
  expect(parseWindowsAclOutput(`U=${userSid}\nO=${userSid}`)).toBeUndefined();
});

const platforms = process.platform === 'win32' ? [mockSafeOptions] :
  [mockSafeOptions, { platform: 'linux' as const }, { platform: 'darwin' as const }];
const enrollment = {
  version: 'arc-device-v2', origin: 'https://relay.example', namespace: 'issuer', subject: 'alice',
  grant: { id: 'grant', hostId: 'host', installationId: 'installation', publicKey: 'B' + 'A'.repeat(86) + '=',
    createdAt: 1, scope: 'controller-update' },
  nonce: 'first', connectionId: 'first', expiresAt: 100, action: 'enroll',
} as const;
const update = { ...enrollment, nonce: 'second', connectionId: 'second',
  action: { operationId: 'operation', version: '1.2.3', revision: 'a'.repeat(40), sha256: 'b'.repeat(64) } };

it.each(platforms)('persists the exact $platform update grant without creating local owner authority', async options => {
  const root = await directory();
  const first = await ownerKeyAtStartup(root, undefined, options);
  await expect(first.checkUpdate(update)).rejects.toThrow('Owner key');
  await first.rememberUpdate(enrollment);
  await expect(first.rememberUpdate({ ...enrollment, subject: 'other' })).rejects.toThrow();
  const next = await ownerKeyAtStartup(root, undefined, options);
  expect(next.key).toBeUndefined();
  await expect(next.check()).rejects.toThrow('Owner key');
  await expect(next.checkUpdate()).rejects.toThrow('Owner key');
  await next.checkUpdate(update);
  for (const changed of [{ origin: 'https://other.example' }, { namespace: 'other' }, { subject: 'other' },
    ...['installationId', 'hostId', 'id', 'publicKey'].map(field => ({ grant: { ...update.grant, [field]: 'other' } }))]) {
    await expect(next.checkUpdate({ ...update, ...changed })).rejects.toThrow('Owner key');
  }
  await writeFile(join(root, ownerKeyFile), anchor());
  await expect(next.checkUpdate(update)).rejects.toThrow('Owner key');
  await expect(next.rememberUpdate(enrollment)).rejects.toThrow('Owner key');
});

it.each(platforms)('keeps the $platform owner policy when an anchor is invalid or lost', async options => {
  const root = await directory(), file = join(root, ownerKeyFile);
  const first = await ownerKeyAtStartup(root, undefined, options);
  await expect(first.rememberUpdate({ ...enrollment, grant: { ...enrollment.grant, scope: 'provider-executable' } })).rejects.toThrow('Owner key');
  await first.rememberUpdate(enrollment);
  for (const value of ['malformed', anchor()]) {
    await writeFile(file, value);
    const loaded = await ownerKeyAtStartup(root, undefined, options);
    if (value !== 'malformed') {
      await loaded.checkUpdate(update);
      expect(loaded.key).toBe(value);
    }
    await rm(file);
    await expect(loaded.checkUpdate(update)).rejects.toThrow('Owner key');
    await expect(loaded.rememberUpdate(enrollment)).rejects.toThrow('Owner key');
  }
});

it('does not enable browser updates if the public anchor disappears during ACL inspection', async () => {
  const root = await directory();
  await writeFile(join(root, ownerKeyFile), anchor());
  const active = await ownerKeyAtStartup(root, undefined, { platform: 'win32', inspectWindowsAcl: async path => {
    await rm(path);
    return safeAcl();
  } });
  await expect(active.rememberUpdate(enrollment)).rejects.toThrow('Owner key');
});

it('rejects an unsupported desktop platform', async () => {
  const active = await ownerKeyAtStartup(await directory(), undefined, { platform: 'freebsd' });
  await expect(active.rememberUpdate(enrollment)).rejects.toThrow('Owner key');
});

it('checks Windows approval permissions before writing and on every update', async () => {
  const root = await directory();
  let safe = false;
  const options = { platform: 'win32' as const, inspectWindowsAcl: async () =>
    safe ? safeAcl() : { ...safeAcl(), ownerSid: otherSid } };
  const active = await ownerKeyAtStartup(root, undefined, options);
  await expect(active.rememberUpdate(enrollment)).rejects.toThrow('Owner key');
  for (const name of await readdir(root)) expect(await readFile(join(root, name), 'utf8')).toBe('');
  safe = true;
  const second = await ownerKeyAtStartup(await directory(), undefined, options);
  await second.rememberUpdate(enrollment);
  await second.checkUpdate(update);
  safe = false;
  await expect(second.checkUpdate(update)).rejects.toThrow('Owner key');
});

it.skipIf(process.platform === 'win32')('refuses exposed Linux approval files', async () => {
  const root = await directory();
  const active = await ownerKeyAtStartup(root, undefined, { platform: 'linux' });
  await active.rememberUpdate(enrollment);
  await chmod(join(root, (await readdir(root))[0]!), 0o644);
  await expect(active.checkUpdate(update)).rejects.toThrow('Owner key');
});
