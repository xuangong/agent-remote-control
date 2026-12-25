// Native checks use a synthetic operation and temporary files. No Relay, services or installer are involved.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { confirmEnrollment } from '../../packages/agent-controller/dist/gateway-device-trust.js';
import { ownerKeyAtStartup, ownerKeyFile } from '../../packages/agent-controller/dist/local-owner-key.js';

const execute = promisify(execFile);
const enrollment = {
  version: 'arc-device-v2', origin: 'https://relay.invalid', namespace: 'fixture', subject: 'test-user',
  grant: { id: 'test-grant', hostId: 'test-host', installationId: 'test-installation', publicKey: 'fixture',
    createdAt: 1, scope: 'controller-update' },
  nonce: 'TESTONLY', connectionId: 'fixture', expiresAt: Date.now() + 90000, action: 'enroll',
};
const update = { ...enrollment, action: { operationId: 'test-update', version: '1.2.3' } };

async function windowsAcl(path, command) {
  const shell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  await execute(shell, ['-NoProfile', '-NonInteractive', '-Command', [
    "$ErrorActionPreference = 'Stop'",
    '$path = $env:ARC_FIXTURE_PATH',
    'if ([IO.DriveInfo]::new([IO.Path]::GetPathRoot($path)).DriveFormat -ne "NTFS") { throw "NTFS required" }',
    command,
  ].join('\n')], { env: { SystemRoot: process.env.SystemRoot, ARC_FIXTURE_PATH: path }, windowsHide: true, timeout: 10000 });
}

async function checkNtfs(t) {
  const root = await mkdtemp(join(tmpdir(), 'arc-grant-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  // Constrain the fixture directory before creating the synthetic approval.
  await windowsAcl(root, `
    $acl = [IO.Directory]::GetAccessControl($path)
    $acl.SetAccessRuleProtection($true, $false)
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $acl.SetAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,"FullControl","ContainerInherit, ObjectInherit","None","Allow"))
    [IO.Directory]::SetAccessControl($path, $acl)`);
  const initial = await ownerKeyAtStartup(root);
  await assert.rejects(initial.checkUpdate(update), /Owner key/);
  await initial.rememberUpdate(enrollment);
  const next = await ownerKeyAtStartup(root);
  await next.checkUpdate(update);
  await assert.rejects(next.check(), /Owner key/);
  await assert.rejects(next.checkUpdate({ ...update, subject: 'other' }), /Owner key/);
  const files = await readdir(root);
  assert.equal(files.length, 1);
  assert.match(files[0], /^browser-update-[0-9a-f]{64}$/);
  // An unmapped test SID models an untrusted writer without granting any local account access.
  await windowsAcl(join(root, files[0]), `
    $acl = [IO.File]::GetAccessControl($path)
    $sid = [Security.Principal.SecurityIdentifier]::new("S-1-5-21-0-0-0-1001")
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,"WriteData","Allow"))
    [IO.File]::SetAccessControl($path, $acl)`);
  await assert.rejects(next.checkUpdate(update), /Owner key/);
  await writeFile(join(root, ownerKeyFile), 'invalid', { flag: 'wx' });
  await assert.rejects((await ownerKeyAtStartup(root)).rememberUpdate(enrollment), /Owner key/);
}

async function checkZenity(t) {
  // Never target an existing display. Only send test input to our own fresh X server.
  delete process.env.DISPLAY;
  delete process.env.WAYLAND_DISPLAY;
  delete process.env.DBUS_SESSION_BUS_ADDRESS;
  process.env.GDK_BACKEND = 'x11';
  process.env.GSK_RENDERER = 'cairo';
  assert.equal(await confirmEnrollment(enrollment), false);
  const server = spawn('/usr/bin/Xvfb', ['-displayfd', '3', '-nolisten', 'tcp'], {
    stdio: ['ignore', 'ignore', 'inherit', 'pipe'], timeout: 50000,
  });
  t.after(() => { server.kill(); });
  const signal = AbortSignal.timeout(5000);
  const [display] = await Promise.race([
    once(server.stdio[3], 'data', { signal }),
    once(server, 'exit', { signal }).then(() => { throw new Error('Xvfb exited before startup'); }),
  ]);
  const number = display.toString().trim();
  assert.match(number, /^\d+$/);
  process.env.DISPLAY = ':' + number;
  const x = async (...args) => (await execute('/usr/bin/xdotool', args, { timeout: 6000 })).stdout.trim();
  for (const [keys, expected] of [[['Return'], false], [['Escape'], false], [['Tab', 'Return'], true]]) {
    const started = Date.now();
    const answer = confirmEnrollment(enrollment);
    const window = await x('search', '--onlyvisible', '--sync', '--name', '^ARC device trust$');
    assert.match(window, /^\d+$/);
    await x('windowfocus', window, 'key', ...keys);
    assert.equal(await answer, expected, keys.join(' '));
    assert.ok(Date.now() - started < 20000, 'Expected a dialog answer before the native timeout');
  }
}

if (process.platform === 'win32') test('NTFS approval and later ACL change', { timeout: 60000 }, checkNtfs);
else if (process.platform === 'linux') test('Zenity on a private virtual display', { timeout: 55000 }, checkZenity);
else throw new Error('Run this native check on Windows or Linux.');
