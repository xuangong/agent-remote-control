// The scoped release gate: which tiers a release runs, decided from what changed since the last released commit.
// The plan is a pure function of the changed files and architecture/modules.json; scripts/release-gate.mjs runs it.
import { CHROMIUM_ONLY_FLOWS } from './chromium-only-flows.mjs';
import { flowIdOf } from './flow-ids.mjs';
import { planTests } from './test-selection.mjs';

const PACKAGE_DIRECTORY = /^packages\/([^/]+)\//;
/** The packages that build the website. */
const CLIENT = /^(agent-client|agent-client-web|agent-remote-lab|agent-timeline)$/;
/** The Relay: the Worker, the shared Relay core and the standalone server. */
const RELAY = /^(agent-relay-core|agent-relay-cloudflare|agent-relay-node)$/;
const PROTOCOL = /^agent-remote-protocol$/;
/** What the Controller package bundles: its session runtime, the providers, the journals and the platform layers. */
const CONTROLLER = /^(agent-controller|agent-session-runtime|agent-provider-[^/]+|codex-daemon-client|agent-remote-journal[^/]*|agent-platform|agent-remote-tunnel)$/;
const ROOT_MANIFESTS = /^(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml)$/;
/** Files every release regenerates; they say nothing about what changed. */
const GENERATED = /^packages\/agent-relay-node\/compatibility\.json$/;
const FLOW_FILE = /^packages\/agent-e2e\/flows\/(e\d+[a-z]?)-[^/]*\.e2e\.ts$/;
const E2E_SUPPORT = /^packages\/agent-e2e\/(flows|stack)\//;

export { flowIdOf };

/** Which parts of the product a change touches: client, relay, protocol, controller, and the root manifests. */
export function categorize(changed) {
  const touched = { client: false, relay: false, protocol: false, controller: false, manifests: false };
  for (const file of changed) {
    if (ROOT_MANIFESTS.test(file)) touched.manifests = true;
    const name = PACKAGE_DIRECTORY.exec(file)?.[1];
    if (!name || file.endsWith('.md') || GENERATED.test(file)) continue;
    if (CLIENT.test(name)) touched.client = true;
    else if (RELAY.test(name)) touched.relay = true;
    else if (PROTOCOL.test(name)) touched.protocol = true;
    else if (CONTROLLER.test(name)) touched.controller = true;
  }
  return touched;
}

/** Whether a release of these changes redeploys the Relay Worker, which serves the website. */
export const relayDeployNeeded = changed => { const { client, relay, protocol, manifests } = categorize(changed); return client || relay || protocol || manifests; };

const pnpm = (...args) => ['pnpm', ...args];
/** The describe title of the visual-regression scene (visual-surfaces.spec.ts); no other component test has it in its title. */
const VISUAL_TITLE = 'visual surfaces ';
/**
 * The visual-regression scene against the baselines kept for darwin, in the one project it is recorded in. A missing baseline fails
 * (`ARC_VISUAL_BASELINES=required`) and nothing is written (`--update-snapshots=none`), so the scene cannot pass by being skipped.
 */
const VISUAL_STEP = { part: 'visual', command: pnpm('test:components', 'e2e/components/visual-surfaces.spec.ts', '--project=chromium-desktop', '--update-snapshots=none'), env: { ARC_VISUAL_BASELINES: 'required' } };
/** The smoke run needs the local instance with journals on; the script sets that itself and restores the instance afterwards. */
const SMOKE_ENVIRONMENT = { ARC_LOCAL_JOURNALS: '1', ARC_LOCAL_CODEX_ONLY: '1' };

/**
 * The plan for a change: `{ touched, full, tiers }`; each tier has an id, the reason it runs, its commands (`steps`, argv arrays
 * with an optional `env`) and a `deadlineMs`.
 * - `verify` always runs.
 * - A client or protocol change (or a root manifest) runs every tier: components, preview, all flows in both browsers.
 *   The component and preview tiers render the client on builder states without a Relay or Controller, so only these changes reach them.
 * - A Relay or Controller change runs only the flow files whose id a changed module names in modules.json, and none if no flow does.
 *   Smoke runs for a client, Relay or smoke harness change.
 * - A changed flow file runs itself; other changes under agent-e2e/flows or stack run every flow.
 * `files` are all files under `packages/`; `flowFiles` are the file names in packages/agent-e2e/flows; `force` is `--full`.
 */
export function planGate({ changed, files, modules, packages, flowFiles, force = false }) {
  const touched = categorize(changed);
  const wide = force || touched.client || touched.protocol || touched.manifests;
  const named = flowFiles.filter(name => flowIdOf(name));
  const tiers = [{ id: 'verify', why: 'always: the base gate', steps: [pnpm('verify')], deadlineMs: 40 * 60_000 }];
  const cause = force ? '--full' : [touched.client && 'client', touched.protocol && 'protocol', touched.manifests && 'root manifests'].filter(Boolean).join(', ');
  if (wide) {
    // The suite outgrew one 25-minute run at the two workers it may have, so it runs as three shards, each under that run's own deadline.
    // The visual-regression scene has baselines for the Mac only, so it is a part of its own (VISUAL_STEP), left out of the shards.
    const shard = index => pnpm('test:components', `--shard=${index}/3`, `--grep-invert=${VISUAL_TITLE}`);
    tiers.push({ id: 'components', why: `${cause} changed: every tier runs`, steps: [shard(1), shard(2), shard(3), VISUAL_STEP], deadlineMs: 80 * 60_000 });
    tiers.push({ id: 'preview-browser', why: `${cause} changed: every tier runs`, steps: [pnpm('test:preview-browser')], deadlineMs: 15 * 60_000 });
  }
  const e2eChanged = changed.filter(file => file.startsWith('packages/agent-e2e/'));
  let selection = null; // null runs every flow
  let flowWhy = `${cause} changed: every flow`;
  if (!wide) {
    const modulesPlan = planTests({ changed: changed.filter(file => !file.startsWith('packages/agent-e2e/') && !GENERATED.test(file)), files, modules, packages });
    const ids = new Set(modulesPlan.flows);
    for (const file of e2eChanged) { const id = FLOW_FILE.exec(file) ? flowIdOf(file.split('/').pop()) : null; if (id) ids.add(id); else if (E2E_SUPPORT.test(file)) ids.add('*'); }
    if (ids.has('*')) { flowWhy = 'flow support code changed: every flow'; }
    else if (ids.size) { selection = named.filter(name => ids.has(flowIdOf(name))); flowWhy = `${[touched.relay && 'Relay', touched.controller && 'Controller'].filter(Boolean).join(' and ') || 'flows'} changed: flows ${[...ids].join(', ')}`; }
    else selection = [];
  }
  if (selection === null || selection.length) {
    const filters = selection ? selection.map(name => `flows/${name.split('-')[0]}-`) : [];
    const flowsCommand = [...pnpm('test:e2e:flows'), ...[...new Set(filters)].sort()];
    tiers.push({ id: 'e2e-chromium', why: flowWhy, steps: [flowsCommand], deadlineMs: 10 * 60_000 });
    // The Chromium-only flows (the bot flows) do not run in WebKit; a selection made of them alone leaves that tier nothing to run.
    const webkitFilters = selection ? [...new Set(selection.filter(name => !CHROMIUM_ONLY_FLOWS.includes(flowIdOf(name))).map(name => `flows/${name.split('-')[0]}-`))].sort() : [];
    if (!selection || webkitFilters.length) tiers.push({ id: 'e2e-webkit', why: flowWhy, steps: [[...pnpm('test:e2e:flows'), ...webkitFilters]], env: { E2E_BROWSER: 'webkit' }, deadlineMs: 10 * 60_000 });
  }
  const smokeChanged = changed.some(path => path.startsWith('packages/agent-e2e/smoke/') || path === 'scripts/run-smoke.mjs');
  if (force || touched.client || touched.relay || smokeChanged) {
    tiers.push({
      id: 'smoke', why: `${force ? '--full' : touched.client ? 'client' : touched.relay ? 'Relay' : 'smoke harness'} changed: Codex in an isolated local instance with journals on`, deadlineMs: 30 * 60_000,
      steps: [{ command: pnpm('local', 'up'), env: SMOKE_ENVIRONMENT }, { command: pnpm('smoke:quick'), env: SMOKE_ENVIRONMENT }],
    });
  }
  return { touched, full: force, wide, tiers: tiers.map(tier => ({ ...tier, steps: tier.steps.map(step => Array.isArray(step) ? { command: step, env: tier.env } : step) })) };
}

/** The plan in words, before anything runs. */
export function describeGate(plan, { base, head }) {
  const lines = [`Release gate: ${base} .. ${head}${plan.full ? ' (--full)' : ''}`];
  const touched = Object.entries(plan.touched).filter(([, on]) => on).map(([name]) => name);
  lines.push(`Changed: ${touched.join(', ') || 'nothing that ships to the website, Relay or Controller'}`);
  const names = new Set(plan.tiers.map(tier => tier.id));
  for (const tier of plan.tiers) {
    const commands = tier.steps.map(step => `${Object.entries(step.env ?? {}).map(([key, value]) => `${key}=${value} `).join('')}${step.command.join(' ')}`).join('; ');
    lines.push(`  run  ${tier.id.padEnd(16)} ${commands}  (${tier.why})`);
  }
  for (const id of ['components', 'preview-browser', 'e2e-chromium', 'smoke']) {
    if (!names.has(id)) lines.push(`  skip ${id.padEnd(16)} ${id === 'e2e-chromium' ? 'no flow exercises the changed modules (e2e-webkit too, or only Chromium-only flows)' : 'nothing it covers changed'}`);
  }
  return lines.join('\n');
}

/** Every tier id in run order; `--from` and `--only` name these. */
export const TIER_ORDER = ['verify', 'components', 'preview-browser', 'e2e-chromium', 'e2e-webkit', 'smoke'];

/**
 * Which tiers of a plan run: `--from <tier>` starts at that tier (earlier ones are skipped), `--only <tier>[,<tier>]` runs just those.
 * Returns `{ run, skipped }` (each skipped entry has the tier and why); throws on an unknown tier name or on both options together.
 */
export function selectTiers(plan, { from, only } = {}) {
  const names = only ? only.split(',').map(name => name.trim()).filter(Boolean) : from ? [from] : [];
  const unknown = names.filter(name => !TIER_ORDER.includes(name));
  if (unknown.length) throw new Error(`Unknown tier ${unknown.map(name => JSON.stringify(name)).join(', ')}; the tiers are ${TIER_ORDER.join(', ')}.`);
  if (from && only) throw new Error('Pass --from or --only, not both.');
  if (!names.length) return { run: plan.tiers, skipped: [] };
  const start = from ? TIER_ORDER.indexOf(from) : 0;
  const keeps = tier => only ? names.includes(tier.id) : TIER_ORDER.indexOf(tier.id) >= start;
  return {
    run: plan.tiers.filter(keeps),
    skipped: plan.tiers.filter(tier => !keeps(tier)).map(tier => ({ tier: tier.id, why: from ? '--from' : '--only' })),
  };
}

/**
 * The newest ref of what production runs: the newer, by commit date, of the newest `relay-deployed-*` tag (a Relay deploy without a
 * Controller release) and the newest `controller-v*` tag. `git(...args)` returns trimmed stdout or null; `exclude` is a tag to ignore.
 */
export function releasedBase(git, { exclude } = {}) {
  const newest = (pattern, sort) => git('tag', '--list', pattern, `--sort=${sort}`)?.split('\n').find(name => name && name !== exclude);
  return [newest('controller-v*', '-v:refname'), newest('relay-deployed-*', '-refname')].filter(Boolean)
    .map(name => ({ name, time: Number(git('log', '-1', '--format=%ct', `${name}^{commit}`)) || 0 }))
    .sort((a, b) => b.time - a.time)[0]?.name;
}

/**
 * The parts a tier is made of, by browser engine: a release is covered when every part of every planned tier has passed, on one
 * machine or split between two (WebKit runs on the Mac, the rest on a Linux Host that has no WebKit). `verify`, `e2e-chromium` and
 * `smoke` are one part each; `components` and `preview-browser` have a Chromium part and a WebKit part.
 */
export const BROWSERS = ['all', 'chromium', 'webkit'];
const ENGINE_PARTS = { components: ['chromium', 'webkit', 'visual'], 'preview-browser': ['chromium', 'webkit'] };
const ENGINE_OF = { 'e2e-chromium': 'chromium', 'e2e-webkit': 'webkit' };
/** The visual scene's baselines are darwin's, so its part runs on the Mac, which is the WebKit half. */
const HALF_OF = { visual: 'webkit' };
/** The parts of a list of tier ids, such as `components:chromium`, `components:webkit`, `components:visual`, `verify`. */
export const partsOf = tierIds => tierIds.flatMap(id => ENGINE_PARTS[id] ? ENGINE_PARTS[id].map(engine => `${id}:${engine}`) : [id]);
/** Which half a part runs on: `chromium`, `webkit`, or `any` for verify and smoke. */
const engineOfPart = part => { const engine = part.includes(':') ? part.split(':')[1] : ENGINE_OF[part] ?? 'any'; return HALF_OF[engine] ?? engine; };
/** The Playwright projects of an engine in the component config (`*chromium*`, `*webkit*` match their names). */
const componentProjects = engine => [`--project=*${engine}*`];
/** The preview tests of an engine, by name: every WebKit preview test names its engine; the others run in Chromium. */
const previewTests = engine => [engine === 'webkit' ? '--testNamePattern=webkit' : '--testNamePattern=^(?!.*webkit)'];
/**
 * The tiers to run on a machine that runs `browsers` (all, chromium or webkit), and the parts it leaves to another machine. With
 * `chromium`, the component and preview tiers run their Chromium part and e2e-webkit is left; with `webkit`, only the WebKit parts run.
 * `verify` and `smoke` need no browser engine of their own and run on the `chromium` side.
 */
export function scopeTiers(tiers, browsers = 'all') {
  if (!BROWSERS.includes(browsers)) throw new Error(`--browsers is one of ${BROWSERS.join(', ')}; got ${JSON.stringify(browsers)}.`);
  if (browsers === 'all') return { run: tiers, covers: partsOf(tiers.map(tier => tier.id)), deferred: [] };
  const run = [], covers = [], deferred = [];
  const runsHere = part => { const engine = engineOfPart(part); return engine === browsers || (engine === 'any' && browsers === 'chromium'); };
  for (const tier of tiers) {
    const parts = partsOf([tier.id]);
    const here = parts.filter(runsHere);
    deferred.push(...parts.filter(part => !runsHere(part)));
    if (!here.length) continue;
    covers.push(...here);
    if (!ENGINE_PARTS[tier.id]) { run.push(tier); continue; }
    const extra = tier.id === 'components' ? componentProjects(browsers) : previewTests(browsers);
    // A step of a part of its own (the visual scene) runs whole on its half; the others run this engine's projects or tests.
    const steps = tier.steps.filter(step => !step.part || runsHere(`${tier.id}:${step.part}`)).map(step => step.part ? step : { ...step, command: [...step.command, ...extra] });
    run.push({ ...tier, why: `${tier.why} (${browsers} part)`, steps });
  }
  return { run, covers, deferred };
}

/**
 * Whether gate receipts together cover a release: each one is for `head` (commit and tree) and `base`, all name the same planned tiers,
 * every tier they ran passed, and together they cover every part of the plan. Returns the reasons it does not, or an empty list.
 * A receipt is `{ version: 1, commit, tree, base, plan: [tier ids], covers: [parts], tiers: [{ tier, code }] }`.
 */
export function receiptProblems(receipts, { head, tree, base }) {
  if (!receipts.length) return ['No gate receipt was given.'];
  const problems = [];
  for (const [index, receipt] of receipts.entries()) {
    const name = receipt.path ?? `receipt ${index + 1}`;
    if (receipt.version !== 1) { problems.push(`${name}: not a version 1 gate receipt.`); continue; }
    if (receipt.commit !== head) problems.push(`${name}: for commit ${String(receipt.commit).slice(0, 8)}, not HEAD ${head.slice(0, 8)}.`);
    if (receipt.tree !== tree) problems.push(`${name}: for another tree than HEAD's.`);
    if (receipt.dirty) problems.push(`${name}: ran with uncommitted changes.`);
    if (receipt.base !== base) problems.push(`${name}: compared with ${receipt.base}, but the release base is now ${base}.`);
    const failed = (receipt.tiers ?? []).filter(tier => tier.code !== 0).map(tier => tier.tier);
    if (failed.length) problems.push(`${name}: ${failed.join(', ')} did not pass.`);
    const results = new Set((receipt.tiers ?? []).map(tier => tier.tier));
    if (results.has('smoke') && receipt.smoke?.profile !== 'codex') problems.push(`${name}: missing Codex smoke evidence.`);
    const unrecorded = [...new Set((receipt.covers ?? []).map(part => part.split(':')[0]))].filter(id => !results.has(id));
    if (unrecorded.length) problems.push(`${name}: covers ${unrecorded.join(', ')} but has no result for ${unrecorded.length > 1 ? 'them' : 'it'}.`);
  }
  const plans = new Set(receipts.map(receipt => JSON.stringify([...(receipt.plan ?? [])].sort())));
  if (plans.size > 1) problems.push('The receipts name different planned tiers.');
  const covered = new Set(receipts.flatMap(receipt => receipt.covers ?? []));
  const missing = partsOf(receipts[0].plan ?? []).filter(part => !covered.has(part));
  if (missing.length) problems.push(`No receipt covers ${missing.join(', ')}.`);
  return problems;
}

/** Below this share of its budget left, a timing that still passes is a warning, so a slow drift shows before it fails. */
export const HEADROOM_WARNING = 0.1;

/** Only the complete quick run with real Codex sessions can certify the smoke tier. */
export function smokeEvidence(report) {
  const ids = ['M1', 'M2', 'M4', 'M7'];
  if (report?.mode !== 'quick' || report.profile !== 'codex' || !report.sessions?.length ||
    !report.sessions.every(session => session.provider === 'codex' && session.released) ||
    !ids.every(id => report.scenarios?.some(item => item.scenario === id && item.status === 'passed'))) {
    throw new Error('Expected a passing Codex quick smoke report with all sessions released.');
  }
  return { profile: report.profile, scenarios: ids, sessions: report.sessions.length };
}

/**
 * The timing budgets a smoke report measured (each scenario's `measurements.budgets`, `{ check, label, valueMs, budgetMs }`), with
 * `headroom`, the share of the budget left. The budgets are product targets; the gate reports them and never changes them.
 */
export function timingBudgets(report) {
  return (report?.scenarios ?? []).flatMap(scenario => (scenario.measurements?.budgets ?? []).map(({ check, label, valueMs, budgetMs, samplesMs }) => ({
    scenario: scenario.scenario, check, label, valueMs, budgetMs, headroom: Math.round(((budgetMs - valueMs) / budgetMs) * 1000) / 1000, ...(samplesMs ? { samplesMs } : {}),
  })));
}

/** One line per budget, its value next to the budget, and a warning for each with less than `HEADROOM_WARNING` left. */
export function describeBudgets(budgets) {
  const name = item => `${item.scenario} ${item.check} (${item.label})`;
  const percent = share => `${Math.round(share * 1000) / 10}%`;
  return {
    lines: budgets.map(item => `  ${name(item)}: ${item.valueMs} ms of ${item.budgetMs} ms, ${percent(item.headroom)} headroom`),
    warnings: budgets.filter(item => item.headroom < HEADROOM_WARNING)
      .map(item => `WARNING: ${name(item)} has ${percent(item.headroom)} headroom, under ${percent(HEADROOM_WARNING)}: ${item.valueMs} ms of ${item.budgetMs} ms`),
  };
}

/** A timing that rose by more than this over the last release's, on the same machine, is a warning even with headroom left. */
export const BUDGET_RISE_WARNING_MS = 20;

/**
 * Each timing next to the last release's (matched by scenario, check and label), and a warning for each that rose by more than
 * `toleranceMs`, so a slow creep shows release by release before the budget fails.
 */
export function compareBudgets(budgets, previous, { release, toleranceMs = BUDGET_RISE_WARNING_MS } = {}) {
  const keyOf = item => `${item.scenario}\0${item.check}\0${item.label}`;
  const before = new Map((previous ?? []).map(item => [keyOf(item), item]));
  const name = item => `${item.scenario} ${item.check} (${item.label})`;
  const compared = budgets.flatMap(item => {
    const earlier = before.get(keyOf(item));
    return earlier ? [{ ...item, previousMs: earlier.valueMs, riseMs: item.valueMs - earlier.valueMs }] : [];
  });
  const signed = ms => `${ms >= 0 ? '+' : ''}${ms} ms`;
  return {
    compared,
    lines: compared.map(item => `  ${name(item)}: ${item.valueMs} ms, ${release ?? 'last release'} ${item.previousMs} ms, ${signed(item.riseMs)}`),
    warnings: compared.filter(item => item.riseMs > toleranceMs)
      .map(item => `WARNING: ${name(item)} rose ${item.riseMs} ms over ${release ?? 'the last release'} (${item.previousMs} -> ${item.valueMs} ms), more than ${toleranceMs} ms`),
  };
}
