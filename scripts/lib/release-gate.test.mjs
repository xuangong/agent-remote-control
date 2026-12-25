import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { compareBudgets, describeBudgets, describeGate, flowIdOf, partsOf, planGate, receiptProblems, relayDeployNeeded, releasedBase, scopeTiers, selectTiers, smokeEvidence, timingBudgets } from './release-gate.mjs';
import { flowDeadlineMs } from './test-tiers.mjs';
import { readModules } from './test-selection.mjs';

const root = join(import.meta.dirname, '../..');
const modules = [
  { name: 'controller', layer: 2, paths: ['packages/agent-controller/src/**'], flows: ['E1', 'E5'] },
  { name: 'provider-pi', layer: 3, paths: ['packages/agent-provider-pi/src/**'], flows: [] },
  { name: 'relay-core', layer: 2, paths: ['packages/agent-relay-core/src/**'], flows: ['E2'] },
  { name: 'client', layer: 2, paths: ['packages/agent-client/src/**'], flows: ['E2'] },
  { name: 'e2e', layer: 5, paths: ['packages/agent-e2e/**'], flows: ['E1', 'E2'] },
];
const packages = { 'packages/agent-relay-core': { name: 'r', script: 'test' }, 'packages/agent-controller': { name: 'c', script: 'test' }, 'packages/agent-provider-pi': { name: 'p', script: 'test' }, 'packages/agent-client': { name: 'k', script: 'test' } };
const flowFiles = ['e1-pair.e2e.ts', 'e2-send.e2e.ts', 'e2-multi.e2e.ts', 'e5-succession.e2e.ts', 'e14b-push.e2e.ts', 'e15-bots.e2e.ts', 'e15b-bot-thresholds.e2e.ts', 'page.ts'];
const plan = (changed, force) => planGate({ changed, files: changed, modules, packages, flowFiles, force });
const ids = result => result.tiers.map(tier => tier.id);
const commands = (result, id) => result.tiers.find(tier => tier.id === id).steps.map(step => step.command.join(' '));

test('the offline upgrade continuity check follows the workspace build even for a version-only release', () => {
  const release = plan(['packages/agent-controller/package.json']);
  assert.deepEqual(commands(release, 'verify'), ['pnpm verify', 'node scripts/controller-upgrade-continuity.mjs --workspace']);
});

test('a documentation or script change runs only verify', () => {
  assert.deepEqual(ids(plan(['docs/a.md', 'scripts/x.mjs', 'packages/agent-client/README.md'])), ['verify']);
});

test('the regenerated compatibility digest alone changes nothing', () => {
  assert.deepEqual(ids(plan(['packages/agent-relay-node/compatibility.json', 'packages/agent-controller/package.json'])), ['verify']);
});

test('a client change runs every tier, with smoke', () => {
  const result = plan(['packages/agent-client/src/a.ts']);
  assert.deepEqual(ids(result), ['verify', 'components', 'preview-browser', 'e2e-chromium', 'e2e-webkit', 'smoke']);
  assert.deepEqual(commands(result, 'e2e-chromium'), ['pnpm test:e2e:flows']);
  assert.equal(result.tiers.find(tier => tier.id === 'e2e-webkit').steps[0].env.E2E_BROWSER, 'webkit');
});

test('daily flows allow a full single-worker run while both release browsers retain both ten-minute deadlines', () => {
  const result = plan(['packages/agent-client/src/a.ts']);
  for (const browser of ['chromium', 'webkit']) {
    assert.equal(flowDeadlineMs({ E2E_BROWSER: browser }), 40 * 60_000);
    const tier = result.tiers.find(item => item.id === `e2e-${browser}`);
    assert.equal(tier.deadlineMs, 600_000);
    assert.equal(flowDeadlineMs(tier.steps[0].env), 600_000);
  }
});

test('smoke changes exercise the gate itself, with journals and Codex on every step', () => {
  assert.ok(ids(plan(['packages/agent-e2e/smoke/scenarios/m1-bad-network.ts'])).includes('smoke'));
  const smoke = plan(['packages/agent-client/src/a.ts']).tiers.find(tier => tier.id === 'smoke');
  assert.deepEqual(smoke.steps.map(step => step.command.join(' ')), ['pnpm local up', 'pnpm smoke:quick']);
  for (const step of smoke.steps) assert.deepEqual(step.env, { ARC_LOCAL_JOURNALS: '1', ARC_LOCAL_CODEX_ONLY: '1' });
});

test('a Relay change runs the flows of its modules and smoke, no component or preview tier; a protocol change runs the browser tiers without smoke', () => {
  const relay = plan(['packages/agent-relay-core/src/a.ts']);
  assert.deepEqual(ids(relay), ['verify', 'e2e-chromium', 'e2e-webkit', 'smoke']);
  assert.deepEqual(commands(relay, 'e2e-chromium'), ['pnpm test:e2e:flows flows/e2-']);
  const protocol = ids(plan(['packages/agent-remote-protocol/src/a.ts']));
  assert.deepEqual(protocol, ['verify', 'components', 'preview-browser', 'e2e-chromium', 'e2e-webkit']);
});

test('a Controller-only change runs no component or preview tier, and only the flows of its modules', () => {
  const result = plan(['packages/agent-controller/src/a.ts']);
  assert.deepEqual(ids(result), ['verify', 'e2e-chromium', 'e2e-webkit']);
  assert.deepEqual(commands(result, 'e2e-chromium'), ['pnpm test:e2e:flows flows/e1- flows/e5-']);
});

test('a Controller change that no flow exercises skips the flow tiers', () => {
  const result = plan(['packages/agent-provider-pi/src/a.ts']);
  assert.deepEqual(ids(result), ['verify']);
  assert.match(describeGate(result, { base: 'b', head: 'h' }), /skip e2e-chromium +no flow exercises/);
});

test('a changed flow file runs itself; flow support code runs every flow', () => {
  assert.deepEqual(commands(plan(['packages/agent-e2e/flows/e14b-push.e2e.ts']), 'e2e-chromium'), ['pnpm test:e2e:flows flows/e14b-']);
  assert.deepEqual(commands(plan(['packages/agent-e2e/flows/page.ts']), 'e2e-chromium'), ['pnpm test:e2e:flows']);
  assert.deepEqual(commands(plan(['packages/agent-e2e/stack/a.ts']), 'e2e-webkit'), ['pnpm test:e2e:flows']);
});

test('a root manifest change and --full run everything', () => {
  assert.deepEqual(ids(plan(['pnpm-lock.yaml'])), ['verify', 'components', 'preview-browser', 'e2e-chromium', 'e2e-webkit']);
  assert.deepEqual(ids(plan([], true)), ['verify', 'components', 'preview-browser', 'e2e-chromium', 'e2e-webkit', 'smoke']);
});

test('every plan starts with verify and says why each tier runs', () => {
  const result = plan(['packages/agent-controller/src/a.ts']);
  assert.equal(ids(result)[0], 'verify');
  assert.match(describeGate(result, { base: 'v1', head: 'h' }), /run {2}e2e-chromium .*Controller changed: flows E1, E5/);
});

test('the Relay redeploys with the website, the Relay or the protocol, not with the Controller', () => {
  assert.equal(relayDeployNeeded(['packages/agent-remote-lab/src/a.tsx']), true);
  assert.equal(relayDeployNeeded(['packages/agent-relay-cloudflare/src/worker.ts']), true);
  assert.equal(relayDeployNeeded(['packages/agent-controller/src/a.ts', 'packages/agent-provider-pi/src/a.ts', 'docs/a.md']), false);
});

test('every flow file is named by a module in modules.json, and every named flow has a file', () => {
  const files = readdirSync(join(root, 'packages/agent-e2e/flows')).filter(name => flowIdOf(name));
  const fileIds = new Set(files.map(flowIdOf));
  const named = new Set(readModules(root).filter(module => module.name !== 'e2e').flatMap(module => module.flows ?? []));
  const unnamed = files.filter(name => !named.has(flowIdOf(name))).map(name => `${flowIdOf(name)} (packages/agent-e2e/flows/${name})`);
  assert.deepEqual(unnamed, [], 'add the new flow to the flows of the modules it exercises in architecture/modules.json');
  assert.deepEqual([...named].filter(id => !fileIds.has(id)), [], 'a module names a flow that has no file');
  assert.ok(readFileSync(join(root, 'packages/agent-e2e/vitest.e2e.config.ts'), 'utf8').includes('flows/**/*.e2e.ts'));
});

const wideChange = () => planGate({ changed: ['packages/agent-client/src/a.ts'], files: [], modules, packages: [], flowFiles: [], force: false });
const tierIds = tiers => tiers.map(tier => tier.id);

test('--from runs the plan from that tier on and lists the earlier tiers as skipped', () => {
  const plan = wideChange();
  const { run, skipped } = selectTiers(plan, { from: 'preview-browser' });
  assert.deepEqual(tierIds(run), tierIds(plan.tiers).slice(tierIds(plan.tiers).indexOf('preview-browser')));
  assert.deepEqual(skipped, [{ tier: 'verify', why: '--from' }, { tier: 'components', why: '--from' }]);
});

test('--from a tier the plan lacks still skips what precedes it in the tier order', () => {
  const plan = wideChange();
  const { run } = selectTiers({ tiers: plan.tiers.filter(tier => tier.id !== 'e2e-chromium') }, { from: 'e2e-chromium' });
  assert.deepEqual(tierIds(run), ['e2e-webkit', 'smoke'].filter(id => tierIds(plan.tiers).includes(id)));
});

test('--only runs just the named tiers; no option runs the whole plan', () => {
  const plan = wideChange();
  assert.deepEqual(tierIds(selectTiers(plan, { only: 'verify, e2e-webkit' }).run), ['verify', 'e2e-webkit']);
  assert.equal(selectTiers(plan, {}).run, plan.tiers);
  assert.deepEqual(selectTiers(plan, {}).skipped, []);
});

test('unknown tier names and --from with --only are refused', () => {
  const plan = wideChange();
  assert.throws(() => selectTiers(plan, { from: 'e2e' }), /Unknown tier "e2e"/);
  assert.throws(() => selectTiers(plan, { only: 'verify,nope' }), /Unknown tier "nope"/);
  assert.throws(() => selectTiers(plan, { from: 'verify', only: 'verify' }), /not both/);
});

/** A git stub over tags per pattern and commit times per tag. */
const gitStub = ({ controller = '', relay = '', times = {} }) => (...args) => {
  if (args[0] === 'tag') return args[2] === 'controller-v*' ? controller : relay;
  if (args[0] === 'log') return String(times[args[3].replace('^{commit}', '')] ?? 0);
  return null;
};

test('a Controller-only release cannot hide site or Relay changes since the last deployment', () => {
  const tags = { controller: 'controller-v0.3.9\ncontroller-v0.3.8', relay: 'relay-deployed-20261126\nrelay-deployed-20261120' };
  assert.equal(releasedBase(gitStub({ ...tags, times: { 'controller-v0.3.9': 10, 'relay-deployed-20261126': 20 } })), 'relay-deployed-20261126');
  assert.equal(releasedBase(gitStub({ ...tags, times: { 'controller-v0.3.9': 30, 'relay-deployed-20261126': 20 } })), 'relay-deployed-20261126');
});

test('the base is whichever kind of tag exists, or nothing', () => {
  assert.equal(releasedBase(gitStub({ controller: 'controller-v0.3.9' })), 'controller-v0.3.9');
  assert.equal(releasedBase(gitStub({ relay: 'relay-deployed-1' })), 'relay-deployed-1');
  assert.equal(releasedBase(gitStub({})), undefined);
  assert.equal(releasedBase(gitStub({ controller: 'controller-v0.3.9' }), { exclude: 'controller-v0.3.9' }), undefined);
});

test('the bot flows run in Chromium only: WebKit drops them from a selection and has no tier when nothing else is selected', () => {
  const bots = (changed) => planGate({ changed, files: changed, modules: [...modules, { name: 'bots', layer: 2, paths: ['packages/agent-bots/**'], flows: ['E15', 'E15b'] }, { name: 'mixed', layer: 2, paths: ['packages/agent-mixed/**'], flows: ['E2', 'E15'] }], packages: { ...packages, 'packages/agent-bots': { name: 'b', script: 'test' }, 'packages/agent-mixed': { name: 'm', script: 'test' } }, flowFiles });
  const only = bots(['packages/agent-bots/a.ts']);
  assert.deepEqual(ids(only), ['verify', 'e2e-chromium']);
  assert.deepEqual(commands(only, 'e2e-chromium'), ['pnpm test:e2e:flows flows/e15- flows/e15b-']);
  const mixed = bots(['packages/agent-mixed/a.ts']);
  assert.deepEqual(commands(mixed, 'e2e-chromium'), ['pnpm test:e2e:flows flows/e15- flows/e2-']);
  assert.deepEqual(commands(mixed, 'e2e-webkit'), ['pnpm test:e2e:flows flows/e2-']);
});

test('a Linux machine without WebKit runs every Chromium part and leaves the WebKit parts', () => {
  const { run, covers, deferred } = scopeTiers(plan([], true).tiers, 'chromium');
  assert.deepEqual(run.map(tier => tier.id), ['verify', 'components', 'preview-browser', 'e2e-chromium', 'smoke']);
  const components = run.find(tier => tier.id === 'components').steps;
  assert.equal(components.length, 3);
  for (const step of components) assert.deepEqual(step.command.slice(-2), ['--grep-invert=visual surfaces ', '--project=*chromium*']);
  assert.deepEqual(run.find(tier => tier.id === 'preview-browser').steps[0].command.slice(-1), ['--testNamePattern=^(?!.*webkit)']);
  assert.deepEqual(deferred, ['components:webkit', 'components:visual', 'preview-browser:webkit', 'e2e-webkit']);
  assert.deepEqual([...covers, ...deferred].sort(), partsOf(plan([], true).tiers.map(tier => tier.id)).sort());
});

test('the Mac with --browsers webkit runs only the WebKit parts, and all is the whole plan unchanged', () => {
  const full = plan([], true).tiers;
  const webkit = scopeTiers(full, 'webkit');
  assert.deepEqual(webkit.run.map(tier => tier.id), ['components', 'preview-browser', 'e2e-webkit']);
  assert.deepEqual(webkit.covers, ['components:webkit', 'components:visual', 'preview-browser:webkit', 'e2e-webkit']);
  assert.deepEqual(webkit.run[1].steps[0].command.slice(-1), ['--testNamePattern=webkit']);
  // The Mac also runs the visual scene on Chromium against the darwin baselines, whole, failing on a missing baseline.
  const [shard, , , visual] = webkit.run[0].steps;
  assert.deepEqual(shard.command.slice(-1), ['--project=*webkit*']);
  assert.deepEqual(visual.command, ['pnpm', 'test:components', 'e2e/components/visual-surfaces.spec.ts', '--project=chromium-desktop', '--update-snapshots=none']);
  assert.deepEqual(visual.env, { ARC_VISUAL_BASELINES: 'required' });
  assert.deepEqual(scopeTiers(full, 'all').run, full);
  assert.throws(() => scopeTiers(full, 'firefox'), /--browsers is one of all, chromium, webkit/);
});

const receiptOf = (browsers, patch = {}) => {
  const tiers = plan([], true).tiers;
  const { run, covers } = scopeTiers(tiers, browsers);
  return { version: 1, commit: 'c1', tree: 't1', dirty: false, base: 'controller-v0.3.38', plan: tiers.map(tier => tier.id), covers, smoke: { profile: 'codex' }, tiers: run.map(tier => ({ tier: tier.id, code: 0 })), ...patch };
};
const at = { head: 'c1', tree: 't1', base: 'controller-v0.3.38' };

test('a Linux receipt and a Mac WebKit receipt together cover a full plan; either alone does not', () => {
  assert.deepEqual(receiptProblems([receiptOf('chromium'), receiptOf('webkit')], at), []);
  assert.deepEqual(receiptProblems([receiptOf('all')], at), []);
  assert.deepEqual(receiptProblems([receiptOf('chromium')], at), ['No receipt covers components:webkit, components:visual, preview-browser:webkit, e2e-webkit.']);
  assert.deepEqual(receiptProblems([receiptOf('webkit')], at), ['No receipt covers verify, components:chromium, preview-browser:chromium, e2e-chromium, smoke.']);
});

test('a receipt of another commit, tree or base, a failed tier, uncommitted changes or a different plan is refused with the reason', () => {
  const problems = receiptProblems([receiptOf('chromium', { commit: 'c0', tree: 't0', base: 'controller-v0.3.37', dirty: true, tiers: [{ tier: 'verify', code: 1 }], path: 'linux.json' }),
    receiptOf('webkit', { plan: ['verify'] })], at);
  assert.deepEqual(problems.slice(0, 5), ['linux.json: for commit c0, not HEAD c1.', "linux.json: for another tree than HEAD's.", 'linux.json: ran with uncommitted changes.',
    'linux.json: compared with controller-v0.3.37, but the release base is now controller-v0.3.38.', 'linux.json: verify did not pass.']);
  assert.ok(problems.includes('The receipts name different planned tiers.'));
  assert.deepEqual(receiptProblems([], at), ['No gate receipt was given.']);
  assert.equal(receiptProblems([{ version: 2 }], at)[0], 'receipt 1: not a version 1 gate receipt.');
});

test('a receipt that claims a part without a result for its tier is refused', () => {
  const linux = receiptOf('chromium', { path: 'linux.json' });
  const missing = { ...linux, tiers: linux.tiers.filter(tier => tier.tier !== 'smoke') };
  assert.deepEqual(receiptProblems([missing, receiptOf('webkit')], at), ['linux.json: covers smoke but has no result for it.']);
});

test('the timing budgets of a smoke report are listed with their headroom, and a value within 10 percent of its budget is a warning', () => {
  const report = { scenarios: [
    { scenario: 'M1', measurements: { budgets: [
      { check: 'first-paint-from-device-store', label: 'revisit, claude 300 ms 2%', valueMs: 296, budgetMs: 300 },
      { check: 'first-paint-from-device-store', label: 'revisit, codex 300 ms 2%', valueMs: 120, budgetMs: 300 },
      { check: 'first-paint-from-device-store', label: 'revisit, codex 50 ms 2%', valueMs: 270, budgetMs: 300 }] } },
    { scenario: 'M2', measurements: {} }] };
  const budgets = timingBudgets(report);
  assert.deepEqual(budgets.map(item => [item.scenario, item.valueMs, item.budgetMs, item.headroom]), [['M1', 296, 300, 0.013], ['M1', 120, 300, 0.6], ['M1', 270, 300, 0.1]]);
  const { lines, warnings } = describeBudgets(budgets);
  assert.equal(lines[0], '  M1 first-paint-from-device-store (revisit, claude 300 ms 2%): 296 ms of 300 ms, 1.3% headroom');
  assert.deepEqual(warnings, ['WARNING: M1 first-paint-from-device-store (revisit, claude 300 ms 2%) has 1.3% headroom, under 10%: 296 ms of 300 ms']);
  assert.deepEqual(timingBudgets(undefined), []);
  assert.deepEqual(describeBudgets([]), { lines: [], warnings: [] });
});

test('each timing is compared with the last release, and a rise over 20 ms is a warning', () => {
  const at = (label, valueMs) => ({ scenario: 'M1', check: 'first-paint-from-device-store', label, valueMs, budgetMs: 300 });
  const previous = [at('claude 300 ms 2% loss', 261), at('codex 300 ms 2% loss', 266)];
  const now = [at('claude 300 ms 2% loss', 285), at('codex 300 ms 2% loss', 286), at('claude 1500 ms 10% loss', 280)];
  const { compared, lines, warnings } = compareBudgets(now, previous, { release: 'controller-v0.3.49' });
  assert.deepEqual(compared.map(item => [item.label, item.previousMs, item.riseMs]), [['claude 300 ms 2% loss', 261, 24], ['codex 300 ms 2% loss', 266, 20]]);
  assert.equal(lines[0], '  M1 first-paint-from-device-store (claude 300 ms 2% loss): 285 ms, controller-v0.3.49 261 ms, +24 ms');
  assert.deepEqual(warnings, ['WARNING: M1 first-paint-from-device-store (claude 300 ms 2% loss) rose 24 ms over controller-v0.3.49 (261 -> 285 ms), more than 20 ms']);
  assert.deepEqual(compareBudgets(now, undefined).compared, []);
  const median = timingBudgets({ scenarios: [{ scenario: 'M1', measurements: { budgets: [{ ...at('claude 300 ms 2% loss', 270), samplesMs: [262, 270, 301, 255, 274] }] } }] });
  assert.deepEqual(median.map(item => [item.valueMs, item.samplesMs]), [[270, [262, 270, 301, 255, 274]]]);
  assert.equal(compareBudgets([at('claude 300 ms 2% loss', 250)], previous).lines[0], '  M1 first-paint-from-device-store (claude 300 ms 2% loss): 250 ms, last release 261 ms, -11 ms');
});

test('smoke receipts require the passing Codex quick run and released sessions', () => {
  const scenarios = ['M1', 'M2', 'M4', 'M7'].map(scenario => ({ scenario, status: 'passed' }));
  const report = { mode: 'quick', profile: 'codex', sessions: [{ provider: 'codex', released: true }], scenarios };
  assert.deepEqual(smokeEvidence(report), { profile: 'codex', sessions: 1, scenarios: ['M1', 'M2', 'M4', 'M7'] });
  for (const patch of [{ profile: 'mixed' }, { sessions: [] }, { sessions: [{ provider: 'claude', released: true }] }, { sessions: [{ provider: 'codex', released: false }] },
    { scenarios: scenarios.slice(1) }, { scenarios: [...scenarios.slice(1), { scenario: 'M1', status: 'not_exercised' }] }]) {
    assert.throws(() => smokeEvidence({ ...report, ...patch }), /Codex/);
  }
  assert.match(receiptProblems([receiptOf('all', { smoke: undefined })], at)[0], /Codex/);
});
