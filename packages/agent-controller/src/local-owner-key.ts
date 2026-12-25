import { execFile } from 'node:child_process';
import { OWNER_KEY_REQUIRED, type DeviceOperation } from '@orchardworks/agent-remote-protocol';
import { createHash, createPublicKey } from 'node:crypto';
import { lstat, open, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

// The independent owner provisions this public file. Service installation never replaces its trust anchor.
export const ownerKeyFile = 'owner-public-key.spki';

// Windows FileSystemRights / standard access mask bits that allow modifying file content,
// attributes, ACLs, or ownership.
const WINDOWS_MUTATING_RIGHTS =
  0x00000002 | // FILE_WRITE_DATA
  0x00000004 | // FILE_APPEND_DATA
  0x00000010 | // FILE_WRITE_EA
  0x00000100 | // FILE_WRITE_ATTRIBUTES
  0x00010000 | // DELETE
  0x00040000 | // WRITE_DAC (ChangePermissions)
  0x00080000;  // WRITE_OWNER (TakeOwnership)

// Access mask bits whose effective authorization cannot be proven read-only.
const WINDOWS_UNCERTAIN_RIGHTS =
  0x01000000 | // ACCESS_SYSTEM_SECURITY
  0x02000000;  // MAXIMUM_ALLOWED

// Windows generic rights and their RtlMapGenericMask file equivalents.
const GENERIC_ALL = 0x10000000;
const GENERIC_EXECUTE = 0x20000000;
const GENERIC_WRITE = 0x40000000;
const GENERIC_READ = 0x80000000;
const FILE_ALL_ACCESS = 0x001f01ff;
const FILE_GENERIC_READ = 0x00120089;
const FILE_GENERIC_WRITE = 0x00120116;
const FILE_GENERIC_EXECUTE = 0x001200a0;

// ACE header flags (WinNT.h).
const ACE_FLAG_INHERIT_ONLY = 0x08;
const ACE_FLAG_INHERITED = 0x10;

const SYSTEM_SID = 'S-1-5-18';
const ADMINISTRATORS_SID = 'S-1-5-32-544';
const TRUSTED_WINDOWS_SIDS = new Set([SYSTEM_SID, ADMINISTRATORS_SID]);
const SID_PATTERN = /^S-1-\d+(?:-\d+)*$/;

export interface WindowsAclRule {
  sid: string;
  type: 'Allow' | 'Deny' | 'Unknown';
  rights: number;
  inherited?: boolean;
  inheritOnly?: boolean;
}

export interface WindowsAclSnapshot {
  currentUserSid: string;
  ownerSid: string;
  daclPresent?: boolean;
  canonical?: boolean;
  rules: WindowsAclRule[];
}

export type WindowsAclInspector = (filePath: string) => Promise<WindowsAclSnapshot>;

// Reads the native Win32 SECURITY_DESCRIPTOR binary via .NET RawSecurityDescriptor so ACE
// order, inheritance flags, NULL DACL, canonicality, and callback/unknown ACE types are
// preserved verbatim without flattening.
const WINDOWS_ACL_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  '$u = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value',
  '$s = [IO.File]::GetAccessControl($env:ARC_OWNER_KEY_PATH)',
  '$raw = New-Object Security.AccessControl.RawSecurityDescriptor($s.GetSecurityDescriptorBinaryForm(), 0)',
  '$o = if ($raw.Owner) { $raw.Owner.Value } else { "" }',
  '$dacl = $raw.DiscretionaryAcl',
  '$hasDacl = ($null -ne $dacl) -and (([int]$raw.ControlFlags -band [int][Security.AccessControl.ControlFlags]::DiscretionaryAclPresent) -ne 0)',
  '$canon = if ($hasDacl) { $s.AreAccessRulesCanonical } else { $false }',
  "Write-Output ('U=' + $u)",
  "Write-Output ('O=' + $o)",
  "Write-Output ('D=' + $(if ($hasDacl) { '1' } else { '0' }) + ',' + $(if ($canon) { '1' } else { '0' }))",
  'if ($hasDacl) {',
  '  foreach ($ace in $dacl) {',
  '    $flags = [uint32][int]$ace.AceFlags',
  '    if ($ace -is [Security.AccessControl.CommonAce] -and -not $ace.IsCallback) {',
  '      $mask = [BitConverter]::ToUInt32([BitConverter]::GetBytes([int]$ace.AccessMask), 0)',
  "      Write-Output ('A=' + $ace.AceType + ',' + $flags + ',' + $mask + ',' + $ace.SecurityIdentifier.Value)",
  '    } else {',
  "      Write-Output ('A=Unknown,' + $flags + ',0,')",
  '    }',
  '  }',
  '}',
].join('\n');

function mapWindowsGenericFileRights(mask: number): number {
  let mapped = mask >>> 0;
  if ((mapped & GENERIC_ALL) !== 0) mapped = (mapped | FILE_ALL_ACCESS) >>> 0;
  if ((mapped & GENERIC_WRITE) !== 0) mapped = (mapped | FILE_GENERIC_WRITE) >>> 0;
  if ((mapped & GENERIC_READ) !== 0) mapped = (mapped | FILE_GENERIC_READ) >>> 0;
  if ((mapped & GENERIC_EXECUTE) !== 0) mapped = (mapped | FILE_GENERIC_EXECUTE) >>> 0;
  return mapped;
}

export function parseWindowsAclOutput(output: string): WindowsAclSnapshot | undefined {
  let currentUserSid: string | undefined;
  let ownerSid: string | undefined;
  let daclPresent: boolean | undefined;
  let canonical: boolean | undefined;
  const rules: WindowsAclRule[] = [];
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('U=')) {
      const sid = line.slice(2).trim();
      if (!SID_PATTERN.test(sid)) return;
      currentUserSid = sid;
    } else if (line.startsWith('O=')) {
      const sid = line.slice(2).trim();
      if (!SID_PATTERN.test(sid)) return;
      ownerSid = sid;
    } else if (line.startsWith('D=')) {
      const parts = line.slice(2).split(',');
      if (parts.length !== 2) return;
      if ((parts[0] !== '0' && parts[0] !== '1') || (parts[1] !== '0' && parts[1] !== '1')) return;
      daclPresent = parts[0] === '1';
      canonical = parts[1] === '1';
    } else if (line.startsWith('A=')) {
      const parts = line.slice(2).split(',');
      if (parts.length !== 4) return;
      const aceType = parts[0] ?? '', flagsText = parts[1] ?? '', rightsText = parts[2] ?? '', sid = parts[3] ?? '';
      if (!/^\d+$/.test(flagsText) || !/^\d+$/.test(rightsText)) return;
      const flags = Number(flagsText) >>> 0;
      const rights = Number(rightsText) >>> 0;
      const inherited = (flags & ACE_FLAG_INHERITED) !== 0;
      const inheritOnly = (flags & ACE_FLAG_INHERIT_ONLY) !== 0;
      if (aceType === 'AccessAllowed' || aceType === 'AccessDenied') {
        if (!SID_PATTERN.test(sid)) return;
        rules.push({
          type: aceType === 'AccessAllowed' ? 'Allow' : 'Deny',
          rights,
          sid,
          inherited,
          inheritOnly,
        });
      } else {
        rules.push({ type: 'Unknown', rights: 0, sid: '', inherited, inheritOnly });
      }
    } else {
      return;
    }
  }
  if (!currentUserSid || !ownerSid || daclPresent === undefined || canonical === undefined) return;
  return { currentUserSid, ownerSid, daclPresent, canonical, rules };
}

/**
 * Evaluate a Windows NTFS raw DACL snapshot for the owner public key file.
 * Fails closed: requires a present, canonical, non-empty DACL with a trusted owner
 * (current user, SYSTEM, or Administrators), rejects unknown/callback ACEs and uncertain
 * access masks, and evaluates ACEs in exact Windows kernel DACL order (0..N-1) so an
 * earlier Allow (e.g. explicit Allow over inherited Deny) is never masked by a later Deny.
 */
export function isWindowsOwnerKeyAclSafe(snapshot: WindowsAclSnapshot): boolean {
  if (!SID_PATTERN.test(snapshot.currentUserSid) || !SID_PATTERN.test(snapshot.ownerSid)) return false;
  const isTrusted = (sid: string) => sid === snapshot.currentUserSid || TRUSTED_WINDOWS_SIDS.has(sid);
  if (!isTrusted(snapshot.ownerSid)) return false;
  if (snapshot.daclPresent === false || snapshot.canonical === false) return false;
  if (snapshot.rules.length === 0) return false;

  const deniedSoFar = new Map<string, number>();
  for (const rule of snapshot.rules) {
    if (rule.type !== 'Allow' && rule.type !== 'Deny') return false;
    if (!SID_PATTERN.test(rule.sid)) return false;
    // InheritOnly ACEs do not apply to the file itself during Windows AccessCheck.
    if (rule.inheritOnly) continue;

    const mapped = mapWindowsGenericFileRights(rule.rights);
    const mutating = mapped & WINDOWS_MUTATING_RIGHTS;
    const uncertain = mapped & WINDOWS_UNCERTAIN_RIGHTS;

    if (rule.type === 'Deny') {
      if (mutating !== 0) {
        deniedSoFar.set(rule.sid, (deniedSoFar.get(rule.sid) ?? 0) | mutating);
      }
      continue;
    }

    if (isTrusted(rule.sid)) continue;
    if (uncertain !== 0) return false;
    const previouslyDenied = deniedSoFar.get(rule.sid) ?? 0;
    if ((mutating & ~previouslyDenied) !== 0) return false;
  }
  return true;
}

async function inspectWindowsFileAcl(filePath: string): Promise<WindowsAclSnapshot> {
  const systemRoot = process.env.SystemRoot || process.env.SYSTEMROOT || 'C:\\Windows';
  const powershell = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const encoded = Buffer.from(WINDOWS_ACL_SCRIPT, 'utf16le').toString('base64');
  const { stdout } = await execFileAsync(
    powershell,
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
    {
      encoding: 'utf8',
      timeout: 10000,
      maxBuffer: 256 * 1024,
      windowsHide: true,
      env: { SystemRoot: systemRoot, SYSTEMROOT: systemRoot, ARC_OWNER_KEY_PATH: filePath },
    },
  );
  const parsed = parseWindowsAclOutput(stdout);
  if (!parsed) throw new Error('Unable to parse Windows NTFS ACL for owner public key file.');
  return parsed;
}

export function ownerPublicKey(value: string | undefined): string | undefined {
  if (!value || !/^[A-Za-z0-9+/]{59}=$/.test(value)) return;
  try {
    const key = createPublicKey({ key: Buffer.from(value, 'base64'), format: 'der', type: 'spki' });
    if (key.asymmetricKeyType === 'ed25519' && key.export({ type: 'spki', format: 'der' }).toString('base64') === value) return value;
  } catch { /* Invalid input disables protected commands. */ }
}

export interface OwnerKeyOptions {
  platform?: NodeJS.Platform;
  inspectWindowsAcl?: WindowsAclInspector;
}

// Only absence at the initial lookup permits browser enrollment. A file lost
// during validation is a failed anchor check.
async function readAnchor(stateDir: string, options: OwnerKeyOptions): Promise<string | undefined | null> {
  const platform = options.platform ?? process.platform;
  const path = join(stateDir, ownerKeyFile);
  const info = await lstat(path).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!info) return null;
  if (!info.isFile() || info.size > 62 || (platform !== 'win32' && (info.mode & 0o022) !== 0)) return;
  if (platform === 'win32') {
    const inspect = options.inspectWindowsAcl ?? inspectWindowsFileAcl;
    let snapshot: WindowsAclSnapshot;
    try { snapshot = await inspect(path); }
    catch { return; }
    if (!isWindowsOwnerKeyAclSafe(snapshot)) return;
  }
  const file = await open(path, 'r');
  try {
    const current = await file.stat();
    if (current.dev !== info.dev || current.ino !== info.ino || current.size !== info.size || current.mode !== info.mode) return;
    return ownerPublicKey((await file.readFile('utf8')).replace(/\r?\n$/, ''));
  } finally { await file.close(); }
}

export async function ownerKeyAtStartup(stateDir: string, foregroundKey?: string, options: OwnerKeyOptions = {}) {
  const platform = options.platform ?? process.platform;
  const stored = await readAnchor(stateDir, options).catch(() => undefined);
  const allowBrowser = stored === null && foregroundKey === undefined && ['darwin', 'linux', 'win32'].includes(platform);
  const key = stored === null ? ownerPublicKey(foregroundKey)
    : foregroundKey === undefined || foregroundKey === stored ? stored : undefined;
  const fingerprint = key && createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex');
  async function check() {
    if (!key || await readAnchor(stateDir, options).catch(() => undefined) !== key)
      throw new Error(OWNER_KEY_REQUIRED);
  }
  // A browser approval is never an Ed25519 owner key. Only a verified v2 operation
  // from the current uplink may present it, at admission and again at activation.
  async function approval(op: DeviceOperation) {
    if (!allowBrowser || op.version !== 'arc-device-v2' || op.grant.scope !== 'controller-update')
      throw new Error(OWNER_KEY_REQUIRED);
    try {
      await lstat(join(stateDir, ownerKeyFile));
      throw new Error(OWNER_KEY_REQUIRED);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error(OWNER_KEY_REQUIRED);
    }
    const { id, hostId, installationId, publicKey, createdAt, scope } = op.grant;
    const digest = (fields: unknown[]) => createHash('sha256').update(JSON.stringify(fields)).digest('hex');
    const path = join(stateDir, 'browser-update-' + digest([op.origin, id]));
    const value = digest([op.version, op.origin, op.namespace, op.subject, id, hostId, installationId, publicKey, createdAt, scope]);
    return { path, value };
  }

  async function validateApprovalFile(file: FileHandle, path: string, size: number) {
    if (platform === 'win32') {
      const inspect = options.inspectWindowsAcl ?? inspectWindowsFileAcl;
      const acl = await inspect(path).catch(() => undefined);
      if (!acl || !isWindowsOwnerKeyAclSafe(acl)) throw new Error(OWNER_KEY_REQUIRED);
    }
    const info = await lstat(path);
    if (!info.isFile() || info.nlink !== 1 || info.size !== size) throw new Error(OWNER_KEY_REQUIRED);
    if (platform !== 'win32' && ((info.mode & 0o077) !== 0 || info.uid !== process.getuid?.()))
      throw new Error(OWNER_KEY_REQUIRED);
    const actual = await file.stat();
    if (actual.dev !== info.dev || actual.ino !== info.ino || actual.mode !== info.mode ||
        actual.uid !== info.uid || actual.nlink !== 1 || actual.size !== size) throw new Error(OWNER_KEY_REQUIRED);
  }

  async function rememberUpdate(op: DeviceOperation) {
    if (op.action !== 'enroll' || op.grant.scope !== 'controller-update') throw new Error(OWNER_KEY_REQUIRED);
    if (!allowBrowser) return check();
    const { path, value } = await approval(op);
    const file = await open(path, 'wx', 0o600);
    try {
      await validateApprovalFile(file, path, 0);
      await file.writeFile(value);
    } finally { await file.close(); }
  }

  async function checkUpdate(op?: DeviceOperation) {
    if (!op || !allowBrowser) return check();
    if (op.action === 'enroll' || !('operationId' in op.action)) throw new Error(OWNER_KEY_REQUIRED);
    const { path, value } = await approval(op);
    const info = await lstat(path).catch(() => undefined);
    if (!info?.isFile() || info.nlink !== 1 || info.size !== value.length) throw new Error(OWNER_KEY_REQUIRED);
    const file = await open(path, 'r');
    try {
      await validateApprovalFile(file, path, value.length);
      if (await file.readFile('utf8') !== value) throw new Error(OWNER_KEY_REQUIRED);
    } finally { await file.close(); }
  }
  return { key, fingerprint, check, rememberUpdate, checkUpdate };
}
