import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { importGraph, readModuleMap } from './lib/arch-check.mjs';
import { DISPLAY_AWAKE_MODES, keepDisplayAwake } from './lib/display-awake.mjs';
import { packageManager } from './lib/package-manager.mjs';
import { verifyNativeTestVersions } from './lib/native-test-versions.mjs';
import { describePlan, isUnitTest, packageFiles, planTests, readModules, setupTests, workspacePackages } from './lib/test-selection.mjs';
import { flowDeadlineMs } from './lib/test-tiers.mjs';
import { listFiles } from './lib/test-inventory.mjs';

const mode = process.argv[2] ?? 'unit';
const successionEvidence = mode === 'claude-succession-evidence';
const opencodeSuccessionEvidence = mode === 'opencode-succession-evidence' || mode === 'opencode-succession-adapter';
if (mode === 'opencode-server-native' && !isAbsolute(process.env.AGENT_OPENCODE_TEST_EXECUTABLE ?? ''))
  throw new Error('Set an absolute AGENT_OPENCODE_TEST_EXECUTABLE for the isolated OpenCode managed-server smoke.');
if (opencodeSuccessionEvidence) {
  if (!isAbsolute(process.env.AGENT_OPENCODE_TEST_EXECUTABLE ?? '')) throw new Error('Set an absolute AGENT_OPENCODE_TEST_EXECUTABLE for OpenCode 2.0.25 or newer.');
  if (process.env.AGENT_OPENCODE_SUCCESSION_EVIDENCE_OUTPUT !== undefined && !isAbsolute(process.env.AGENT_OPENCODE_SUCCESSION_EVIDENCE_OUTPUT)) throw new Error('Set AGENT_OPENCODE_SUCCESSION_EVIDENCE_OUTPUT to a new absolute JSON output path, or omit it.');
}
if (successionEvidence) {
  if (process.platform !== 'darwin' || process.arch !== 'arm64' || Number(process.versions.node.split('.')[0]) !== 26) {
    throw new Error('The Claude succession evidence experiment requires macOS arm64 and Node 26.');
  }
  if (!isAbsolute(process.env.AGENT_CLAUDE_TEST_EXECUTABLE ?? '')) throw new Error('Set an absolute AGENT_CLAUDE_TEST_EXECUTABLE for the installed SDK-bundled Claude 2.1.247.');
  if (!isAbsolute(process.env.AGENT_CLAUDE_SUCCESSION_EVIDENCE_OUTPUT ?? '')) throw new Error('Set AGENT_CLAUDE_SUCCESSION_EVIDENCE_OUTPUT to a new absolute JSON output path.');
}
const changedSinceModes = ['affected', 'affected-build', 'affected-typecheck', 'changed'];
/** The commit a task compares with, as `pnpm verify:changed` finds it: $ARC_TASK_BASE, the commit `pnpm task:start` recorded, the merge base with origin/main. */
function taskBase() {
  const git = args => { try { return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } };
  const recorded = (() => { try { return readFileSync(git(['rev-parse', '--git-path', 'arc-task-base']), 'utf8').trim(); } catch { return ''; } })();
  return git(['rev-parse', '--verify', '--quiet', `${process.env.ARC_TASK_BASE || recorded || git(['merge-base', 'HEAD', 'origin/main'])}^{commit}`]);
}
if (mode === 'changed' && !/^[0-9a-f]{7,40}$/.test(process.argv[3] ?? '')) process.argv.splice(3, 0, taskBase());
if (changedSinceModes.includes(mode) && !/^[0-9a-f]{7,40}$/.test(process.argv[3] ?? '')) throw new Error(`The ${mode} suite needs the commit to compare with.`);
if (mode === 'claude' && !process.env.AGENT_CLAUDE_TEST_EXECUTABLE) throw new Error('Set AGENT_CLAUDE_TEST_EXECUTABLE to Claude Code 2.1.247 or newer for native Claude tests.');
if (mode === 'native-opencode' && !isAbsolute(process.env.AGENT_OPENCODE_TEST_EXECUTABLE ?? '')) throw new Error('Set an absolute AGENT_OPENCODE_TEST_EXECUTABLE for the OpenCode native assumption checks.');
if (mode === 'codex-shared' && !process.env.AGENT_REMOTE_SHARED_CODEX_TEST_EXECUTABLE) throw new Error('Set AGENT_REMOTE_SHARED_CODEX_TEST_EXECUTABLE to the native Codex executable for shared-runtime tests.');
/**
 * Filters for the workspace packages changed since a commit, with their dependents. pnpm's own `...[commit]` filter
 * matches no package when the workspace is a nested git worktree, so the changed packages are found with git here.
 */
function affectedFilters(base) {
  const files = execFileSync('git', ['diff', '--name-only', base, 'HEAD'], { encoding: 'utf8' }).split('\n');
  const directories = new Set(files.map(file => /^packages\/[^/]+/.exec(file)?.[0]).filter(Boolean));
  return [...directories].filter(directory => existsSync(join(directory, 'package.json')))
    .flatMap(directory => ['--filter', `...${JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')).name}`]);
}
/**
 * The Cloudflare host proves only what the Workers runtime proves; the Relay's rules are tested in agent-relay-core and the
 * seams. Its tests therefore run when its own directory changed, not when a package below it did.
 */
function hostExclusions(base) {
  const files = execFileSync('git', ['diff', '--name-only', base, 'HEAD'], { encoding: 'utf8' }).split('\n');
  return files.some(file => file.startsWith('packages/agent-relay-cloudflare/')) ? [] : ['--filter', '!@orchardworks/agent-relay-cloudflare'];
}
const affected = changedSinceModes.includes(mode) && mode !== 'changed' ? affectedFilters(process.argv[3]) : [];
if (changedSinceModes.includes(mode) && mode !== 'changed' && !affected.length) {
  console.log('No workspace package changed, so nothing runs.');
  process.exit(0);
}
/** The package named by a directory name (`agent-client`) or a full package name, with the script that holds its unit tests. */
function workspacePackage(selector) {
  if (!selector) throw new Error('Name the package to test, for example: pnpm test:unit agent-client [vitest arguments].');
  for (const directory of readdirSync('packages')) {
    const manifest = join('packages', directory, 'package.json');
    if (!existsSync(manifest)) continue;
    const { name, scripts = {} } = JSON.parse(readFileSync(manifest, 'utf8'));
    if (selector === directory || selector === name) return { name, script: scripts['test:unit'] ? 'test:unit' : 'test' };
  }
  throw new Error(`No workspace package matches ${selector}.`);
}
const unitPackage = mode === 'unit-package' ? workspacePackage(process.argv[3]) : undefined;
/**
 * A source file named to `pnpm test:unit <package> <file>` stands for its module: the module's own test files in that package,
 * then the seam suites the module names. Test files, options and patterns pass to Vitest unchanged.
 */
function unitPackageRuns(selector, args) {
  const directory = existsSync(join('packages', selector, 'package.json')) ? `packages/${selector}`
    : readdirSync('packages').map(name => `packages/${name}`).find(candidate => existsSync(join(candidate, 'package.json')) && JSON.parse(readFileSync(join(candidate, 'package.json'), 'utf8')).name === selector);
  const sources = [], rest = [];
  for (const arg of args.filter(arg => arg !== '--list')) {
    const path = arg.startsWith('-') || !directory ? undefined : [join(directory, arg), arg].find(candidate => existsSync(candidate) && statSync(candidate).isFile()
      && !isUnitTest(candidate) && /^packages\//.test(candidate.split('\\').join('/')));
    if (path) sources.push(path.split('\\').join('/')); else rest.push(arg);
  }
  if (!sources.length) return undefined;
  const plan = planTests({ changed: sources, files: packageFiles('.'), modules: readModules('.'), packages: workspacePackages('.') });
  const own = plan.runs.find(entry => entry.directory === directory);
  console.log(`${sources.join(', ')}: module ${plan.modules.join(', ')}; ${own ? (own.all ? 'the whole suite' : `${own.files.length} test files`) : 'no test file'}${plan.seams.length ? `, seams ${plan.seams.join(', ')}` : ''}.`);
  return plan.runs.filter(entry => entry.directory === directory || entry.directory === 'packages/agent-remote-seams')
    .map(entry => ['--filter', entry.name, 'run', entry.script, ...entry.files, ...(entry.directory === directory ? rest : []), '--passWithNoTests']);
}
/** The module plan of the files changed since a commit (section 5.9): each changed module's own tests and its seams. */
function changedRuns(base) {
  const changed = execFileSync('git', ['diff', '--name-only', base, 'HEAD'], { encoding: 'utf8' }).split('\n').filter(Boolean);
  const graph = importGraph({ root: '.', config: readModuleMap('architecture/modules.json') });
  const scriptFiles = listFiles('scripts').map(file => `scripts/${file.split('\\').join('/')}`);
  const plan = planTests({ changed, files: packageFiles('.'), modules: readModules('.'), packages: workspacePackages('.'), graph, scriptFiles });
  console.log(describePlan(plan));
  return plan.runs.map(entry => entry.command ?? (entry.root ? ['run', entry.script] : ['--filter', entry.name, 'run', entry.script, ...entry.files, '--passWithNoTests']));
}
const plannedRuns = mode === 'changed' ? changedRuns(process.argv[3]) : mode === 'unit-package' ? unitPackageRuns(process.argv[3], process.argv.slice(4)) : undefined;
if (plannedRuns && !plannedRuns.length) process.exit(0);
if (plannedRuns && process.argv.includes('--list')) { for (const args of plannedRuns) console.log(`pnpm ${args.join(' ')}`); process.exit(0); }
const commands = {
  'live-cache-browser': ['--filter', '@orchardworks/agent-remote-lab', 'exec', 'playwright', 'test', '--config=e2e/session-live-cache.playwright.config.ts'],
  devbox: ['exec', 'node', '--test', '--test-timeout=18000', 'scripts/devbox/start.test.mjs', 'scripts/devbox/codex-profile.test.mjs', 'scripts/lib/build-provenance.test.mjs', 'scripts/controller/entrypoint.test.mjs'],
  'devbox-server': ['--filter', '@orchardworks/agent-relay-node', 'exec', 'vitest', 'run', 'src/devbox.test.ts', 'src/devbox-preview.test.ts', 'src/gateway-relay.test.ts', '--testTimeout=15000', '--hookTimeout=15000'],
  'local-env': ['exec', 'node', '--test', '--test-timeout=240000', '--test-concurrency=1', 'scripts/local/instance.test.mjs', 'scripts/local/environment.test.mjs', 'scripts/local/controller.test.mjs', 'scripts/local/session.test.mjs', 'scripts/local/runner.test.mjs', 'scripts/local/command.test.mjs'],
  'opencode-server-native': ['exec', 'node', '--test', '--test-timeout=60000', '--test-concurrency=1', 'scripts/opencode-managed-server-native.test.mjs'],
  'opencode-server': ['--filter', '@orchardworks/agent-remote-controller', 'exec', 'vitest', 'run', 'src/opencode-server.test.ts', 'src/opencode-server-supervisor.test.ts', 'src/provider-discovery.test.ts', 'src/registrations.test.ts', 'src/opencode-command.test.ts', 'src/opencode-executable.test.ts', 'src/connection-config.test.ts', 'src/host.test.ts', 'src/cli-bootstrap.test.ts', '--testTimeout=15000', '--hookTimeout=15000', '--maxWorkers=1'],
  'opencode-succession-adapter': ['exec', 'node', '--test', '--test-timeout=115000', '--test-concurrency=1', '--test-name-pattern=actual adapter', 'scripts/opencode-native-succession-evidence.test.mjs'],
  'opencode-succession-evidence': ['exec', 'node', '--test', '--test-timeout=115000', '--test-concurrency=1', 'scripts/opencode-native-succession-evidence.test.mjs'],
  'opencode-native': ['exec', 'node', '--test', '--test-timeout=150000', '--test-concurrency=1', 'scripts/opencode-native.test.mjs', 'scripts/opencode-native-boundaries.test.mjs', 'scripts/opencode-native-steer.test.mjs', 'scripts/opencode-native-callbacks.test.mjs'],
  opencode: ['--filter', '@orchardworks/agent-provider-opencode', 'exec', 'vitest', 'run', '--testTimeout=10000', '--hookTimeout=15000', '--maxWorkers=1'],
  'image-input': ['--filter', '@orchardworks/agent-session-runtime', 'exec', 'vitest', 'run', 'src/resources/input-image-store.test.ts', 'src/transport/image-input.test.ts', '--testTimeout=10000', '--hookTimeout=15000', '--maxWorkers=1'],
  'installer-windows': ['exec', 'node', '--test', '--test-timeout=180000', 'scripts/controller/install-windows.test.mjs'],
  // Extra arguments pass to Vitest, as `--testNamePattern` for one browser engine's part (scripts/lib/release-gate.mjs).
  'preview-browser': ['--filter', '@orchardworks/agent-remote-lab', 'exec', 'vitest', 'run', '--config=vitest.preview.config.ts', '--testTimeout=30000', '--hookTimeout=15000', ...process.argv.slice(3)],
  'codex-shared': ['--filter', '@orchardworks/agent-provider-codex', 'exec', 'vitest', 'run', 'src/shared-runtime.local.test.ts', '--testTimeout=30000', '--hookTimeout=15000', '--maxWorkers=1'],
  // The debugger package packed and installed with npm into a fresh prefix: it needs the npm registry, so it runs by hand before the
  // package is published, never in verify.
  'debugger-package': ['exec', 'node', '--test', '--test-timeout=400000', 'scripts/agent-remote-debugger-package.test.mjs'],
  'controller-continuity': ['exec', 'node', '--test', '--test-timeout=60000', 'scripts/controller-upgrade-continuity.mjs'],
  'host-package': ['exec', 'node', '--test', '--test-timeout=180000', 'scripts/agent-host-cli.test.mjs', 'scripts/agent-host-package.test.mjs', 'scripts/controller-upgrade-continuity.mjs'],
  'host-windows': ['--filter', '@orchardworks/agent-remote-controller', 'exec', 'vitest', 'run', 'src/windows.test.ts', 'src/connection-config.test.ts', '--testTimeout=15000', '--hookTimeout=15000'],
  'codex-transport': ['--filter', '@orchardworks/codex-daemon-client', 'exec', 'vitest', 'run', 'src/app-server-transport.test.ts', '--testTimeout=15000', '--hookTimeout=15000'],
  'windows-services': ['--filter', '@orchardworks/agent-remote-controller', 'exec', 'vitest', 'run', 'src/vscode-tunnel.test.ts', 'src/vscode-tunnel-supervisor.test.ts', 'src/windows-autostart.test.ts', 'src/windows-shared.test.ts', '--testTimeout=30000', '--hookTimeout=15000', '--maxWorkers=1'],
  'controller-updates': ['--filter', '@orchardworks/agent-remote-controller', 'exec', 'vitest', 'run', 'src/controller-package.test.ts', 'src/controller-update.test.ts', 'src/controller-update-offline.process.test.ts', 'src/update-command.test.ts', 'src/controller-launcher.test.ts', 'src/controller-launcher-recovery.process.test.ts', 'src/controller-shutdown.process.test.ts', 'src/host.test.ts', ...(process.platform === 'win32' ? [] : ['src/cli-linux.test.ts', 'src/systemd.test.ts']), '--testTimeout=15000', '--hookTimeout=15000', '--maxWorkers=1'],
  'controller-updates-web': ['--filter', '@orchardworks/agent-remote-lab', 'exec', 'vitest', 'run', 'src/components/ControllerUpdates.test.tsx', '--testTimeout=10000', '--hookTimeout=15000'],
  'controller-updates-relay': ['--filter', '@orchardworks/agent-relay-cloudflare', 'exec', 'vitest', 'run', 'test/controller-updates.workers.test.ts', '--testTimeout=30000', '--hookTimeout=30000', '--maxWorkers=1'],
  cloudflare: ['--filter', '@orchardworks/agent-relay-cloudflare', 'run', 'test', '--hookTimeout=30000'],
  workers: ['--filter', '@orchardworks/agent-relay-cloudflare', 'run', 'test:workers', '--hookTimeout=30000'],
  claude: ['--filter', '@orchardworks/agent-provider-claude', 'exec', 'vitest', 'run', '--testTimeout=10000', '--hookTimeout=15000', '--maxWorkers=1'],
  'claude-succession-evidence': ['--filter', '@orchardworks/agent-provider-claude', 'exec', 'vitest', 'run', 'src/native-succession-evidence.local.test.ts', '--testTimeout=30000', '--hookTimeout=10000', '--maxWorkers=1'],
  copilot: ['--filter', '@orchardworks/agent-provider-copilot', 'run', 'test', '--hookTimeout=30000'],
  pi: ['--filter', '@orchardworks/agent-provider-pi', 'run', 'test', '--hookTimeout=30000'],
  // Every script test but the ones that run in suites of their own (scripts/lib/test-selection.mjs `setupTests`), filled in below.
  setup: ['exec', 'node', '--test', '--test-timeout=60000'],
  // Each package's Vitest already uses every core; running packages one at a time avoids load-induced timeouts.
  unit: ['-r', '--workspace-concurrency=1', 'run', 'test'],
  // The packages changed since a commit and the packages that depend on them; the workspace root runs everything.
  affected: ['-r', '--workspace-concurrency=1', ...affected, ...(mode === 'affected' ? hostExclusions(process.argv[3]) : []), 'run', 'test'],
  'affected-build': ['-r', ...affected, 'run', 'build'],
  'affected-typecheck': ['-r', ...affected, 'run', 'typecheck'],
  // One package's unit suite with its own timeouts and exclusions; extra arguments go to Vitest (a file, --changed, -t).
  'unit-package': ['--filter', unitPackage?.name ?? '', 'run', unitPackage?.script ?? 'test', ...process.argv.slice(4)],
  // Native CLI tests depend on this machine's installed and signed-in agents, so the unit suite excludes them.
  local: ['-r', '--workspace-concurrency=1', 'exec', 'vitest', 'run', '--passWithNoTests', '--testTimeout=60000', '--hookTimeout=30000', '--maxWorkers=1', 'local.test'],
  // The page against a real CLI runtime (agent-e2e/native), by hand or nightly; each spec is skipped unless its runtime is selected.
  'native-browser': ['--filter', '@orchardworks/agent-e2e', 'exec', 'playwright', 'test', '--config=playwright.native.config.ts', '--timeout=30000', '--global-timeout=1400000', ...process.argv.slice(3)],
  // The component tier: fixture pages of the Workbench on builder states, with no Relay. It holds the phone and WebKit projects of the
  // specs that left the older Relay-backed tiers, about 1,450 runs on one worker.
  components: ['--filter', '@orchardworks/agent-remote-lab', 'exec', 'playwright', 'test', '--config=playwright.components.config.ts', '--timeout=30000', '--global-timeout=1500000', ...process.argv.slice(3)],
  conformance: ['--filter', '@orchardworks/agent-relay-node', 'run', 'test:conformance'],
  // The native assumption checks of each CLI, by hand or nightly: the declaration and the recordings against the installed CLI (gap 6).
  'native-codex': ['--filter', '@orchardworks/agent-provider-codex', 'run', 'test:native'],
  'native-claude': ['--filter', '@orchardworks/agent-provider-claude', 'run', 'test:native'],
  'native-copilot': ['--filter', '@orchardworks/agent-provider-copilot', 'run', 'test:native'],
  'native-opencode': ['--filter', '@orchardworks/agent-provider-opencode', 'run', 'test:native'],
  'native-pi': ['--filter', '@orchardworks/agent-provider-pi', 'run', 'test:native'],
  // The provider conformance kit for every journal-capable adapter, on mock data: recordings, declared behaviour and faults through the port.
  providers: ['--filter', '@orchardworks/agent-remote-controller', 'exec', 'vitest', 'run', 'src/provider-conformance.test.ts', '--testTimeout=10000', '--hookTimeout=10000'],
  // Extra arguments select flow files, as `pnpm test:e2e:flows flows/e1-` (scripts/lib/release-gate.mjs).
  'e2e-flows': ['--filter', '@orchardworks/agent-e2e', 'run', 'test:e2e', ...process.argv.slice(3)],
};
if (!(mode in commands) && mode !== 'changed') throw new Error(`Unknown test suite: ${mode}`);
if (mode === 'setup') {
  // The script tests that run in suites of their own: native OpenCode (`native-opencode`, `opencode-*`, and through the module
  // provider-opencode), the standalone package and Windows installer (`host-package`, `installer-windows`, the release workflows),
  // the debugger package installed from the npm registry (`debugger-package`), and the local instance's command (`local-env`).
  const elsewhere = [/^scripts\/opencode-/, /^scripts\/agent-host-(cli|package)\.test\.mjs$/, /^scripts\/controller\/install-windows\.test\.mjs$/,
    /^scripts\/agent-remote-debugger-package\.test\.mjs$/, /^scripts\/local\/command\.test\.mjs$/];
  commands.setup.push(...setupTests(listFiles('scripts').map(file => `scripts/${file.split('\\').join('/')}`).filter(file => file.endsWith('.test.mjs')), elsewhere));
}
await verifyNativeTestVersions(mode);
/**
 * The unit packages whose Vitest cannot use many cores (one worker, or files one at a time). The recursive unit run goes one package
 * at a time because the others use every core; these run in a lane of their own beside it, one at a time, when the machine has cores
 * to spare. The per-test deadlines and the slow-test rule are the packages' own and do not change.
 */
const LOW_PARALLELISM_PACKAGES = ['@orchardworks/agent-relay-cloudflare', '@orchardworks/agent-remote-debugger', '@orchardworks/agent-provider-copilot'];
const MIN_CORES_FOR_SIDE_LANE = 8;
const sideLane = mode === 'unit' && availableParallelism() >= MIN_CORES_FOR_SIDE_LANE;
if (sideLane) commands.unit = ['-r', '--workspace-concurrency=1', ...LOW_PARALLELISM_PACKAGES.flatMap(name => ['--filter', `!${name}`]), 'run', 'test'];
const lanes = [plannedRuns ?? [commands[mode]]];
if (sideLane) lanes.push([['-r', '--workspace-concurrency=1', ...LOW_PARALLELISM_PACKAGES.flatMap(name => ['--filter', name]), 'run', 'test']]);
const children = new Set();
let running = lanes.length;
function start(runs) {
  const args = runs.shift();
  const child = spawn(...packageManager('pnpm', args), { stdio: 'inherit', windowsHide: true, detached: process.platform !== 'win32',
    env: { ...process.env, AGENT_CLAUDE_SUCCESSION_EVIDENCE: successionEvidence ? '1' : undefined,
      AGENT_OPENCODE_SUCCESSION_EVIDENCE: mode === 'opencode-succession-evidence' ? '1' : undefined,
      AGENT_OPENCODE_ACTUAL_SUCCESSION: mode === 'opencode-succession-adapter' ? '1' : undefined } });
  children.add(child);
  child.once('error', (error) => { clearTimeout(deadline); console.error(error); process.exitCode = 1; });
  // Planned runs go one package at a time within a lane and stop at the first failure, which also stops the other lane.
  child.once('exit', (code) => {
    children.delete(child);
    if (code === 0 && runs.length) { start(runs); return; }
    if (code !== 0) { process.exitCode = process.exitCode || (code ?? 1); stop('SIGTERM'); }
    if (--running === 0) clearTimeout(deadline);
  });
}
function stop(signal) {
  // A flow runner can handle a forwarded interrupt by exiting cleanly. The interrupted suite must still fail.
  if (mode === 'e2e-flows') process.exitCode ||= signal === 'SIGINT' ? 130 : signal === 'SIGTERM' ? 143 : 124;
  for (const child of children) {
    try {
      if (process.platform === 'win32') spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => child.kill(signal));
      else process.kill(-child.pid, signal);
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
  }
}
// The Playwright runs use one worker over several projects (desktop, phone, Safari); each has a global deadline below its outer one.
const outerDeadlineMs = mode === 'native-browser' ? 1_500_000 : mode === 'components' ? 1_600_000 : mode === 'e2e-flows' ? flowDeadlineMs(process.env) : mode === 'live-cache-browser' ? 150_000 : mode === 'devbox' ? 30_000 : mode === 'devbox-server' ? 80_000 : mode === 'opencode-server-native' ? 90_000 : successionEvidence || opencodeSuccessionEvidence ? 120_000 : 540_000;
const deadline = setTimeout(() => {
  process.stderr.write(`${mode} suite exceeded its ${outerDeadlineMs / 1000} second deadline.\n`);
  stop('SIGKILL');
}, outerDeadlineMs);
process.once('SIGINT', () => stop('SIGINT'));
process.once('SIGTERM', () => stop('SIGTERM'));
if (DISPLAY_AWAKE_MODES.includes(mode)) keepDisplayAwake();
for (const lane of lanes) start(lane);
