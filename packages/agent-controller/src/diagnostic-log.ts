import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  closeSync,
  fstatSync,
  ftruncateSync,
  lstatSync,
  openSync,
  readSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';

export const DEFAULT_DIAGNOSTIC_LOG_MAX_BYTES = 5 * 1024 * 1024;
export const DEFAULT_DIAGNOSTIC_LOG_ARCHIVES = 3;
export const DEFAULT_DIAGNOSTIC_LINE_MAX_BYTES = 64 * 1024;
const DEFAULT_CLEANUP_INTERVAL_MS = 1_000;

export interface DiagnosticLog {
  write(line: string, secrets?: Iterable<string>): void;
  cleanupNow(): void;
  dispose(): void;
}

export interface DiagnosticLogOptions {
  path: string;
  maxBytes?: number;
  archiveCount?: number;
  maxLineBytes?: number;
  cleanupIntervalMs?: number;
  sink?: (line: string) => void;
  restrictPrivateFile?: (path: string) => void;
}

export function boundedDiagnosticLine(
  line: string,
  secrets: Iterable<string>,
  maxBytes = DEFAULT_DIAGNOSTIC_LINE_MAX_BYTES,
): string {
  positiveInteger(maxBytes, 'Diagnostic line byte limit');
  let sanitized = line.replace(/[\r\n]+/g, ' ').trimEnd();
  for (const secret of secrets) if (secret) sanitized = sanitized.split(secret).join('[redacted]');
  const complete = `${sanitized}\n`;
  if (Buffer.byteLength(complete) <= maxBytes) return complete;
  if (maxBytes === 1) return '\n';

  const marker = maxBytes >= 4 ? '…' : '';
  const contentLimit = maxBytes - Buffer.byteLength(marker) - 1;
  const retained: string[] = [];
  let retainedBytes = 0;
  for (const character of sanitized) {
    const characterBytes = Buffer.byteLength(character);
    if (retainedBytes + characterBytes > contentLimit) break;
    retained.push(character);
    retainedBytes += characterBytes;
  }
  return `${retained.join('')}${marker}\n`;
}

// Single standard Windows security API commit (SetAccessControl -> Win32 SetNamedSecurityInfoW with
// DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION) followed by RawSecurityDescriptor
// post-verification. Never calls icacls /reset or multi-command mutations.
const ATOMIC_WINDOWS_ACL_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  '$p = $env:ARC_PRIVATE_FILE',
  '$u = [Security.Principal.WindowsIdentity]::GetCurrent().User',
  '$sys = New-Object Security.Principal.SecurityIdentifier("S-1-5-18")',
  '$adm = New-Object Security.Principal.SecurityIdentifier("S-1-5-32-544")',
  '$acl = New-Object Security.AccessControl.FileSecurity',
  '$acl.SetAccessRuleProtection($true, $false)',
  '$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($u, "FullControl", "Allow")))',
  '$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($sys, "FullControl", "Allow")))',
  '$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($adm, "FullControl", "Allow")))',
  '[IO.File]::SetAccessControl($p, $acl)',
  '$cur = [IO.File]::GetAccessControl($p)',
  '$raw = New-Object Security.AccessControl.RawSecurityDescriptor($cur.GetSecurityDescriptorBinaryForm(), 0)',
  '$flags = [int]$raw.ControlFlags',
  '$hasDacl = ($null -ne $raw.DiscretionaryAcl) -and (($flags -band [int][Security.AccessControl.ControlFlags]::DiscretionaryAclPresent) -ne 0)',
  '$protected = (($flags -band [int][Security.AccessControl.ControlFlags]::DiscretionaryAclProtected) -ne 0)',
  'if (-not $hasDacl -or -not $protected -or -not $cur.AreAccessRulesCanonical -or $raw.DiscretionaryAcl.Count -eq 0) { throw "DACL verification failed." }',
  '$allowed = @($u.Value, "S-1-5-18", "S-1-5-32-544")',
  'foreach ($ace in $raw.DiscretionaryAcl) {',
  '  if (-not ($ace -is [Security.AccessControl.CommonAce]) -or $ace.IsCallback -or $ace.AceType -ne [Security.AccessControl.AceType]::AccessAllowed -or ($allowed -notcontains $ace.SecurityIdentifier.Value)) { throw "Unexpected ACE after SetAccessControl." }',
  '}',
  'Write-Output "OK"',
].join('\n');

/**
 * Replaces a Windows file's DACL in a single Win32 SetNamedSecurityInfoW commit via .NET FileSecurity
 * (protected DACL granting Full Control only to SYSTEM, Administrators, and the current user) and
 * post-verifies the resulting RawSecurityDescriptor.
 */
export function restrictWindowsPrivateFile(path: string): void {
  if (process.platform !== 'win32') return;
  const systemRoot = process.env.SystemRoot || process.env.SYSTEMROOT || 'C:\\Windows';
  const powershell = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const encoded = Buffer.from(ATOMIC_WINDOWS_ACL_SCRIPT, 'utf16le').toString('base64');
  const stdout = execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    windowsHide: true,
    timeout: 10000,
    env: { SystemRoot: systemRoot, SYSTEMROOT: systemRoot, ARC_PRIVATE_FILE: path },
  });
  if (stdout.trim() !== 'OK') {
    throw new Error('Failed to verify protected Windows NTFS ACL.');
  }
}

export function createDiagnosticLog(options: DiagnosticLogOptions): DiagnosticLog {
  const maxBytes = positiveInteger(options.maxBytes ?? DEFAULT_DIAGNOSTIC_LOG_MAX_BYTES, 'Diagnostic log byte limit');
  const archiveCount = nonNegativeInteger(options.archiveCount ?? DEFAULT_DIAGNOSTIC_LOG_ARCHIVES, 'Diagnostic archive count');
  const maxLineBytes = Math.min(maxBytes, positiveInteger(options.maxLineBytes ?? DEFAULT_DIAGNOSTIC_LINE_MAX_BYTES, 'Diagnostic line byte limit'));
  const cleanupIntervalMs = positiveInteger(options.cleanupIntervalMs ?? DEFAULT_CLEANUP_INTERVAL_MS, 'Diagnostic cleanup interval');
  const sink = options.sink ?? ((line: string) => { process.stderr.write(line); });
  const restrict = options.restrictPrivateFile ?? restrictWindowsPrivateFile;
  const hardenedArchives = new Set<string>();
  let disposed = false;
  let protectedFile = regularFile(options.path) ? ensurePrivateFile(options.path, restrict) : false;

  const cleanupNow = (): void => {
    if (disposed) return;
    boundArchives(options.path, archiveCount, maxBytes, restrict, hardenedArchives);
    try {
      chmodSync(options.path, 0o600);
      if (statSync(options.path).size > maxBytes) rotateActive(options.path, archiveCount, maxBytes, restrict, hardenedArchives);
    } catch {
      // Diagnostic cleanup cannot safely report to the file it is trying to bound.
    }
  };

  cleanupNow();
  const timer = setInterval(cleanupNow, cleanupIntervalMs);
  timer.unref();

  return {
    write(line, secrets = []) {
      if (disposed) return;
      const output = boundedDiagnosticLine(line, secrets, maxLineBytes);
      let exists = true;
      try {
        if (statSync(options.path).size > maxBytes) cleanupNow();
      } catch {
        exists = false;
      }
      if (!exists || !protectedFile) {
        protectedFile = ensurePrivateFile(options.path, restrict);
      }
      if (!protectedFile) return;
      try { sink(output); } catch { /* A diagnostic sink failure must not destabilize the daemon. */ }
    },
    cleanupNow,
    dispose() {
      if (disposed) return;
      disposed = true;
      clearInterval(timer);
    },
  };
}

function ensurePrivateFile(path: string, restrict: (path: string) => void): boolean {
  let descriptor: number | undefined;
  try {
    descriptor = openSync(path, 'a', 0o600);
    chmodSync(path, 0o600);
    restrict(path);
    return true;
  } catch {
    return false;
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

function boundArchives(
  path: string,
  archiveCount: number,
  maxBytes: number,
  restrict: (path: string) => void,
  hardenedArchives: Set<string>,
): void {
  const directory = dirname(path);
  const prefix = `${basename(path)}.`;
  let entries: string[];
  try { entries = readdirSync(directory); } catch { return; }
  for (const entry of entries) {
    if (!entry.startsWith(prefix)) continue;
    const suffix = entry.slice(prefix.length);
    if (!/^\d+$/.test(suffix)) continue;
    const index = Number(suffix);
    const archive = join(directory, entry);
    if (!regularFile(archive)) continue;
    if (index < 1 || index > archiveCount) {
      try { unlinkSync(archive); } catch { /* Cleanup retries on the next interval. */ }
      hardenedArchives.delete(archive);
      continue;
    }
    boundFileTail(archive, maxBytes, restrict, hardenedArchives);
  }
}

function rotateActive(
  path: string,
  archiveCount: number,
  maxBytes: number,
  restrict: (path: string) => void,
  hardenedArchives: Set<string>,
): void {
  let tail: Buffer | undefined;
  try { tail = readTail(path, maxBytes); } catch { /* Active truncation may still succeed. */ }

  if (tail && archiveCount > 0) {
    shiftArchives(path, archiveCount, hardenedArchives);
    const archive = `${path}.1`;
    let descriptor: number | undefined;
    try {
      descriptor = openSync(archive, 'w', 0o600);
      chmodSync(archive, 0o600);
      restrict(archive);
      writeAll(descriptor, tail);
      hardenedArchives.add(archive);
    } catch {
      // Never retain an unprotected archive if permission hardening failed.
      if (descriptor !== undefined) { closeSync(descriptor); descriptor = undefined; }
      try { unlinkSync(archive); } catch { /* Best-effort cleanup. */ }
    } finally {
      if (descriptor !== undefined) closeSync(descriptor);
    }
  }

  let descriptor: number | undefined;
  try {
    descriptor = openSync(path, 'r+');
    ftruncateSync(descriptor, 0);
    chmodSync(path, 0o600);
  } catch {
    // Cleanup retries on the next owned write or timer interval.
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

function shiftArchives(path: string, archiveCount: number, hardenedArchives: Set<string>): void {
  for (let index = archiveCount - 1; index >= 1; index -= 1) {
    const source = `${path}.${index}`;
    const destination = `${path}.${index + 1}`;
    if (!regularFile(source)) continue;
    try {
      if (regularFile(destination)) unlinkSync(destination);
      renameSync(source, destination);
      chmodSync(destination, 0o600);
      if (hardenedArchives.has(source)) {
        hardenedArchives.delete(source);
        hardenedArchives.add(destination);
      }
    } catch {
      // Other archive slots can still be retained and the active file still bounded.
    }
  }
}

function boundFileTail(
  path: string,
  maxBytes: number,
  restrict: (path: string) => void,
  hardenedArchives: Set<string>,
): void {
  let metadata;
  try {
    metadata = statSync(path);
    chmodSync(path, 0o600);
    if (!hardenedArchives.has(path)) {
      restrict(path);
      hardenedArchives.add(path);
    }
  } catch { return; }
  if (metadata.size <= maxBytes) return;

  let tail: Buffer;
  try { tail = readTail(path, maxBytes); } catch { return; }

  let descriptor: number | undefined;
  try {
    descriptor = openSync(path, 'r+');
    writeAll(descriptor, tail);
    ftruncateSync(descriptor, tail.length);
    chmodSync(path, 0o600);
  } catch {
    // Cleanup retries on the next interval.
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

function readTail(path: string, maxBytes: number): Buffer {
  const descriptor = openSync(path, 'r');
  try {
    const size = fstatSync(descriptor).size;
    const length = Math.min(size, maxBytes);
    const buffer = Buffer.allocUnsafe(length);
    let offset = 0;
    while (offset < length) {
      const read = readSync(descriptor, buffer, offset, length - offset, size - length + offset);
      if (read <= 0) return buffer.subarray(0, offset);
      offset += read;
    }
    return buffer;
  } finally {
    closeSync(descriptor);
  }
}

function writeAll(descriptor: number, buffer: Buffer): void {
  let offset = 0;
  while (offset < buffer.length) offset += writeSync(descriptor, buffer, offset, buffer.length - offset);
}

function regularFile(path: string): boolean {
  try { return lstatSync(path).isFile(); } catch { return false; }
}

function positiveInteger(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) throw new RangeError(`${label} must be a positive integer.`);
  return value;
}

function nonNegativeInteger(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`${label} must be a non-negative integer.`);
  return value;
}
