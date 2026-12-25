// Run under independent supervision with all competing service and update entry points disabled.
// The three witnesses, active attempt store and recovery signer live outside the Controller account.
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { link, lstat, mkdir, open, readFile, readdir, realpath, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual, promisify } from 'node:util';
import { checkUpdateAccess } from './linux-update-access.mjs';
import { supervisorTasks } from './linux-writer-identity.mjs';
import { checkServiceUid } from './linux-writer-fence.mjs';
import { preserved, recoveryOperation } from './maintenance-rollout.mjs';
import { ownerEvidence } from './owner-restart-evidence.mjs';
import { ownerKeyAtStartup } from '../../packages/agent-controller/dist/local-owner-key.js';
import { updateHistory } from '../../packages/agent-controller/dist/controller-update-history.js';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const digest = value => sha(JSON.stringify(value));
const hash = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const id = value => typeof value === 'string' && /^[A-Za-z0-9_-]{8,128}$/.test(value);
function requireEvidence(ok, reason) { if (!ok) throw new Error(reason); }

export async function kernelBoot() {
  if (process.platform === 'darwin') return (await promisify(execFile)('/usr/sbin/sysctl', ['-n', 'kern.bootsessionuuid'], { timeout: 3000 })).stdout.trim();
  if (process.platform === 'linux') return (await readFile('/proc/sys/kernel/random/boot_id', 'utf8')).trim();
  throw new Error('Unsupported boot measurement');
}

async function absent(path) {
  try { await lstat(path); return false; }
  catch (error) { if (error.code !== 'ENOENT') throw error; return true; }
}
async function regular(path) {
  requireEvidence(await realpath(path) === path && (await lstat(path)).isFile(), 'Unsafe recovery path');
  return readFile(path);
}
const json = async path => JSON.parse((await regular(path)).toString());
async function syncDirectory(path) {
  const dir = await open(path, 'r');
  try { await dir.sync(); } finally { await dir.close(); }
}
async function publish(directory, path, marker, serviceUid, beforeLink) {
  const temp = join(directory, '.' + randomUUID());
  const file = await open(temp, 'wx', 0o600);
  try {
    try {
      await file.writeFile(JSON.stringify(marker));
      if (process.platform === 'linux') {
        await file.chmod(0o400);
        if (process.getuid() !== serviceUid) await file.chown(serviceUid, -1);
      }
      await file.sync();
    } finally { await file.close(); }
    await beforeLink();
    await link(temp, path);
  } finally { await unlink(temp); }
}

function stopped({ writers, serviceUid }, context) {
  const occupied = [];
  requireEvidence(writers && [writers.launcher, writers.controller].every(Number.isSafeInteger)
    && Array.isArray(writers.children) && Array.isArray(writers.groups) && writers.groups.length, 'Missing writer inventory');
  for (const pid of new Set([writers.launcher, writers.controller, ...writers.children, ...writers.groups])) {
    requireEvidence(Number.isSafeInteger(pid) && pid > 1 && pid <= 2147483647, 'Invalid writer identity');
    try { process.kill(pid, 0); } catch (error) { if (error.code === 'ESRCH') continue; throw error; }
    requireEvidence(process.platform === 'linux' && writers.linux !== undefined, 'Old writer is still present');
    occupied.push(pid);
  }
  for (const group of writers.groups) {
    try { process.kill(-group, 0); } catch (error) { if (error.code === 'ESRCH') continue; throw error; }
    throw new Error('Old writer group is still present');
  }
  if (writers.linux !== undefined) return supervisorTasks(writers, serviceUid, context, occupied);
  return [];
}

export function guardWriterInventory(request, context) {
  const reused = stopped(request, context);
  return () => requireEvidence(isDeepStrictEqual(stopped(request, context), reused), 'Writer inventory changed');
}

async function runningService({ live, stateDir, launcher, serviceUid }) {
  requireEvidence(live && ['foreground', '_serve'].includes(live.mode)
    && [live.launcher, live.controller].every(pid => Number.isSafeInteger(pid) && pid > 1), 'Missing live process identities');
  const inspect = async (pid, path) => {
    const { stdout } = await promisify(execFile)('/bin/ps', ['-ww', '-p', String(pid), '-o', 'ppid=', '-o', 'command='], { timeout: 3000 });
    const [, parent, command] = stdout.trim().match(/^(\d+)\s+(.+)$/) ?? [];
    requireEvidence(command === [process.execPath, path, live.mode].join(' '), 'Unexpected service command');
    if (process.platform === 'linux') checkServiceUid(await readFile('/proc/' + pid + '/status', 'utf8'), serviceUid);
    return Number(parent);
  };
  const cli = join(stateDir, 'controller-updates/packages/0.3.66/node_modules/@orchardworks/agent-remote-controller/dist/cli.js');
  await inspect(live.launcher, launcher);
  requireEvidence(await inspect(live.controller, cli) === live.launcher, 'Unexpected Controller parent');
}

function witnessTime(reports, now) {
  const times = ['ownerAuthorized', 'managementAfterRestart', 'recoveryAfterRestart'].map(role => reports[role].at);
  requireEvidence(times.every(at => at <= now && now - at < 120000), 'Expired witnesses');
  return Math.min(...times);
}

async function inspect(request, reports, ports, offline) {
  const context = structuredClone(await ports.active());
  const { serviceUid, stateDir, launcher, launcherDigest, ownerFingerprint, writers, binding, oldConnection } = request;
  requireEvidence(request.stage === 'recover' && request.domain === 'arc-isolated-update-v1'
    && Array.isArray(binding) && binding.length === 8 && id(oldConnection) && hash(launcherDigest) && hash(ownerFingerprint), 'Invalid recovery request');
  const [host, generation, source, original, operation, version, revision, sha256] = binding;
  requireEvidence(typeof host === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(host)
    && Number.isSafeInteger(generation) && generation >= 5 && Array.isArray(source) && source.length === 5 && Array.isArray(original) && original.length === 5
    && [source[4], original[4]].every(t => Number.isSafeInteger(t) && t > 0)
    && source[1] === '0.3.66' && original[1] === '0.3.67' && source[0] === original[0]
    && [source[3], original[3], operation].every(id) && new Set([source[3], original[3], operation]).size === 3
    && [source[2], original[2], revision].every(value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value))
    && new Set([source[2], original[2], revision]).size === 3 && hash(sha256)
    && typeof version === 'string' && /^0\.3\.[1-9][0-9]{1,8}$/.test(version) && Number(version.slice(4)) >= 69,
  'Invalid recovery binding');
  const { plan } = request;
  const [row] = plan.hosts;
  requireEvidence(row.host === digest([host]) && row.generation === generation && row.installation === original[0]
    && row.baselineVersion === source[1] && row.baselineCommit === source[2] && plan.targetCommit === revision
    && plan.targetVersion === version && operation === recoveryOperation(plan, row), 'Unapproved recovery plan');
  const proof = await ownerEvidence(request, reports, ports);
  requireEvidence(!proof.failureReason, proof.failureReason);
  requireEvidence(context.currentBoot === await kernelBoot() && context.startedAt > original[4], 'Wrong boot or attempt');
  const recheck = guardWriterInventory(request, context);
  if (!offline) await runningService(request);
  const root = join(stateDir, 'controller-updates');
  const installation = (await regular(join(stateDir, 'installation-id'))).toString().trim();
  requireEvidence(installation && digest([installation]) === original[0], 'Wrong installation');
  const owner = await ownerKeyAtStartup(stateDir);
  await owner.check();
  const script = await regular(launcher);
  const approved = await readFile(new URL('../controller-launcher.mjs', import.meta.url), 'utf8');
  const normalized = script.toString().replace(/const launcherVersion = "0\.3\.[0-9]+";/,
    'const launcherVersion = /* launcher-version */ undefined;');
  requireEvidence(owner.fingerprint === ownerFingerprint && sha(script) === launcherDigest && normalized === approved,
    'Trust or launcher changed');
  const directory = join(root, 'operations');
  const slot = (installation, operation) => join(directory, digest([installation, operation]) + '.json');
  const packages = join(root, 'packages');
  const info = await json(join(packages, source[1], 'node_modules/@orchardworks/agent-remote-controller/build-info.json'));
  requireEvidence(info.dirty === false && info.revision === source[2] && info.version === source[1]
    && isDeepStrictEqual(await json(join(root, 'current.json')), { version: source[1] })
    && await absent(join(root, 'activation.json')) && await absent(join(root, 'reinstall.json'))
    && !(await readdir(packages)).some(name => [version, original[1]].some(v => name === v || name.startsWith(v + '.'))),
  'Conflicting package or activation');
  const history = updateHistory(stateDir, installation);
  const head = await json(join(root, 'status.json'));
  const prior = await history.lookup(source[3]);
  requireEvidence(head.version === source[1] && head.phase === 'succeeded' && head.operationId === source[3]
    && (!head.activation || head.activation.installationId === installation)
    && prior?.status.updatedAt === head.updatedAt && source[4] < head.updatedAt && head.updatedAt < original[4],
  'Conflicting status');
  for (const path of [slot(undefined, original[3]), slot(undefined, operation), slot(installation, operation)])
    requireEvidence(await absent(path), 'Conflicting operation');
  const marker = { kind: 'isolated-unknown-v1', outcome: 'unknown', binding, oldConnection, writers,
    previousBoot: context.previousBoot, plan: digest(plan), ownerFingerprint, launcherDigest, head: digest(head) };
  const path = slot(installation, original[3]);
  const missing = await absent(directory);
  if (!missing) requireEvidence(await realpath(directory) === directory, 'Unsafe archive directory');
  if (offline && process.platform === 'linux') {
    witnessTime(reports, ports.now());
    requireEvidence(isDeepStrictEqual(context, await ports.active()), 'Changed recovery attempt');
    await checkUpdateAccess(stateDir, serviceUid, missing);
  }
  requireEvidence(isDeepStrictEqual(context, await ports.active()), 'Changed recovery attempt');
  if (offline && await absent(path)) {
    if (missing && process.platform !== 'linux') await mkdir(directory, { mode: 0o700 });
    requireEvidence(await realpath(directory) === directory, 'Unsafe archive directory');
    witnessTime(reports, ports.now());
    await publish(directory, path, marker, serviceUid, async () => {
      requireEvidence(isDeepStrictEqual(context, await ports.active()), 'Changed recovery attempt');
      witnessTime(reports, ports.now());
      recheck();
    });
  }
  requireEvidence(isDeepStrictEqual(await json(path), marker), 'Conflicting isolation record');
  if (process.platform === 'linux') await checkUpdateAccess(stateDir, serviceUid, false, path);
  if (offline) { await syncDirectory(directory); await syncDirectory(root); }
  recheck();
  if (!offline) await runningService(request);
  requireEvidence(isDeepStrictEqual(context, await ports.active()), 'Expired recovery attempt');
  recheck();
  return { context, proof: proof.evidence, seal: digest(marker), recheck };
}

export async function sealLegacyUpdate(request, reports, ports) {
  return (await inspect(structuredClone(request), reports, ports, true)).seal;
}

// The manager independently measures the new launcher and registration, then obtains
// fresh witness reports bound to this exact connection before asking its separate signer.
export async function approveLegacyUpdate(request, reports, ports) {
  request = structuredClone(request);
  const { connection, oldConnection, binding } = request;
  requireEvidence(id(connection) && connection !== oldConnection, 'Unchanged connection');
  const { context, proof, seal, recheck } = await inspect(request, reports, ports, false);
  const row = request.plan.hosts[0];
  const view = await ports.read(row.host);
  const item = value => [value.installation, value.version, value.revision, value.operation.id, value.operation.requestedAt];
  requireEvidence(view.host === row.host && view.installation === row.installation && view.connection === connection
    && view.online === true && view.generation === row.generation && view.phase === 'open' && view.fenced === false
    && !view.isolatedUpdate && !view.approval && !view.refusedUpdate && view.seats.every(seat => seat.held === false)
    && view.revision === row.baselineCommit && view.live.revision === row.baselineCommit && view.live.version === row.baselineVersion
    && isDeepStrictEqual(item(view.completedUpdate), binding[2]) && isDeepStrictEqual(item(view.pendingUpdate), binding[3]),
  'Recovery inventory changed');
  const progress = preserved(row.progress, view.progress);
  const bytes = Buffer.from(JSON.stringify({ request, proof, seal, progress, boot: context.currentBoot }));
  const evidence = sha(bytes);
  requireEvidence(sha(await ports.retain(evidence, bytes)) === evidence && isDeepStrictEqual(context, await ports.active()), 'Missing recovery evidence');
  await runningService(request);
  recheck();
  const at = witnessTime(reports, ports.now());
  const payload = [request.domain, ...binding, connection, evidence, at];
  const signature = await ports.sign(Buffer.from(JSON.stringify(payload)));
  return { operationId: binding[4], evidence, at, signature: signature.toString('base64') };
}
