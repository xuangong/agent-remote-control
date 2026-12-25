// The Controller release as resumable explicit steps (docs/controller-npm-release.md). Every step checks its precondition, does one
// thing, prints what it did, and is recorded in the release state, so a rerun skips what is done and continues at the failed step.
// Commands go through injected ports, so the steps run in tests against stubs and under --dry-run print instead of running.
import { binding, preflightTeamDrain } from './team-drain-preflight.mjs';
import { receiptProblems, relayDeployNeeded, releasedBase } from './release-gate.mjs';
import { TIMING_BASELINE_ASSET, timingBaseline } from './timing-baseline.mjs';

export const STEPS = ['preconditions', 'bump', 'gate', 'push', 'deploy', 'release', 'report'];
const VERSION = /^\d+\.\d+\.\d+$/;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;
export const RELEASED_FILES = ['packages/agent-controller/package.json', 'pnpm-lock.yaml', 'packages/agent-relay-node/compatibility.json'];
const WORKER = ['--filter', '@orchardworks/agent-relay-cloudflare'];

export const releaseSubject = (version, summary) => `release: Controller ${version} (${summary})`;
export const assetsOf = version => ['controller-release.json', 'install.ps1', 'install.sh', `orchardworks-agent-remote-controller-${version}.tgz`];
/** The version a `wrangler deployments list` output ends with: the newest deployment lists its versions last. */
export const lastWorkerVersion = text => [...text.matchAll(new RegExp(`\\(\\d+%\\)\\s+(${UUID.source})`, 'g'))].map(match => match[1]).at(-1);
/** The id `wrangler deploy` prints for the version it created. */
export const deployedWorkerVersion = text => new RegExp(`Version ID:\\s*(${UUID.source})`).exec(text)?.[1];

/** `relay-deployed-<UTC yyyymmddHHMMSS>`: the tag a Relay deploy leaves on the deployed commit. */
export const relayDeployedTag = date => `relay-deployed-${date.toISOString().replace(/\.\d+Z$/, '').replace(/[-:T]/g, '')}`;

export class Refusal extends Error {}
/** The paths `--gate-passed` names: one gate log, or gate receipts separated by commas. */
const gateEvidence = value => (value ?? '').split(',').map(path => path.trim()).filter(Boolean);
const refuse = message => { throw new Refusal(message); };

export function checkedDrain(ctx) {
  if (ctx.directTeamDrain) refuse('A raw Team drain variable is not a deploy plan. Use --team-drain-plan FILE.');
  if (ctx.teamDrainPlan === undefined) {
    if (ctx.requiresTeamDrain?.()) refuse('A first protected deployment requires --team-drain-plan FILE.');
    return;
  }
  try {
    return preflightTeamDrain(JSON.parse(ctx.readText(ctx.teamDrainPlan)), ctx.readText);
  } catch {
    refuse('Team drain preflight failed. Check the target, complete registration snapshot, reviewed scope and both bindings.');
  }
}

/** The Relay deploy of both `release:controller` and `deploy:relay`: rollback target, builds, `wrangler deploy`, readiness, then the `relay-deployed-*` tag on the deployed commit. */
function deployRelay(ctx) {
  const drain = checkedDrain(ctx);
  const config = drain ? ['--config', drain.config] : [];
  const variables = drain ? ['--var', binding + ':' + drain.value] : [];
  const out = (...args) => { const result = ctx.read(['git', ...args]); return result.status === 0 ? result.stdout.trim() : null; };
  const remember = patch => { if (!ctx.dry) ctx.state.set(patch); };
  const listing = ctx.capture(['pnpm', ...WORKER, 'exec', 'wrangler', 'deployments', 'list', ...config]);
  const rollback = lastWorkerVersion(listing) ?? (ctx.dry ? '<current Worker version>' : refuse('No current Worker version found in `wrangler deployments list`; deploy by hand.'));
  remember({ rollback });
  if (drain) ctx.log('Team cutover requires the verified protected recovery build. Do not restore the legacy Worker.');
  else ctx.log(`Previous Worker version ${rollback}. Verify recovery compatibility before rollback.`);
  ctx.exec(['pnpm', 'build:relay']);
  ctx.exec(['pnpm', ...WORKER, 'run', 'build']);
  const deployedAt = ctx.now().toISOString();
  const output = ctx.capture(['pnpm', ...WORKER, 'exec', 'wrangler', 'deploy', ...config, ...variables]);
  const deployed = deployedWorkerVersion(output) ?? (ctx.dry ? '<new Version ID>' : refuse('Could not read the new Version ID from `wrangler deploy`; check the deployment and run readiness by hand.'));
  remember({ deployed, initialDrain: !!drain });
  ctx.log(`Deployed Worker version ${deployed}.`);
  ctx.exec(['node', 'scripts/deploy-readiness.mjs', '--version', deployed, '--deployed-at', deployedAt, '--deadline-seconds', '480', '--interval-seconds', '15']);
  ctx.log('The Relay reports the new version.');
  const sha = out('rev-parse', 'HEAD') ?? '<HEAD>';
  const deployTag = relayDeployedTag(ctx.now());
  ctx.exec(['git', 'tag', deployTag, sha]);
  ctx.exec(['git', 'push', 'origin', deployTag]);
  remember({ relayTag: deployTag });
  ctx.log(`Tagged ${sha.slice(0, 8)} as ${deployTag}; the next gate diffs against it.`);
}

/**
 * ctx ports: `read(argv)` runs a read-only command and returns `{ status, stdout }`; `exec(argv, { env })` runs a command with effects
 * (under --dry-run it only prints, and `ctx.dry` is true); `capture(argv)` is `exec` with the output returned; `confirm(what)` returns
 * whether an external effect may go ahead; `state` is `{ get(), set(patch) }`; `log(line)`; `exists(path)`; `now()`;
 * `readVersion()` and `writeVersion(version)` of packages/agent-controller/package.json; `readText(path)`; `writeText(path, text)`;
 * `localReceipts(commit)`, the gate receipts this machine kept for a commit.
 * options: `version`, `summary`, `gatePassed` (a gate log path, or gate receipts `receipt.json` separated by commas), `dry`.
 */
export async function runRelease(ctx, options, { only } = {}) {
  const { version, summary, controllerOnly = false } = options;
  if (controllerOnly) {
    if (ctx.teamDrainPlan !== undefined || ctx.directTeamDrain) refuse('Controller-only publication cannot use a Team drain plan.');
    const receipts = gateEvidence(options.gatePassed);
    if (options.gatePassed && (!receipts.length || receipts.some(path => !path.endsWith('.json')))) refuse('Controller-only publication requires a gate run or verified receipts.');
  } else checkedDrain(ctx);
  const progress = ctx.state.get();
  if (progress.done?.length && !!progress.controllerOnly !== controllerOnly) refuse('Resume with the original release scope.');
  if (!VERSION.test(version ?? '')) refuse(`The version must look like 1.2.3; got ${JSON.stringify(version)}.`);
  const tag = `controller-v${version}`;
  const git = (...args) => ctx.read(['git', ...args]);
  const out = (...args) => { const result = git(...args); return result.status === 0 ? result.stdout.trim() : null; };
  const lastTag = () => releasedBase(out, { exclude: tag });
  const headIsRelease = () => out('log', '-1', '--format=%s')?.startsWith(`release: Controller ${version} (`);
  const pushed = () => out('rev-parse', 'HEAD') === out('rev-parse', 'origin/main');
  const remember = patch => { if (!ctx.dry) ctx.state.set(patch); };
  const steps = {
    preconditions: {
      check() {
        if (out('rev-parse', '--abbrev-ref', 'HEAD') !== 'main') refuse('A release runs on main.');
        if (out('status', '--porcelain', '--untracked-files=no')) refuse('The working tree has uncommitted changes.');
        // Releases create tags on GitHub, so local tags lag; never decide from a stale list.
        if (!ctx.dry && git('fetch', '--tags', 'origin').status !== 0) refuse('`git fetch --tags origin` failed or timed out; check the network and rerun rather than using stale tags.');
        if (out('rev-parse', 'HEAD') !== out('rev-parse', 'origin/main')) refuse('main is not at origin/main; pull or push first.');
      },
      run: () => ctx.log('On main, clean, and at origin/main.'),
    },
    bump: {
      check() {
        if (!summary) refuse('--summary "<what changed>" is required for the release commit and notes.');
        if (ctx.readVersion() === version) refuse(`The package is already at ${version} but the release commit is missing; commit it by hand or reset the package version.`);
        if (out('status', '--porcelain', '--untracked-files=no')) refuse('The working tree has uncommitted changes.');
      },
      run() {
        ctx.writeVersion(version);
        ctx.exec(['pnpm', 'install', '--lockfile-only']);
        ctx.exec(['pnpm', 'compatibility:update']);
        ctx.exec(['pnpm', 'compatibility:check']);
        ctx.exec(['git', 'commit', '--message', releaseSubject(version, summary), '--', ...RELEASED_FILES]);
        ctx.log(`Committed ${RELEASED_FILES.join(', ')} as "${releaseSubject(version, summary)}".`);
      },
    },
    gate: {
      check() {
        if (!ctx.dry && !headIsRelease()) refuse(`HEAD is not the release commit of ${version}.`);
        const passed = gateEvidence(options.gatePassed);
        for (const path of passed) if (!ctx.exists(path)) refuse(`The gate ${path.endsWith('.json') ? 'receipt' : 'log'} ${path} does not exist.`);
        const receipts = passed.filter(path => path.endsWith('.json'));
        if (receipts.length && receipts.length !== passed.length) refuse('Pass gate receipts or one gate log, not both.');
        if (receipts.length && !ctx.dry) {
          const problems = receiptProblems(receipts.map(path => ({ path, ...JSON.parse(ctx.readText(path)) })),
            { head: out('rev-parse', 'HEAD') ?? '', tree: out('rev-parse', 'HEAD^{tree}') ?? '', base: lastTag() });
          if (problems.length) refuse(`The gate receipts do not cover this release:\n  ${problems.join('\n  ')}`);
        }
      },
      run() {
        if (options.gatePassed) { ctx.log(`Gate skipped: passed earlier, ${options.gatePassed.includes('.json') ? 'receipts' : 'log'} ${options.gatePassed}.`); remember({ gateLog: options.gatePassed }); return; }
        ctx.exec(['pnpm', 'gate:release']);
        ctx.log('pnpm gate:release passed.');
      },
    },
    push: {
      external: 'git push origin main',
      check() { if (!ctx.dry && !headIsRelease()) refuse(`HEAD is not the release commit of ${version}.`); },
      run() { ctx.exec(['git', 'push', 'origin', 'main']); ctx.log('Pushed main.'); },
    },
    deploy: {
      external: 'deploy the Relay Worker to Cloudflare',
      check() { if (!ctx.dry && !pushed()) refuse('HEAD is not on origin/main; push first.'); },
      run() {
        const previous = lastTag();
        const changed = previous ? (out('diff', '--name-only', previous, 'HEAD') ?? '').split('\n').filter(Boolean) : null;
        if (!ctx.teamDrainPlan && changed && !relayDeployNeeded(changed)) { ctx.log(`Relay deploy skipped: nothing the Relay or the website ships changed since ${previous}.`); remember({ rollback: null }); return; }
        deployRelay(ctx);
      },
    },
    release: {
      external: `create the GitHub release ${tag}`,
      check() {
        if (!ctx.dry && !pushed()) refuse('HEAD is not on origin/main; push first.');
        if (!ctx.dry && ctx.read(['gh', 'release', 'view', tag]).status === 0) refuse(`${tag} already exists on GitHub.`);
      },
      run() {
        const notes = summary ?? ctx.state.get().summary;
        ctx.exec(['pnpm', 'build:agent-remote-controller']);
        ctx.exec(['node', 'scripts/run-tests.mjs', 'controller-continuity']);
        ctx.exec(['node', 'scripts/controller-release.mjs']);
        const missing = assetsOf(version).filter(name => !ctx.exists(`dist/agent-remote-controller/${name}`));
        if (!ctx.dry && missing.length) refuse(`The build did not produce: ${missing.join(', ')}.`);
        const sha = out('rev-parse', 'HEAD') ?? '<HEAD>';
        // The timings the gate measured go with the release, so a gate anywhere compares with them (scripts/lib/timing-baseline.mjs).
        const receipts = [...gateEvidence(options.gatePassed ?? ctx.state.get().gateLog).filter(path => path.endsWith('.json')).map(path => JSON.parse(ctx.readText(path))),
          ...(ctx.localReceipts?.(sha) ?? [])];
        const baseline = timingBaseline(receipts, { release: tag, commit: sha });
        const baselinePath = `dist/agent-remote-controller/${TIMING_BASELINE_ASSET}`;
        if (baseline) { ctx.writeText(baselinePath, `${JSON.stringify(baseline, null, 1)}\n`); ctx.log(`Timing baseline for ${Object.keys(baseline.platforms).join(', ')}.`); }
        else ctx.log(`No gate receipt kept timings; ${tag} has no ${TIMING_BASELINE_ASSET}, and the next gate compares with this machine's receipts only.`);
        ctx.exec(['gh', 'release', 'create', tag, ...assetsOf(version).map(name => `dist/agent-remote-controller/${name}`), ...(baseline ? [baselinePath] : []), '--target', sha, '--title', `Controller ${version}`, '--notes', notes]);
        ctx.log(`Created ${tag} at ${sha.slice(0, 8)}.`);
      },
    },
    report: {
      check() {},
      run() {
        reportDeployment(ctx);
      },
    },
  };
  const letter = id => String.fromCharCode(97 + STEPS.indexOf(id));
  for (const id of only ? [only] : STEPS) {
    if (controllerOnly && id === 'deploy') continue;
    const step = steps[id];
    const done = ctx.state.get().done ?? [];
    if (done.includes(id) && !ctx.dry) { ctx.log(`${letter(id)}. ${id}: already done, skipped.`); continue; }
    if (controllerOnly && !ctx.dry && done.includes('bump') &&
        (ctx.state.get().releaseCommit !== out('rev-parse', 'HEAD') || !headIsRelease() || ctx.readVersion() !== version
          || out('rev-parse', '--abbrev-ref', 'HEAD') !== 'main' || out('status', '--porcelain', '--untracked-files=no'))) {
      refuse('Resume on clean main at the original release commit.');
    }
    ctx.log(`${letter(id)}. ${id}`);
    try { step.check(); } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      if (!ctx.dry) throw new Refusal(`${letter(id)}. ${id} refused: ${error.message}`);
      ctx.log(`   (dry run) would refuse: ${error.message}`);
    }
    if (step.external && ctx.dry) ctx.log(`   (dry run) would ask to ${step.external} (${tag})`);
    else if (step.external && !(await ctx.confirm(`${step.external} (${tag})`))) throw new Refusal(`${letter(id)}. ${id} needs confirmation: pass --yes or answer yes.`);
    await step.run();
    remember({ done: [...done, id], summary: summary ?? ctx.state.get().summary,
      ...(controllerOnly ? { controllerOnly, ...(id === 'bump' ? { releaseCommit: out('rev-parse', 'HEAD') } : {}) } : {}) });
  }
}

/** `pnpm deploy:relay`: only the Relay deploy of a release, on main at origin/main, after confirmation (ctx ports as for runRelease). */
export async function runRelayDeploy(ctx) {
  checkedDrain(ctx);
  const out = (...args) => { const result = ctx.read(['git', ...args]); return result.status === 0 ? result.stdout.trim() : null; };
  const check = () => {
    if (out('rev-parse', '--abbrev-ref', 'HEAD') !== 'main') refuse('A Relay deploy runs on main.');
    if (out('status', '--porcelain', '--untracked-files=no')) refuse('The working tree has uncommitted changes.');
    if (!ctx.dry && ctx.read(['git', 'fetch', '--tags', 'origin']).status !== 0) refuse('`git fetch --tags origin` failed or timed out; check the network and rerun.');
    if (out('rev-parse', 'HEAD') !== out('rev-parse', 'origin/main')) refuse('main is not at origin/main; pull or push first.');
  };
  try { check(); } catch (error) {
    if (!(error instanceof Refusal) || !ctx.dry) throw error;
    ctx.log(`(dry run) would refuse: ${error.message}`);
  }
  if (ctx.dry) ctx.log('(dry run) would ask to deploy the Relay Worker to Cloudflare');
  else if (!(await ctx.confirm('deploy the Relay Worker to Cloudflare'))) throw new Refusal('The deploy needs confirmation: pass --yes or answer yes.');
  deployRelay(ctx);
  reportDeployment(ctx);
}

function reportDeployment(ctx) {
  if (ctx.dry) {
    ctx.log('Dry run: local refs only. No release or deployment performed.');
    return;
  }
  const { rollback, deployed, initialDrain } = ctx.state.get();
  if (!deployed) ctx.log('The Relay was not redeployed.');
  else if (initialDrain) ctx.log('Relay deployed with a Team drain. Use only the reviewed protected recovery build.');
  else ctx.log(`Relay deployed as ${deployed}. Previous Worker version ${rollback}. Verify recovery compatibility before rollback.`);
  ctx.log('Host rollout and business recovery unverified. Keep rollout paused pending independent owner checks in docs/owner-release.md.');
}
