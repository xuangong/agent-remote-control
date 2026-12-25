import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { access, mkdir, mkdtemp, readFile, readdir, rename, writeFile, rm, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OWNER_KEY_REQUIRED, type ControllerUpdateRefusal, isControllerRelease, PROTOCOL_VERSION, type DeviceOperation, type DeviceUpdate, compareControllerVersions, releaseCoversHost, type ControllerIdentity, type ControllerRelease, type ControllerUpdateStatus } from '@orchardworks/agent-remote-protocol';
import { controllerAssetUrl, controllerReleases, describedFetch, networkFailure } from '@orchardworks/agent-relay-core';
import { publicStatus, updateHistory, type Activation } from './controller-update-history.js';
import { installWindowsBundle } from './controller-update-windows.js';
import { publishControllerPackage } from './controller-package.js';
const exec = promisify(execFile);
export class UpdateRefused extends Error {
  readonly receipt: ControllerUpdateRefusal;
  constructor(operationId: string, version: string, cause: unknown) {
    super(cause instanceof Error ? cause.message : OWNER_KEY_REQUIRED, { cause });
    this.receipt = { code: 'owner_key_required', dispatched: false, operationId, version, error: OWNER_KEY_REQUIRED };
  }
  response() { return { status: 409, body: JSON.stringify(this.receipt) }; }
}
export async function controllerIdentity(moduleUrl: string): Promise<ControllerIdentity | undefined> {
  try {
    const info = JSON.parse(await readFile(join(dirname(fileURLToPath(moduleUrl)), '../build-info.json'), 'utf8'));
    if (!info.version || !/^[a-f0-9]{40}$/.test(info.revision)) return undefined;
    return { version: info.version, revision: info.revision, platform: process.platform, arch: process.arch,
      nodeMajor: Number(process.versions.node.split('.')[0]), remoteUpdate: !info.dirty && process.env.AGENT_HOST_MANAGED_UPDATES === '1' && !!process.send };
  } catch { return undefined; }
}
/** Resolve npm from the Node installation, including distribution-managed Linux layouts. */
export async function controllerNpm(nodePath = process.execPath): Promise<string> {
  const bin = dirname(nodePath);
  const candidates = [join(bin, 'node_modules/npm/bin/npm-cli.js'),
    resolve(bin, '../lib/node_modules/npm/bin/npm-cli.js'),
    resolve(bin, '../share/nodejs/npm/bin/npm-cli.js'),
    resolve(bin, '../share/npm/bin/npm-cli.js')];
  for (const path of candidates) {
    try { await access(path); return path; } catch (error) {
      if (!['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
    }
  }
  if (nodePath === process.execPath) {
    for (const directory of (process.env.PATH ?? '').split(process.platform === 'win32' ? ';' : ':').filter(Boolean)) {
      try { const path = await realpath(join(directory, 'npm')); if (path.endsWith('/bin/npm-cli.js')) return path; } catch { /* Continue through PATH. */ }
    }
  }
  throw new Error('npm is unavailable in this Node installation. Install npm before updating this Controller.');
}
/**
 * The Claude provider always runs the Claude Code installed on this computer, never the copy the Claude SDK
 * installs as a platform package, which is several hundred megabytes per release.
 */
export async function removeUnusedClaudeRuntime(nodeModules: string): Promise<void> {
  const scope = join(nodeModules, '@anthropic-ai');
  let names: string[];
  try { names = await readdir(scope); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
  for (const name of names) if (/^claude-agent-sdk-[a-z0-9-]+$/.test(name)) await rm(join(scope, name), { recursive: true, force: true });
}
/** The steps of installing a release; a failure names its step so the Host shows where the update stopped. */
export type ControllerUpdateStep = 'download' | 'checksum' | 'install' | 'identity check' | 'start check' | 'publish';
/** Room for the step name and the tail of a tool's output in the persisted status message. */
const FAILURE_MESSAGE_LIMIT = 900;
export class ControllerUpdateStepError extends Error {
  constructor(readonly step: ControllerUpdateStep, detail: string, options?: { cause?: unknown }) {
    const prefix = `Controller update failed at ${step}: `;
    const room = FAILURE_MESSAGE_LIMIT - prefix.length;
    // Keep the process exit reason above verbose tool output and the diagnostic at its end.
    const firstLine = detail.indexOf('\n') + 1;
    const reason = firstLine <= room / 2 ? detail.slice(0, firstLine) : '';
    super(prefix + (detail.length > room ? reason + '…' + detail.slice(-(room - reason.length - 1)) : detail), options);
    this.name = 'ControllerUpdateStepError';
  }
}
/** What a failed child process said: why it stopped, then the last lines it printed (npm's own error, a stack trace). */
export function commandFailure(error: unknown, timeoutMs: number): string {
  const failure = error as { killed?: boolean; signal?: string | null; code?: unknown; stderr?: unknown; stdout?: unknown; message?: string };
  const text = (value: unknown) => (typeof value === 'string' ? value : Buffer.isBuffer(value) ? value.toString('utf8') : '').trim();
  const output = text(failure.stderr) || text(failure.stdout);
  // Stack frames and Node's version banner say nothing about the cause; the lines before them do.
  const tail = output.split(/\r?\n/).map(line => line.trimEnd()).filter(line => line && !/^\s+at /.test(line) && !/^Node\.js v\d/.test(line)).slice(-8).join('\n');
  const reason = failure.killed ? `timed out after ${Math.round(timeoutMs / 1000)} s`
    : typeof failure.code === 'number' ? `exit code ${failure.code}`
    : failure.signal ? `stopped by ${failure.signal}`
    : typeof failure.code === 'string' ? `${failure.code}: ${failure.message ?? ''}`.trim()
    : failure.message ?? String(error);
  return tail ? `${reason}\n${tail}` : reason;
}
async function step<T>(name: ControllerUpdateStep, work: () => Promise<T>): Promise<T> {
  try { return await work(); } catch (error) {
    if (error instanceof ControllerUpdateStepError) throw error;
    throw new ControllerUpdateStepError(name, error instanceof Error ? error.message : String(error), { cause: error });
  }
}
async function run(step: ControllerUpdateStep, args: string[], timeout: number): Promise<void> {
  try { await exec(process.execPath, args, { timeout, maxBuffer: 4 * 1024 * 1024, windowsHide: true }); }
  catch (error) { throw new ControllerUpdateStepError(step, commandFailure(error, timeout), { cause: error }); }
}
export async function installControllerRelease(stateDir: string, release: ControllerRelease, fetcher: typeof fetch = fetch, clean = false, platform = process.platform): Promise<void> {
  const root = join(stateDir, 'controller-updates/packages'); await mkdir(root, { recursive: true, mode: 0o700 });
  const target = join(root, release.version + (clean ? '.reinstall' : ''));
  if (clean) await rm(target, { recursive: true, force: true });
  try {
    const info = JSON.parse(await readFile(join(target, 'node_modules/@orchardworks/agent-remote-controller/build-info.json'), 'utf8'));
    if (info.revision === release.revision && info.version === release.version && info.dirty === false) return;
    throw new Error('An existing update directory does not match this release.');
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  const stage = await mkdtemp(join(root, `${release.version}.staging-`));
  try {
    const bytes = await step('download', async () => {
      const url = controllerAssetUrl(release.version, release.asset);
      const response = await describedFetch(fetcher)(url, { signal: AbortSignal.timeout(120000) });
      if (!response.ok || !response.body) throw new Error(`HTTP ${response.status} from ${url}. The running version is unchanged.`);
      const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let size = 0;
      const next = async () => { try { return await reader.read(); } catch (error) { throw new Error(`The download of ${url} stopped: ${networkFailure(error)}. The running version is unchanged.`, { cause: error }); } };
      try { while (true) { const part = await next(); if (part.done) break;
        size += part.value.byteLength; if (size > 128 * 1024 * 1024) { await reader.cancel(); throw new Error('Controller package exceeds the download limit.'); }
        chunks.push(part.value);
      } } finally { reader.releaseLock(); }
      return Buffer.concat(chunks);
    });
    if (createHash('sha256').update(bytes).digest('hex') !== release.sha256) throw new ControllerUpdateStepError('checksum', 'Controller package checksum verification failed.');
    const direct = platform === 'win32' && await step('install', () => installWindowsBundle(stage, bytes, release.version));
    const archive = join(stage, release.asset);
    if (!direct) {
      await writeFile(archive, bytes, { mode: 0o600 });
      const npm = await step('install', () => controllerNpm());
      await run('install', [npm, 'install', '--prefix', stage, '--offline', '--no-update-notifier', '--ignore-scripts', '--no-audit', '--no-fund', '--no-package-lock', archive], 240000);
    }
    await step('install', () => removeUnusedClaudeRuntime(join(stage, 'node_modules')));
    const packageRoot = join(stage, 'node_modules/@orchardworks/agent-remote-controller');
    await step('identity check', async () => {
      const info = JSON.parse(await readFile(join(packageRoot, 'build-info.json'), 'utf8'));
      if (info.version !== release.version || info.revision !== release.revision || info.dirty !== false) throw new Error('Installed Controller identity does not match the release.');
    });
    await run('start check', [join(packageRoot, 'dist/cli.js'), '--version'], 15000);
    await step('publish', async () => { if (!direct) await rm(archive); await publishControllerPackage(stage, target); });
  } catch (error) {
    // Preserve the installation error if a lingering Windows handle also prevents cleanup.
    try { await rm(stage, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* A retry uses a fresh staging directory. */ }
    throw error;
  }
}
const releaseDirectory = /^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$/;
/**
 * Each installed release holds several hundred megabytes of native runtimes. Once the launcher has committed the
 * running release, keep it, any newer installation, and the newest older release; remove the older ones.
 */
export async function pruneControllerPackages(stateDir: string, runningVersion: string): Promise<string[]> {
  const updates = join(stateDir, 'controller-updates');
  const read = async (name: string) => {
    try { return JSON.parse(await readFile(join(updates, name), 'utf8')) as { version?: unknown; phase?: unknown }; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
  };
  if ((await read('current.json'))?.version !== runningVersion || await read('reinstall.json')) return [];
  if (['downloading', 'waiting', 'restarting'].includes((await read('status.json'))?.phase as string)) return [];
  const older = (await readdir(join(updates, 'packages'))).filter(name => releaseDirectory.test(name) && compareControllerVersions(name, runningVersion) < 0)
    .sort(compareControllerVersions);
  const removed: string[] = [];
  for (const version of older.slice(0, -1)) {
    try { await rm(join(updates, 'packages', version), { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); removed.push(version); }
    catch { /* A locked file keeps that release until the next start. */ }
  }
  return removed;
}
/**
 * The service runs the launcher from the first installed package, and updates never replace that package. Once the
 * launcher has committed the running release, put this release's launcher in its place after it proves it can read
 * this installation. The running launcher keeps its code until the service next restarts; the replaced file stays
 * beside it as launcher.js.previous.
 */
export async function refreshInstalledLauncher(options: { stateDir: string; runningVersion: string; installed: string | undefined; release: string;
  check?: (launcher: string) => Promise<string> }): Promise<'current' | 'replaced' | 'skipped'> {
  const { installed, release } = options;
  if (!installed || !isAbsolute(installed) || basename(installed) !== 'launcher.js' || resolve(installed) === resolve(release)) return 'skipped';
  try {
    const saved = JSON.parse(await readFile(join(options.stateDir, 'controller-updates/current.json'), 'utf8')) as { version?: unknown };
    if (saved.version !== options.runningVersion) return 'skipped';
    await access(join(dirname(installed), 'cli.js'));
  } catch { return 'skipped'; }
  const [current, next] = await Promise.all([readFile(installed), readFile(release)]);
  if (current.equals(next)) return 'current';
  const check = options.check ?? (async (launcher: string) => (await exec(process.execPath, [launcher, '_launcher-check'],
    { env: { ...process.env, AGENT_HOST_STATE_DIR: options.stateDir }, timeout: 15000, maxBuffer: 65536, windowsHide: true })).stdout);
  const output = (await check(release)).trim().split('\n').at(-1) ?? '';
  if ((JSON.parse(output) as { ok?: unknown }).ok !== true) throw new Error('The release launcher could not read this installation.');
  await writeFile(installed + '.previous', current, { mode: 0o755 });
  await writeFile(installed + '.next', next, { mode: 0o755 });
  await rename(installed + '.next', installed);
  return 'replaced';
}
/** The wait after a first failed attempt; it doubles with each further failure of the same version, up to an hour. */
export const RETRY_BASE_MS = 60_000;
const RETRY_MAX_MS = 60 * 60_000;
class ActivationRejected extends Error {}
export function createControllerUpdater(options: {
  installationId?: string;
  stateDir: string; identity: ControllerIdentity; checkOwnerKey?(op?: DeviceOperation): Promise<void>; release?: (version: string) => Promise<ControllerRelease>;
  install?: (release: ControllerRelease, clean?: boolean) => Promise<void>; beginRestart(): boolean; cancelRestart?(): void; restart(version: string, clean: boolean, operationId: string): void | Promise<void>;
  now?: () => number;
}) {
  const now = options.now ?? Date.now;
  const installationId = options.installationId ?? '';
  const history = updateHistory(options.stateDir, installationId);
  let activation: Activation | undefined;
  // An old launcher may finish the transition this candidate witnessed. This only
  // affects live status, never installation ownership or operation receipts.
  let observedLegacy: ControllerUpdateStatus | undefined;
  let status: ControllerUpdateStatus = { phase: 'idle', updatedAt: now() };
  let initialized: Promise<void> | undefined, work: Promise<void> | undefined, closed = false, accepting = false;
  async function init() { return initialized ??= (async () => {
    const saved = await history.current();
    if (!saved) return;
    activation = saved.activation;
    status = publicStatus(saved);
    if (!activation && status.phase === 'restarting' && status.version === options.identity.version) observedLegacy = status;
    if (status.phase === 'waiting' || status.phase === 'downloading') await save({ ...status, phase: 'failed', message: 'The previous update was interrupted. Retry to continue.' });
  })(); }
  async function refreshLauncherResult() {
    if (status.phase !== 'restarting' || work || accepting) return;
    const entry = await history.current(observedLegacy);
    if (!entry) return;
    const saved = publicStatus(entry);
    if (status.phase === 'restarting' && !work && !accepting && saved.operationId === status.operationId
      && saved.version === status.version && ['succeeded', 'failed'].includes(saved.phase)) status = saved;
  }
  async function save(value: ControllerUpdateStatus, rejected = false) {
    const next = { ...value, updatedAt: now() };
    await history.save(next, activation, rejected);
    status = next;
  }
  async function activate(intent: Activation, op?: DeviceOperation) {
    await options.checkOwnerKey?.(op);
    if (closed) return;
    if (!options.beginRestart()) throw new Error('Controller is already stopping. Retry the update after it reconnects.');
    try {
      intent.dispatched = true;
      await save({ ...status, phase: 'restarting', message: undefined });
      await options.restart(status.version!, intent.clean, status.operationId!);
    } catch (error) {
      if (error instanceof ActivationRejected) intent.dispatched = false;
      options.cancelRestart?.();
      throw error;
    }
  }
  async function fail(error: unknown, previous: ControllerUpdateStatus) {
    if (activation?.dispatched && status.operationId) {
      const receipt = await history.lookup(status.operationId).catch(() => undefined);
      if (receipt?.outcome === 'applied') { status = receipt.status; return; }
    }
    // Each failure of the same version doubles the wait before the next attempt, so no caller can keep a Host reinstalling.
    const failures = (previous.phase === 'failed' && previous.version === status.version ? previous.failures ?? 0 : 0) + 1;
    const retryAfter = now() + Math.min(RETRY_BASE_MS * 2 ** (failures - 1), RETRY_MAX_MS);
    try { await save({ ...status, phase: 'failed', message: error instanceof Error ? error.message.slice(0, 1000) : 'Controller update failed.', failures, retryAfter }, error instanceof ActivationRejected); }
    catch { status = { ...status, phase: 'failed', message: 'Controller update failed and its status could not be saved. Check the Controller state directory before retrying.', failures, retryAfter, updatedAt: now() }; }
  }
  return {
    async operation(operationId: string) {
      const found = await history.lookup(operationId).catch(() => undefined);
      return found ? { outcome: found.outcome, version: found.version, clean: found.clean } : { outcome: 'unknown' as const };
    },
    async status() {
      await init();
      if (status.phase !== 'failed') {
        const saved = await history.current(observedLegacy).catch(() => undefined);
        if (saved) return publicStatus(saved);
      }
      return { ...status };
    },
    async request(version: string, operationId: string, clean = false, trust?: { operation: DeviceOperation & { action: DeviceUpdate }; authorizeRestart(): Promise<boolean> }) {
      await init(); await refreshLauncherResult();
      if (!options.identity.remoteUpdate) throw new Error('Install the release launcher locally before using remote updates.');
      if (!/^[A-Za-z0-9_-]{8,128}$/.test(operationId)) throw new Error('Invalid Controller update operation.');
      function checkTarget(priorVersion?: string, priorClean?: boolean) {
        if (version !== priorVersion || (priorClean !== undefined && clean !== priorClean)) throw new Error('Controller update operation has a different target.');
      }
      if (accepting || work || ['waiting', 'restarting'].includes(status.phase)) {
        if (status.operationId === operationId) {
          checkTarget(status.version, activation?.clean);
          return { ...status };
        }
        throw new Error('Another Controller update is already pending.');
      }
      accepting = true;
      const previous = { ...status };
      const intent = { installationId, clean, dispatched: false };
      try {
        const prior = await history.lookup(operationId);
        if (prior) {
          checkTarget(prior.version, prior.clean);
          if (prior.outcome === 'applied') return prior.status;
          if (prior.outcome === 'unknown') throw new Error('Controller activation outcome is unknown. Check the installation before retrying.');
        }
        if (status.phase === 'failed' && status.version === version && (status.retryAfter ?? 0) > now()) return { ...status };
        if (compareControllerVersions(version, options.identity.version) < (clean ? 0 : 1)) throw new Error('Only a newer Controller version can be installed.');
        try { await options.checkOwnerKey?.(trust?.operation); }
        catch (error) {
          // Never certify an earlier attempt or the key check after installation.
          if (prior) throw error;
          throw new UpdateRefused(operationId, version, error);
        }
        if (closed) throw new Error('Controller is stopping.');
        await history.preserve();
        activation = intent;
        await save({ phase: 'downloading', version, operationId, updatedAt: now() });
      } finally { accepting = false; }
      work = (async () => {
        const release = await (options.release ?? controllerReleases.version)(version);
        if (trust && (clean || !isControllerRelease(release) || release.protocolVersion !== PROTOCOL_VERSION ||
          trust.operation.action.operationId !== operationId || trust.operation.action.version !== version || trust.operation.action.revision !== release.revision ||
          trust.operation.action.sha256 !== release.sha256)) throw new Error('The approved Controller release changed.');
        if (release.version !== version) throw new Error('Controller release does not match the requested version.');
        if (!releaseCoversHost(release, options.identity)) throw new Error('This release does not support this Host platform or Node version.');
        await (options.install ?? ((r, reinstall) => installControllerRelease(options.stateDir, r, fetch, reinstall)))(release, ...(clean ? [true] as const : []));
        if (closed) return;
        if (trust && !await trust.authorizeRestart()) throw new Error('Update authorization expired or was revoked before restart.');
        await activate(intent, trust?.operation);
      })().catch(error => fail(error, previous)).finally(() => { work = undefined; });
      return { ...status };
    },
    async close() { closed = true; await work; },
  };
}

/** Let the supervisor acknowledge activation before keeping admission closed. */
export async function requestLauncherRestart(version: string, clean: boolean, operationId: string): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 250));
  await new Promise<void>((resolve, reject) => {
    if (process.env.AGENT_HOST_UPDATE_OPERATION !== '1') return reject(new ActivationRejected('Restart with an operation-aware Controller launcher before updating.'));
    if (!process.send || !process.connected) return reject(new ActivationRejected('Controller launcher is disconnected.'));
    const finish = (error?: Error) => { clearTimeout(timer); process.off('message', message); process.off('disconnect', disconnected); error ? reject(error) : resolve(); };
    const message = (value: unknown) => {
      const reply = value as { type?: string; version?: string; operationId?: string } | null;
      if (reply?.version !== version || reply.operationId !== operationId) return;
      if (reply.type === 'controller-update-accepted') finish();
      if (reply.type === 'controller-update-rejected') finish(new ActivationRejected('Controller launcher could not activate the installed release.'));
    };
    const disconnected = () => finish(new Error('Controller launcher disconnected before accepting the update.'));
    const timer = setTimeout(() => finish(new Error('Controller launcher did not acknowledge the update.')), 10000);
    process.on('message', message); process.once('disconnect', disconnected);
    process.send({ type: 'controller-update', version, operationId, ...(clean ? { clean: true } : {}) }, error => { if (error) finish(error); });
  });
}
