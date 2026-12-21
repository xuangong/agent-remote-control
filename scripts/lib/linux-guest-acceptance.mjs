// Staged read-only acceptance collector and evaluator for a disposable Linux guest.
// Never registers services, modifies host state, elevates privileges, or triggers reboots.
import { authenticatedGuest } from './linux-guest-proof.mjs';
import { execFile } from 'node:child_process';
import { createHash, createPublicKey } from 'node:crypto';
import { lstat, open, readFile } from 'node:fs/promises';
import { homedir, userInfo } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';

export const SCHEMA_VERSION = 1;
export const REQUIRED_STAGES = Object.freeze(['pre-reboot', 'post-login', 'post-reboot']);
export const ALLOWED_READONLY_COMMANDS = Object.freeze([
  'systemctl --user show-environment',
  'systemctl --user is-system-running',
  'systemctl --user is-enabled',
  'systemctl --user is-active',
  'systemctl --user show',
  'loginctl show-user',
  'loginctl list-sessions',
  'systemd-detect-virt',
]);

const GUEST_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{7,127}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const BOOT_ID_RE = /^[A-Za-z0-9_-]{8,128}$/;

export function validGuestId(value) {
  return typeof value === 'string' && GUEST_ID_RE.test(value);
}

export function unitNameForStateDir(stateDir) {
  const normalized = resolve(stateDir);
  const digest = createHash('sha256').update(normalized).digest('hex').slice(0, 16);
  return `agent-remote-controller-${digest}.service`;
}

export function parseCanonicalOwnerKey(text) {
  if (typeof text !== 'string') return undefined;
  const trimmed = text.replace(/\r?\n$/, '');
  if (!/^[A-Za-z0-9+/]{59}=$/.test(trimmed)) return undefined;
  try {
    const der = Buffer.from(trimmed, 'base64');
    const key = createPublicKey({ key: der, format: 'der', type: 'spki' });
    if (key.asymmetricKeyType !== 'ed25519') return undefined;
    if (key.export({ type: 'spki', format: 'der' }).toString('base64') !== trimmed) return undefined;
    const fingerprint = createHash('sha256').update(der).digest('hex');
    return { spki: trimmed, fingerprint };
  } catch {
    return undefined;
  }
}

export function parseKeyValueLines(stdout) {
  const out = {};
  for (const rawLine of String(stdout ?? '').split(/\r?\n/)) {
    const idx = rawLine.indexOf('=');
    if (idx <= 0) continue;
    out[rawLine.slice(0, idx).trim()] = rawLine.slice(idx + 1).trim();
  }
  return out;
}

export function parseLoginctlSessions(stdout, username) {
  const sessions = [];
  for (const rawLine of String(stdout ?? '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 3) continue;
    const [sessionId, uid, user, seat = '', tty = '', state = ''] = parts;
    if (user !== username) continue;
    sessions.push({ sessionId, uid, user, seat, tty, state });
  }
  return sessions;
}

function defaultRunCommand(binary, args) {
  return new Promise(resolveResult => {
    execFile(binary, args, { timeout: 10000, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      if (error && error.code === 'ENOENT') {
        resolveResult({ code: 127, stdout: '', stderr: `${binary} is not installed.` });
        return;
      }
      const code = typeof error?.code === 'number' ? error.code : error ? 1 : 0;
      resolveResult({ code, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
    });
  });
}

async function inspectOwnerKeyFile(stateDir, ports) {
  const filePath = join(stateDir, 'owner-public-key.spki');
  try {
    const info = await ports.lstat(filePath);
    const mode = info.mode & 0o777;
    const isRegularFile = typeof info.isFile === 'function' ? info.isFile() : Boolean(info.isRegularFile);
    const groupOrWorldWritable = (mode & 0o022) !== 0;
    if (!isRegularFile || info.size > 62 || groupOrWorldWritable) {
      return {
        path: filePath,
        exists: true,
        isRegularFile,
        mode,
        groupOrWorldWritable,
        valid: false,
        fingerprint: null,
        reason: !isRegularFile ? 'not-regular-file' : groupOrWorldWritable ? 'group-or-world-writable' : 'oversized',
      };
    }
    const content = await ports.readOwnerKeyContent(filePath, info);
    const parsed = parseCanonicalOwnerKey(content);
    if (!parsed) {
      return {
        path: filePath,
        exists: true,
        isRegularFile: true,
        mode,
        groupOrWorldWritable: false,
        valid: false,
        fingerprint: null,
        reason: 'malformed-spki',
      };
    }
    return {
      path: filePath,
      exists: true,
      isRegularFile: true,
      mode,
      groupOrWorldWritable: false,
      valid: true,
      fingerprint: parsed.fingerprint,
      reason: null,
    };
  } catch (error) {
    return {
      path: filePath,
      exists: false,
      isRegularFile: false,
      mode: null,
      groupOrWorldWritable: false,
      valid: false,
      fingerprint: null,
      reason: error?.code === 'ENOENT' ? 'missing' : 'unreadable',
    };
  }
}

async function readOwnerKeySecureDefault(filePath, info) {
  const handle = await open(filePath, 'r');
  try {
    const current = await handle.stat();
    if (current.dev !== info.dev || current.ino !== info.ino || current.size !== info.size || current.mode !== info.mode) {
      throw new Error('owner key file changed during read');
    }
    return await handle.readFile('utf8');
  } finally {
    await handle.close();
  }
}

async function inspectUnitFile(unitPath, stateDir, ports) {
  try {
    const info = await ports.lstat(unitPath);
    const isRegularFile = typeof info.isFile === 'function' ? info.isFile() : Boolean(info.isRegularFile);
    const text = isRegularFile ? await ports.readFile(unitPath, 'utf8') : '';
    const hasSupervisorEnv = text.includes('AGENT_HOST_SUPERVISOR=systemd');
    const hasStateDirEnv = text.includes(`AGENT_HOST_STATE_DIR=${stateDir}`);
    const hasWantedByDefault = /^\s*WantedBy=default\.target\s*$/m.test(text);
    return {
      path: unitPath,
      exists: true,
      isRegularFile,
      mode: info.mode & 0o777,
      hasSupervisorEnv,
      hasStateDirEnv,
      hasWantedByDefault,
    };
  } catch {
    return {
      path: unitPath,
      exists: false,
      isRegularFile: false,
      mode: null,
      hasSupervisorEnv: false,
      hasStateDirEnv: false,
      hasWantedByDefault: false,
    };
  }
}

async function inspectJsonFile(filePath, ports) {
  try {
    const info = await ports.lstat(filePath);
    const isRegularFile = typeof info.isFile === 'function' ? info.isFile() : Boolean(info.isRegularFile);
    const mode = info.mode & 0o777;
    const raw = isRegularFile ? await ports.readFile(filePath, 'utf8') : '';
    const data = isRegularFile ? JSON.parse(raw) : null;
    return { path: filePath, exists: true, isRegularFile, mode, data };
  } catch {
    return { path: filePath, exists: false, isRegularFile: false, mode: null, data: null };
  }
}

export async function collectStageSnapshot(options, injectedPorts = {}) {
  const platform = injectedPorts.platform ?? process.platform;
  if (platform !== 'linux') {
    throw new Error(`Linux disposable guest acceptance requires Linux (received ${platform}).`);
  }
  const { stage, guestId } = options ?? {};
  if (!REQUIRED_STAGES.includes(stage)) {
    throw new Error(`Unsupported stage "${stage}". Expected one of: ${REQUIRED_STAGES.join(', ')}.`);
  }
  if (!validGuestId(guestId)) {
    throw new Error('Explicit authorized disposable guest id (--guest / ARC_DISPOSABLE_LINUX_GUEST_ID, 8-128 safe chars) is required.');
  }

  const ports = {
    run: injectedPorts.run ?? defaultRunCommand,
    readFile: injectedPorts.readFile ?? readFile,
    lstat: injectedPorts.lstat ?? lstat,
    readOwnerKeyContent: injectedPorts.readOwnerKeyContent ?? (injectedPorts.readFile
      ? (filePath => injectedPorts.readFile(filePath, 'utf8'))
      : readOwnerKeySecureDefault),
    now: injectedPorts.now ?? (() => Date.now()),
    home: injectedPorts.home ?? homedir(),
    username: injectedPorts.username ?? userInfo().username,
    configHome: injectedPorts.configHome ?? process.env.XDG_CONFIG_HOME,
  };

  if (!options.stateDir || !isAbsolute(options.stateDir)) throw Error('Provide an explicit absolute disposable --state-dir.');
  const stateDir = resolve(options.stateDir);
  const configHome = ports.configHome && isAbsolute(ports.configHome) ? ports.configHome : join(ports.home, '.config');
  const unitName = options.unitName || unitNameForStateDir(stateDir);
  if (!/^[A-Za-z0-9][A-Za-z0-9@_.-]*\.service$/.test(unitName)) throw Error('Invalid unit name.');
  const unitPath = join(configHome, 'systemd', 'user', unitName);

  const isSynthetic = Boolean(options.synthetic) || arguments.length > 1;
  if (!isSynthetic && !/^[a-f0-9]{64}$/.test(options.runId ?? '')) throw Error('A provisioned --run identifier is required.');
  const virtResult = await ports.run('systemd-detect-virt', []);
  const vm = await ports.run('systemd-detect-virt', ['--vm']);
  if (virtResult.code !== 0 || vm.code !== 0 || vm.stdout.trim() !== virtResult.stdout.trim()
      || !vm.stdout.trim() || vm.stdout.trim() === 'none') throw Error('A dedicated Linux VM is required.');
  const bootIdRaw = await ports.readFile('/proc/sys/kernel/random/boot_id', 'utf8').catch(() => '');
  const bootId = bootIdRaw.trim();
  const showEnvResult = await ports.run('systemctl', ['--user', 'show-environment']);
  const managerRunningResult = await ports.run('systemctl', ['--user', 'is-system-running']);
  const isEnabledResult = await ports.run('systemctl', ['--user', 'is-enabled', unitName]);
  const isActiveResult = await ports.run('systemctl', ['--user', 'is-active', unitName]);
  const showUnitResult = await ports.run('systemctl', [
    '--user', 'show', unitName,
    '--property=LoadState,ActiveState,SubState,UnitFileState,MainPID,ExecMainStartTimestampMonotonic',
  ]);
  const showUserResult = await ports.run('loginctl', [
    'show-user', ports.username,
    '--property=Name,Linger,State,Display,Sessions',
  ]);
  const listSessionsResult = await ports.run('loginctl', ['list-sessions', '--no-legend', '--no-pager']);

  const unitProps = parseKeyValueLines(showUnitResult.stdout);
  const userProps = parseKeyValueLines(showUserResult.stdout);
  const parsedSessions = parseLoginctlSessions(listSessionsResult.stdout, ports.username);
  const mainPid = Number.parseInt(unitProps.MainPID ?? '0', 10);

  const unitFile = await inspectUnitFile(unitPath, stateDir, ports);
  const ownerKey = await inspectOwnerKeyFile(stateDir, ports);
  const autostartFile = await inspectJsonFile(join(stateDir, 'autostart.json'), ports);
  const daemonFile = await inspectJsonFile(join(stateDir, 'daemon.json'), ports);


  return {
    schemaVersion: SCHEMA_VERSION,
    stage,
    capturedAt: ports.now(),
    executionMode: isSynthetic ? 'synthetic-simulation' : 'disposable-guest-readonly',
    runId: options.runId,
    guestId,
    user: ports.username,
    stateDir,
    unitName,
    bootId,
    virt: {
      detected: virtResult.stdout.trim() || 'none',
      exitCode: virtResult.code,
    },
    systemdUser: {
      showEnvironmentOk: showEnvResult.code === 0,
      managerState: managerRunningResult.stdout.trim() || 'unknown',
      isEnabled: isEnabledResult.stdout.trim() || 'unknown',
      isEnabledExitCode: isEnabledResult.code,
      isActive: isActiveResult.stdout.trim() || 'unknown',
      isActiveExitCode: isActiveResult.code,
      loadState: unitProps.LoadState ?? 'unknown',
      activeState: unitProps.ActiveState ?? 'unknown',
      subState: unitProps.SubState ?? 'unknown',
      unitFileState: unitProps.UnitFileState ?? 'unknown',
      mainPid: Number.isFinite(mainPid) ? mainPid : 0,
    },
    linger: {
      queryOk: showUserResult.code === 0,
      enabled: userProps.Linger === 'yes',
      rawValue: userProps.Linger ?? 'unknown',
    },
    login: {
      queryOk: showUserResult.code === 0 && listSessionsResult.code === 0,
      userState: userProps.State ?? 'unknown',
      sessionsProperty: userProps.Sessions ?? '',
      sessions: parsedSessions,
    },
    unit: unitFile,
    autostart: {
      exists: autostartFile.exists,
      mode: autostartFile.mode,
      enabled: autostartFile.data?.enabled === true,
    },
    ownerKey,
    daemon: {
      exists: daemonFile.exists,
      isRegularFile: daemonFile.isRegularFile,
      mode: daemonFile.mode,
      pid: typeof daemonFile.data?.pid === 'number' ? daemonFile.data.pid : null,
      socket: typeof daemonFile.data?.socket === 'string' ? daemonFile.data.socket : null,
    },
  };
}

function checkStageCommon(snapshot, stageName, reasons) {
  const prefix = `${stageName}:`;
  if (!snapshot || typeof snapshot !== 'object') {
    reasons.push(`${prefix}missing-snapshot`);
    return;
  }
  if (snapshot.schemaVersion !== SCHEMA_VERSION) reasons.push(`${prefix}invalid-schema-version`);
  if (snapshot.stage !== stageName) reasons.push(`${prefix}stage-mismatch`);
  if (!validGuestId(snapshot.guestId)) reasons.push(`${prefix}missing-authorized-guest-id`);
  if (!BOOT_ID_RE.test(snapshot.bootId ?? '')) reasons.push(`${prefix}missing-boot-id`);
  if (!Number.isSafeInteger(snapshot.capturedAt) || snapshot.capturedAt <= 0) reasons.push(`${prefix}invalid-timestamp`);

  if (snapshot.virt?.exitCode !== 0 || !snapshot.virt.detected || snapshot.virt.detected === 'none')
    reasons.push(`${prefix}missing-vm-observation`);
  const su = snapshot.systemdUser;
  if (!su?.showEnvironmentOk) reasons.push(`${prefix}systemd-user-unavailable`);
  if (!['running', 'degraded'].includes(su?.managerState)) reasons.push(`${prefix}systemd-manager-not-running`);
  if (su?.isEnabled !== 'enabled' || su?.isEnabledExitCode !== 0) reasons.push(`${prefix}service-not-enabled`);
  if (su?.isActive !== 'active' || su?.isActiveExitCode !== 0) reasons.push(`${prefix}service-not-active`);
  if (su?.loadState !== 'loaded' || su?.activeState !== 'active') reasons.push(`${prefix}service-not-loaded-active`);
  if (!Number.isSafeInteger(su?.mainPid) || su.mainPid <= 0) reasons.push(`${prefix}missing-main-pid`);

  if (!snapshot.unit?.exists || !snapshot.unit?.isRegularFile) reasons.push(`${prefix}missing-unit-file`);
  if (!snapshot.unit?.hasSupervisorEnv) reasons.push(`${prefix}unit-missing-supervisor-env`);
  if (!snapshot.unit?.hasStateDirEnv) reasons.push(`${prefix}unit-missing-state-dir-env`);
  if (!snapshot.unit?.hasWantedByDefault) reasons.push(`${prefix}unit-missing-wanted-by`);
  if (!snapshot.autostart?.exists || snapshot.autostart?.enabled !== true) reasons.push(`${prefix}autostart-disabled`);

  if (!snapshot.ownerKey?.exists || !snapshot.ownerKey?.isRegularFile) reasons.push(`${prefix}missing-owner-key`);
  if (snapshot.ownerKey?.groupOrWorldWritable) reasons.push(`${prefix}owner-key-writable-by-group-or-other`);
  if (!snapshot.ownerKey?.valid || !SHA256_RE.test(snapshot.ownerKey?.fingerprint ?? '')) {
    reasons.push(`${prefix}invalid-owner-key`);
  }

  if (!snapshot.daemon?.exists || !snapshot.daemon?.isRegularFile) reasons.push(`${prefix}missing-daemon-json`);
  if (snapshot.daemon?.mode !== 0o600) {
    reasons.push(`${prefix}daemon-json-not-0600`);
  }
  if (snapshot.daemon?.pid !== su?.mainPid) reasons.push(`${prefix}daemon-pid-mismatch`);
}

export function evaluateAcceptance(snapshots, options = {}) {
  const reasons = [];
  const pre = snapshots?.['pre-reboot'];
  const postLogin = snapshots?.['post-login'];
  const postReboot = snapshots?.['post-reboot'];

  for (const [name, snap] of [
    ['pre-reboot', pre],
    ['post-login', postLogin],
    ['post-reboot', postReboot],
  ]) {
    checkStageCommon(snap, name, reasons);
  }

  const allPresent = Boolean(pre && postLogin && postReboot);
  if (allPresent) {
    for (const field of ['guestId', 'user', 'stateDir', 'unitName']) {
      if (pre[field] !== postLogin[field] || pre[field] !== postReboot[field]) {
        reasons.push(`cross-stage-${field}-mismatch`);
      }
    }

    // Linger must be verified enabled before and after reboot.
    if (!pre.linger?.queryOk || !pre.linger?.enabled) reasons.push('pre-reboot:linger-not-enabled');
    if (!postReboot.linger?.queryOk || !postReboot.linger?.enabled) reasons.push('post-reboot:linger-not-enabled');

    // Login stage must observe an active login session for the user.
    const hasLoginSession = Boolean(
      postLogin.login?.queryOk &&
      postLogin.login?.userState === 'active' &&
      ((Array.isArray(postLogin.login?.sessions) && postLogin.login.sessions.length > 0) ||
        Boolean(String(postLogin.login?.sessionsProperty ?? '').trim())),
    );
    if (!hasLoginSession) reasons.push('post-login:missing-active-login-session');

    // Cross-boot persistence requires a distinct boot_id and monotonic capture order.
    if (pre.bootId === postReboot.bootId) reasons.push('post-reboot:boot-id-unchanged');
    if (postReboot.capturedAt <= pre.capturedAt) reasons.push('post-reboot:non-monotonic-timestamp');
    if (postLogin.bootId !== pre.bootId) reasons.push('post-login:boot-id-changed');
    if (postLogin.capturedAt >= postReboot.capturedAt || postLogin.capturedAt <= pre.capturedAt) reasons.push('post-login:non-monotonic-timestamp');

    // Owner key fingerprint must persist across login and reboot (and match expectedSha256 if given).
    const expectedSha = options.expectedSha256 ? String(options.expectedSha256).toLowerCase() : null;
    if (!expectedSha || !SHA256_RE.test(expectedSha)) {
      reasons.push('invalid-expected-sha256');
    }
    const baseFp = expectedSha ?? pre.ownerKey?.fingerprint;
    if (baseFp) {
      if (pre.ownerKey?.fingerprint !== baseFp) reasons.push('pre-reboot:owner-key-fingerprint-mismatch');
      if (postLogin.ownerKey?.fingerprint !== baseFp) reasons.push('post-login:owner-key-fingerprint-mismatch');
      if (postReboot.ownerKey?.fingerprint !== baseFp) reasons.push('post-reboot:owner-key-fingerprint-mismatch');
    }
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    passed: false,
    releaseAuthorized: false,
    criteriaSatisfied: reasons.length === 0,
    realAcceptanceExecuted: false,
    evidenceStatus: 'not-run-real-guest',
    reasons,
    summary: allPresent
      ? {
          guestId: pre.guestId,
          user: pre.user,
          stateDir: pre.stateDir,
          unitName: pre.unitName,
          preRebootBootId: pre.bootId,
          postRebootBootId: postReboot.bootId,
          ownerKeyFingerprint: postReboot.ownerKey?.fingerprint ?? null,
        }
      : null,
  };
}

// Snapshot-only callers can assess criteria but cannot promote measurements to authenticated acceptance.
export async function verifyGuestAcceptance(snapshots, options = {}) {
  const result = evaluateAcceptance(snapshots, options);
  if (!result.criteriaSatisfied) return result;
  if (!await authenticatedGuest(snapshots, options.expectedSha256, options.proof)) {
    result.reasons.push('independent-attestation-required');
    return result;
  }
  return { ...result, passed: true, realAcceptanceExecuted: true, evidenceStatus: 'real-guest-verified' };
}
