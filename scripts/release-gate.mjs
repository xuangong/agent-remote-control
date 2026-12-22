// pnpm gate:release [--base <ref>] [--plan] [--full] [--from <tier>] [--only <tier>,...] [--browsers all|chromium|webkit] [--workers <tier>=N,...]
//   [--serial] [--max-parallel N] [--reserve-gib N] [--max-cores N]:
// the release gate, scoped by what changed since the commit production runs (default base: the newest relay-deployed-* tag, falling back
// to the newest controller-v* tag). It prints the plan and runs the tiers; tiers whose measured memory and CPU fit the machine's current state run
// at the same time (scripts/lib/gate-scheduler.mjs), `--serial` runs them one at a time. After a failure nothing new starts, the running
// tiers finish, and the log path is printed. The planning is scripts/lib/release-gate.mjs.
// `--browsers chromium` runs every part that needs no WebKit and leaves the WebKit parts to another machine; `--browsers webkit` runs
// only those. A passing run writes receipt.json beside its logs; `pnpm release:controller --gate-passed <receipt>,<receipt>` checks that
// the receipts together cover the plan at the release commit. `--workers components=8,e2e-chromium=16` raises a tier's worker ceiling
// on a larger machine (the Mac's is two). `--max-cores 28` caps the cores the gate keeps busy in whole cores instead of 60 percent of
// them (off by default). Smoke writes its report beside the logs; its timing budgets are printed and kept in the receipt with their
// headroom, and one with less than 10 percent left is a warning. Each is compared with the last release's timings (its
// timing-baseline.json release asset, else its receipt on this machine), and one that rose by more than 20 ms is a warning too.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, rmSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { arch, platform, release } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { keepDisplayAwake } from './lib/display-awake.mjs';
import { DEFAULT_LIMITS, runSchedule, tierCommand, withWorkerCeilings } from './lib/gate-scheduler.mjs';
import { processTreeMiB, readMachine } from './lib/machine-state.mjs';
import { describeBudgets, describeGate, planGate, releasedBase, scopeTiers, selectTiers, smokeEvidence, timingBudgets } from './lib/release-gate.mjs';
import { packageFiles, readModules, workspacePackages } from './lib/test-selection.mjs';
import { compareWithLastRelease, downloadJson } from './lib/timing-baseline.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const git = (...args) => { const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' }); return result.status === 0 ? result.stdout.trim() : null; };
const { values } = parseArgs({ options: { base: { type: 'string' }, plan: { type: 'boolean' }, full: { type: 'boolean' }, from: { type: 'string' }, only: { type: 'string' }, serial: { type: 'boolean' }, 'max-parallel': { type: 'string' }, 'reserve-gib': { type: 'string' }, browsers: { type: 'string' }, workers: { type: 'string' }, 'max-cores': { type: 'string' } } });

const limits = { ...DEFAULT_LIMITS };
if (values['max-parallel']) limits.maxParallel = Number(values['max-parallel']);
if (values['reserve-gib']) limits.reserveMiB = Number(values['reserve-gib']) * 1024;
if (values['max-cores']) limits.maxCores = Number(values['max-cores']);
if (values.serial) limits.maxParallel = 1;
if (!Number.isInteger(limits.maxParallel) || limits.maxParallel < 1 || !Number.isFinite(limits.reserveMiB) || (limits.maxCores !== undefined && !(limits.maxCores >= 1))) { console.error('gate:release: --max-parallel needs a whole number of at least 1, --reserve-gib a number and --max-cores a number of at least 1.'); process.exit(1); }
const serial = limits.maxParallel === 1;

// Refuse an unknown tier name before anything is fetched or planned.
let profiles;
try { selectTiers({ tiers: [] }, values); scopeTiers([], values.browsers); profiles = withWorkerCeilings(values.workers); } catch (error) { console.error(`gate:release: ${error.message}`); process.exit(1); }
if (!values.base && !values.full) {
  // Releases create tags on GitHub, so local tags lag; the default base needs the current list.
  const fetched = spawnSync('git', ['fetch', '--tags', 'origin'], { cwd: root, stdio: 'ignore', timeout: 60_000 });
  if (fetched.status !== 0) { console.error('gate:release: `git fetch --tags origin` failed or timed out; check the network, or pass --base <ref> to skip it.'); process.exit(1); }
}
const base = values.base ?? releasedBase(git);
if (!base) { console.error('gate:release: no controller-v* or relay-deployed-* tag to compare with; pass --base <ref> or use --full.'); process.exit(values.full ? 0 : 1); }
const baseCommit = git('rev-parse', '--verify', '--quiet', `${base}^{commit}`);
if (!baseCommit) { console.error(`gate:release: ${base} is not a commit.`); process.exit(1); }
const head = git('rev-parse', 'HEAD');
const changed = git('diff', '--name-only', baseCommit, head).split('\n').filter(Boolean);
const plan = planGate({
  changed, files: packageFiles(root), modules: readModules(root), packages: workspacePackages(root),
  flowFiles: readdirSync(join(root, 'packages/agent-e2e/flows')), force: values.full,
});
console.log(describeGate(plan, { base: `${base} (${baseCommit.slice(0, 8)})`, head: head.slice(0, 8) }));
const { run: selected, skipped } = selectTiers(plan, values);
for (const { tier, why } of skipped) console.log(`  skipped: ${why}  ${tier}`);
const browsers = values.browsers ?? 'all';
const { run: tiers, covers, deferred } = scopeTiers(selected, browsers);
if (deferred.length) console.log(`  left to a machine with the other browsers (--browsers ${browsers}): ${deferred.join(', ')}`);
if (browsers !== 'all') for (const tier of tiers) console.log(`  here ${tier.id.padEnd(16)} ${tier.steps.map(step => step.command.join(' ')).join('; ')}`);
if (values.plan) process.exit(0);
// The whole gate holds the display awake on macOS, between tiers too (scripts/lib/display-awake.mjs).
keepDisplayAwake();
if (git('status', '--porcelain', '--untracked-files=no')) console.error('gate:release: uncommitted changes are built, but only committed ones choose the tiers.');


const logDirectory = join(root, '.artifacts/gate-release', new Date().toISOString().replace(/[:.]/g, '-'));
mkdirSync(logDirectory, { recursive: true });
const live = new Set();
const stopAll = signal => { for (const child of live) try { process.kill(-child.pid, signal); } catch {} };
process.once('SIGINT', () => { stopAll('SIGINT'); process.exit(130); });
process.once('SIGTERM', () => { stopAll('SIGTERM'); process.exit(143); });
const stamp = () => new Date().toTimeString().slice(0, 8);
const say = line => console.log(`[${stamp()}] ${line}`);
/** Runs one command with its output in the log (and on the terminal when tiers run one at a time); resolves its exit code (124 at the deadline). */
function run({ command, env }, log, deadlineMs, onSpawn) {
  return new Promise(done => {
    log.write(`$ ${command.join(' ')}\n`);
    const child = spawn(command[0], command.slice(1), { cwd: root, env: { ...process.env, ...env }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    live.add(child);
    onSpawn?.(child);
    const stop = signal => { try { process.kill(-child.pid, signal); } catch {} };
    const timer = setTimeout(() => { log.write(`gate:release: deadline of ${deadlineMs / 1000} s exceeded\n`); stop('SIGKILL'); }, deadlineMs);
    for (const [stream, out] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) stream.on('data', chunk => { if (serial) out.write(chunk); log.write(chunk); });
    child.once('error', () => { clearTimeout(timer); live.delete(child); done(127); });
    child.once('close', (code, signal) => { clearTimeout(timer); live.delete(child); done(code ?? (signal === 'SIGKILL' ? 124 : 1)); });
  });
}
/** The steps of a tier; tiers that support it take the granted workers, and in a parallel run one retry of a failed test. */
/** The smoke run writes its report beside the gate's logs, so the gate reads the timing budgets it measured. */
const smokeDirectory = join(logDirectory, 'smoke');
const stepsOf = (tier, workers) => tier.steps.map(step => ({ ...step, command: [...tierCommand(step.command, tier.id, { workers, retry: !serial, profiles }), ...(step.command.at(-1) === 'smoke:quick' ? ['--out', smokeDirectory] : [])] }));
/** Starts a tier: its steps run in order in the background. Returns `{ handle, done }`, `handle.pid` is the process now running. */
function launch(tier, { workers }) {
  const logPath = join(logDirectory, `${tier.id}.log`);
  const log = createWriteStream(logPath);
  if (serial) console.log(`\n== ${tier.id}: ${tier.why}`);
  const handle = { pid: undefined, logPath };
  const done = (async () => {
    let code = 0;
    // A private local instance keeps faults and provider discovery away from the developer's running instance.
    const directory = tier.id === 'smoke' ? mkdtempSync('/tmp/arc-smoke-') : undefined;
    const bin = directory && join(directory, 'bin');
    const env = directory ? { ARC_LOCAL_ROOT: directory, ARC_LOCAL_BIN_DIR: bin, ARC_LOCAL_INSTANCE: '', PATH: `${bin}:${process.env.PATH}` } : {};
    const execute = step => run({ ...step, env: { ...step.env, ...env } }, log, tier.deadlineMs, child => { handle.pid = child.pid; });
    try {
      for (const step of stepsOf(tier, workers)) {
        code = await execute(step);
        if (code !== 0) break;
      }
    } finally {
      if (directory) {
        const stopped = await execute({ command: ['pnpm', 'local', 'down'] });
        if (!stopped) rmSync(directory, { recursive: true, force: true });
        else { log.write(`Failed to stop the smoke instance under ${directory}\n`); code ||= stopped; }
      }
    }
    await new Promise(finish => log.end(finish));
    if (code !== 0 && !serial) {
      const tail = readFileSync(logPath, 'utf8').split('\n').slice(-40).join('\n');
      console.error(`\n== ${tier.id} failed; the end of its log:\n${tail}`);
    }
    return { code };
  })();
  return { handle, done };
}
/** The Playwright WebKit helpers are started by the system, so they are not in a test run's process tree. */
const webkitTiers = new Set(['components', 'preview-browser', 'e2e-webkit']);
const memoryOf = (pid, tier) => (pid ? processTreeMiB(pid, webkitTiers.has(tier.id) ? /ms-playwright\/webkit/ : undefined) : 0);

const machineNow = readMachine();
say(`Machine: ${(machineNow.availableMiB / 1024).toFixed(1)} GiB available, pressure ${machineNow.pressure}, load ${machineNow.load1.toFixed(1)} on ${machineNow.cores} cores. ${serial ? 'Serial run.' : `Up to ${limits.maxParallel} tiers at once, keeping ${(limits.reserveMiB / 1024).toFixed(1)} GiB free.`}`);
const started = Date.now();
const { results: finished, skipped: notStarted, observed } = await runSchedule({
  tiers, limits, profiles, readMachine, memoryOf, launch, log: say, now: Date.now,
  sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
});
const logOf = id => join(logDirectory, `${id}.log`);
const results = finished.map(result => ({ ...result, seconds: Math.round((result.endedMs - result.startedMs) / 1000) }));
console.log('\nRelease gate summary');
for (const result of results) console.log(`  ${result.tier.padEnd(16)} exit ${result.code}  ${String(result.seconds).padStart(5)} s  peak ${(result.peakMiB / 1024).toFixed(1)} GiB${result.workers > 1 ? `  ${result.workers} workers` : ''}`);
for (const id of notStarted) console.log(`  ${id.padEnd(16)} not started`);
console.log(`  wall time ${Math.round((Date.now() - started) / 1000)} s; lowest available memory ${(observed.minAvailableMiB / 1024).toFixed(1)} GiB; worst pressure ${observed.worstPressure}`);
const smokeReport = join(smokeDirectory, 'report.json');
const report = existsSync(smokeReport) ? JSON.parse(readFileSync(smokeReport, 'utf8')) : undefined;
const budgets = timingBudgets(report);
let comparedWith;
if (budgets.length) {
  const { lines, warnings } = describeBudgets(budgets);
  console.log(`\nTiming budgets measured by smoke (${smokeReport})\n${lines.join('\n')}`);
  for (const warning of warnings) console.warn(warning);
  // The same timings at the last release: its timing-baseline.json asset for this platform, else its receipt on this machine. A rise
  // over the tolerance is a warning.
  const gateRuns = join(root, '.artifacts/gate-release');
  const localReceipts = (existsSync(gateRuns) ? readdirSync(gateRuns) : []).flatMap(run => {
    try { return [JSON.parse(readFileSync(join(gateRuns, run, 'receipt.json'), 'utf8'))]; } catch { return []; }
  });
  const tags = (git('tag', '--list', 'controller-v*', '--sort=-v:refname') ?? '').split('\n').filter(Boolean);
  const comparison = await compareWithLastRelease(budgets, { tags, tagCommit: tag => git('rev-parse', '--verify', '--quiet', `${tag}^{commit}`), head,
    platform: platform(), remote: git('remote', 'get-url', 'origin'), download: url => downloadJson(url), localReceipts });
  if (comparison.missing) console.log(`\nTiming budgets not compared: ${comparison.missing}.`);
  else {
    console.log(`\nTiming budgets against ${comparison.source}\n${comparison.lines.join('\n')}`);
    for (const warning of comparison.warnings) console.warn(warning);
    comparedWith = comparison.record;
  }
}
const failed = results.filter(result => result.code !== 0);
if (failed.length) { console.error(`\nFAILED at ${failed.map(result => result.tier).join(', ')}; logs: ${failed.map(result => logOf(result.tier)).join(', ')}`); process.exit(1); }
if (notStarted.length) { console.error(`\nFAILED: ${notStarted.join(', ')} never started; no receipt is written.`); process.exit(1); }
const sha256 = path => existsSync(path) ? createHash('sha256').update(readFileSync(path)).digest('hex') : null;
const playwright = (() => { try { return JSON.parse(readFileSync(join(root, 'packages/agent-remote-lab/node_modules/@playwright/test/package.json'), 'utf8')).version; } catch { return null; } })();
const receipt = {
  version: 1, commit: head, tree: git('rev-parse', `${head}^{tree}`), dirty: Boolean(git('status', '--porcelain', '--untracked-files=no')), base, baseCommit, plan: plan.tiers.map(tier => tier.id), browsers, covers, deferred, maxCores: limits.maxCores ?? null, budgets, ...(comparedWith ? { comparedWith } : {}),
  ...(covers.includes('smoke') ? { smoke: smokeEvidence(report) } : {}),
  tiers: results.map(result => ({ tier: result.tier, code: result.code, seconds: result.seconds, logSha256: sha256(logOf(result.tier)) })),
  machine: { platform: platform(), release: release(), arch: arch(), node: process.versions.node, playwright }, finishedAt: new Date().toISOString(),
};
writeFileSync(join(logDirectory, 'receipt.json'), `${JSON.stringify(receipt, null, 1)}\n`);
console.log(`\nPASSED; logs: ${logDirectory}\nReceipt: ${join(logDirectory, 'receipt.json')}${deferred.length ? ` (covers ${covers.join(', ')}; still needs ${deferred.join(', ')} from another machine)` : ''}`);
