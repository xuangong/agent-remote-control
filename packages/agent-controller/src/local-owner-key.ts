import { execFile } from 'node:child_process';
import { createHash, createPublicKey } from 'node:crypto';
import { lstat, open } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

// The independent owner provisions this public file. Service installation never replaces its trust anchor.
export const ownerKeyFile = 'owner-public-key.spki';

// Windows FileSystemRights bits that allow modifying file content, attributes, ACLs, or ownership.
const WINDOWS_MUTATING_RIGHTS =
  0x00000002 | // WriteData
  0x00000004 | // AppendData
  0x00000010 | // WriteExtendedAttributes
  0x00000100 | // WriteAttributes
  0x00010000 | // Delete
  0x00040000 | // ChangePermissions (WRITE_DAC)
  0x00080000 | // TakeOwnership (WRITE_OWNER)
  0x10000000 | // GenericAll
  0x40000000;  // GenericWrite

const SYSTEM_SID = 'S-1-5-18';
const ADMINISTRATORS_SID = 'S-1-5-32-544';
const TRUSTED_WINDOWS_SIDS = new Set([SYSTEM_SID, ADMINISTRATORS_SID]);
const SID_PATTERN = /^S-1-\d+(?:-\d+)*$/;

export interface WindowsAclRule {
  sid: string;
  type: 'Allow' | 'Deny';
  rights: number;
}

export interface WindowsAclSnapshot {
  currentUserSid: string;
  ownerSid: string;
  rules: WindowsAclRule[];
}

export type WindowsAclInspector = (filePath: string) => Promise<WindowsAclSnapshot>;

const WINDOWS_ACL_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  '$u = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value',
  '$s = [IO.File]::GetAccessControl($env:ARC_OWNER_KEY_PATH)',
  '$o = $s.GetOwner([Security.Principal.SecurityIdentifier]).Value',
  "Write-Output ('U=' + $u)",
  "Write-Output ('O=' + $o)",
  'foreach ($a in $s.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {',
  "  Write-Output ('R=' + $a.AccessControlType + ',' + [uint32]$a.FileSystemRights + ',' + $a.IdentityReference.Value)",
  '}',
].join('\n');

export function parseWindowsAclOutput(output: string): WindowsAclSnapshot | undefined {
  let currentUserSid: string | undefined;
  let ownerSid: string | undefined;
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
    } else if (line.startsWith('R=')) {
      const parts = line.slice(2).split(',');
      if (parts.length !== 3) return;
      const type = parts[0] ?? '', rightsText = parts[1] ?? '', sid = parts[2] ?? '';
      if ((type !== 'Allow' && type !== 'Deny') || !/^\d+$/.test(rightsText) || !SID_PATTERN.test(sid)) return;
      rules.push({ type, rights: Number(rightsText) >>> 0, sid });
    } else {
      return;
    }
  }
  if (!currentUserSid || !ownerSid) return;
  return { currentUserSid, ownerSid, rules };
}

/**
 * Evaluate a Windows NTFS ACL snapshot for the owner public key file.
 * Fails closed: owner must be trusted (current user, SYSTEM, or Administrators),
 * and no untrusted SID may have effective mutating rights.
 */
export function isWindowsOwnerKeyAclSafe(snapshot: WindowsAclSnapshot): boolean {
  if (!SID_PATTERN.test(snapshot.currentUserSid) || !SID_PATTERN.test(snapshot.ownerSid)) return false;
  const isTrusted = (sid: string) => sid === snapshot.currentUserSid || TRUSTED_WINDOWS_SIDS.has(sid);
  if (!isTrusted(snapshot.ownerSid)) return false;
  if (snapshot.rules.length === 0) return false;

  const denied = new Map<string, number>();
  const allowed = new Map<string, number>();
  for (const rule of snapshot.rules) {
    if (!SID_PATTERN.test(rule.sid)) return false;
    const mutating = (rule.rights >>> 0) & WINDOWS_MUTATING_RIGHTS;
    if (mutating === 0) continue;
    if (rule.type === 'Deny') denied.set(rule.sid, (denied.get(rule.sid) ?? 0) | mutating);
    else if (rule.type === 'Allow') allowed.set(rule.sid, (allowed.get(rule.sid) ?? 0) | mutating);
    else return false;
  }

  for (const [sid, allowedBits] of allowed) {
    if (isTrusted(sid)) continue;
    const deniedBits = denied.get(sid) ?? 0;
    if ((allowedBits & ~deniedBits) !== 0) return false;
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

async function readAnchor(stateDir: string, options: OwnerKeyOptions = {}): Promise<string | undefined> {
  const platform = options.platform ?? process.platform;
  const path = join(stateDir, ownerKeyFile);
  const info = await lstat(path);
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
  let key: string | undefined;
  try {
    const stored = await readAnchor(stateDir, options);
    if (foregroundKey === undefined || foregroundKey === stored) key = stored;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') key = ownerPublicKey(foregroundKey);
  }
  const fingerprint = key && createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex');
  async function check() {
    if (!key || await readAnchor(stateDir, options).catch(() => undefined) !== key)
      throw new Error('Owner key missing, invalid or changed. Restore the reviewed public file and restart before updating.');
  }
  return { key, fingerprint, check };
}

