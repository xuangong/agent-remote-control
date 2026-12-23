import { createHash } from 'node:crypto';
import { checkRelayReview, runReviewedRelayDeploy } from './reviewed-relay-deploy.mjs';
import { initialDrainBinding } from '../../packages/agent-relay-cloudflare/scripts/initial-team-drain.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { assetsOf, deployedWorkerVersion, lastWorkerVersion, RELEASED_FILES, Refusal, relayDeployedTag, runRelayDeploy, runRelease, STEPS } from './release-controller.mjs';

const OLD = '11111111-1111-4111-8111-111111111111';
const NEW = '22222222-2222-4222-8222-222222222222';
const LISTING = `Created: x\nVersion(s):  (100%) ${OLD}\n`;

/** A repository stub: git answers from `repo`, every effect is recorded in `calls`. */
function harness({ repo = {}, yes = true, dry = false, changed = ['packages/agent-controller/src/a.ts'], listing = LISTING, deployOutput = `Current Version ID: ${NEW}`, missing = [], releaseExists = false, files = {} } = {}) {
  const facts = { branch: 'main', dirty: '', head: 'aaa', origin: 'aaa', subject: 'feat: x', tags: 'controller-v0.3.8\ncontroller-v0.3.7', relayTags: '', times: {}, ...repo };
  const calls = []; const fetches = []; const lines = []; let state = {}; let version = '0.3.8';
  const ctx = {
    dry, log: line => lines.push(line),
    read(argv) {
      const key = argv.join(' ');
      if (key === 'git rev-parse --abbrev-ref HEAD') return { status: 0, stdout: facts.branch };
      if (key.startsWith('git status')) return { status: 0, stdout: facts.dirty };
      if (key === 'git fetch --tags origin') { fetches.push(1); return { status: facts.fetchStatus ?? 0, stdout: '' }; }
      if (key === 'git rev-parse HEAD') return { status: 0, stdout: facts.head };
      if (key === 'git rev-parse HEAD^{tree}') return { status: 0, stdout: `tree-${facts.head}` };
      if (key === 'git rev-parse origin/main') return { status: 0, stdout: facts.origin };
      if (key.startsWith('git log -1 --format=%ct')) return { status: 0, stdout: String(facts.times[argv[4].replace('^{commit}', '')] ?? 0) };
      if (key.startsWith('git log')) return { status: 0, stdout: facts.subject };
      if (key.startsWith('git tag --list relay-deployed-*')) return { status: 0, stdout: facts.relayTags };
      if (key.startsWith('git tag --list')) return { status: 0, stdout: facts.tags };
      if (key.startsWith('git diff')) return { status: 0, stdout: changed.join('\n') };
      if (key.startsWith('gh release view')) return { status: releaseExists ? 0 : 1, stdout: '' };
      throw new Error(`unexpected read ${key}`);
    },
    exec(argv, extra) { calls.push({ argv: argv.join(' '), env: extra?.env }); if (argv[1] === 'commit') { facts.subject = argv[3]; facts.head = 'bbb'; } if (argv[1] === 'push') facts.origin = facts.head; },
    capture(argv) { calls.push({ argv: argv.join(' ') }); return argv.includes('list') ? listing : deployOutput; },
    confirm: async () => yes,
    state: { get: () => state, set: patch => { state = { ...state, ...patch }; } },
    exists: path => !missing.some(name => path.endsWith(name)),
    readText: path => files[path],
    now: () => new Date('2026-11-26T10:00:00Z'),
    readVersion: () => version, writeVersion: next => { version = next; calls.push({ argv: `write version ${next}` }); },
  };
  return { ctx, calls, fetches, lines, facts, commands: () => calls.map(call => call.argv), get state() { return state; } };
}
const options = { version: '0.3.9', summary: 'bots get tools' };

test('parses the Worker version from deployment listings and deploy output', () => {
  assert.equal(lastWorkerVersion(`Version(s):  (100%) ${OLD}\nVersion(s):  (100%) ${NEW}`), NEW);
  assert.equal(lastWorkerVersion('nothing'), undefined);
  assert.equal(deployedWorkerVersion(`Uploaded\nCurrent Version ID: ${NEW}\n`), NEW);
});

test('a full release runs the steps in order and takes the rollback target before the deploy', async () => {
  const h = harness({ changed: ['packages/agent-remote-lab/src/a.tsx'] });
  await runRelease(h.ctx, options);
  const commands = h.commands();
  const order = ['write version 0.3.9', 'pnpm install --lockfile-only', 'pnpm compatibility:update', 'pnpm compatibility:check', 'git commit', 'pnpm gate:release', 'git push origin main',
    'wrangler deployments list', 'pnpm build:relay', 'run build', 'wrangler deploy', 'scripts/deploy-readiness.mjs', 'pnpm build:agent-remote-controller', 'scripts/controller-release.mjs', 'gh release create'];
  let at = -1;
  for (const part of order) { const next = commands.findIndex((command, index) => index > at && command.includes(part)); assert.ok(next > at, `${part} after ${commands[at]}`); at = next; }
  assert.ok(commands.includes(`git commit --message release: Controller 0.3.9 (bots get tools) -- ${RELEASED_FILES.join(' ')}`));
  assert.match(commands.find(command => command.includes('deploy-readiness')), new RegExp(`--version ${NEW} --deployed-at 2026-11-26T10:00:00.000Z --deadline-seconds 480 --interval-seconds 15`));
  const release = commands.find(command => command.startsWith('gh release create'));
  for (const name of assetsOf('0.3.9')) assert.ok(release.includes(`dist/agent-remote-controller/${name}`));
  assert.match(release, /controller-v0\.3\.9 .*--target bbb --title Controller 0\.3\.9 --notes bots get tools$/);
  assert.equal(h.state.rollback, OLD);
  assert.deepEqual(h.state.done, STEPS);
  assert.match(h.lines.join('\n'), new RegExp(`Previous Worker version ${OLD}[^]*Verify recovery compatibility[^]*business recovery unverified`));
});

test('the Relay deploy is skipped, and said so, when only the Controller changed', async () => {
  const h = harness();
  await runRelease(h.ctx, options);
  assert.ok(!h.commands().some(command => command.includes('wrangler') || command.includes('build:relay')));
  assert.match(h.lines.join('\n'), /Relay deploy skipped: nothing the Relay or the website ships changed since controller-v0\.3\.8/);
  assert.ok(h.commands().some(command => command.startsWith('gh release create')));
});

test('refuses off main, with a dirty tree, or behind origin, before changing anything', async () => {
  for (const repo of [{ branch: 'feat/x' }, { dirty: ' M a.ts' }, { origin: 'zzz' }]) {
    const h = harness({ repo });
    await assert.rejects(runRelease(h.ctx, options), error => error instanceof Refusal && /^a\. preconditions refused/.test(error.message));
    assert.deepEqual(h.calls, []);
  }
});

test('fetches tags first and refuses, changing nothing, when the fetch fails', async () => {
  const ok = harness();
  await runRelease(ok.ctx, options);
  assert.equal(ok.fetches.length, 1);
  const failed = harness({ repo: { fetchStatus: 1 } });
  await assert.rejects(runRelease(failed.ctx, options), /a\. preconditions refused: `git fetch --tags origin` failed/);
  assert.equal(failed.fetches.length, 1);
  assert.deepEqual(failed.calls, []);
});

test('refuses a bad version and a missing summary', async () => {
  await assert.rejects(runRelease(harness().ctx, { version: 'v1' }), /must look like 1\.2\.3/);
  const h = harness();
  await assert.rejects(runRelease(h.ctx, { version: '0.3.9' }), /--summary/);
  assert.deepEqual(h.calls, []);
});

test('each external effect needs confirmation; without it nothing is pushed, deployed or released', async () => {
  const h = harness({ yes: false });
  await assert.rejects(runRelease(h.ctx, options), /d\. push needs confirmation: pass --yes/);
  assert.ok(!h.commands().some(command => command.startsWith('git push')));
  assert.deepEqual(h.state.done, ['preconditions', 'bump', 'gate']);
});

test('--gate-passed skips the gate run and a missing log is refused', async () => {
  const h = harness();
  await runRelease(h.ctx, { ...options, gatePassed: 'gate.log' });
  assert.ok(!h.commands().includes('pnpm gate:release'));
  const missing = harness({ missing: ['gate.log'] });
  await assert.rejects(runRelease(missing.ctx, { ...options, gatePassed: 'gate.log' }), /gate log gate\.log does not exist/);
});

test('--gate-passed with a Linux and a Mac receipt of the release commit skips the gate; one that misses WebKit or is of another commit is refused', async () => {
  const receipt = (covers, patch = {}) => JSON.stringify({ version: 1, commit: 'bbb', tree: 'tree-bbb', dirty: false, base: 'controller-v0.3.8', plan: ['verify', 'e2e-chromium', 'e2e-webkit'], covers,
    tiers: covers.map(tier => ({ tier, code: 0 })), ...patch });
  const files = { 'linux.json': receipt(['verify', 'e2e-chromium']), 'mac.json': receipt(['e2e-webkit']), 'old.json': receipt(['e2e-webkit'], { commit: 'aaa', tree: 'tree-aaa' }) };
  const both = harness({ files });
  await runRelease(both.ctx, { ...options, gatePassed: 'linux.json,mac.json' });
  assert.ok(!both.commands().includes('pnpm gate:release'));
  await assert.rejects(runRelease(harness({ files }).ctx, { ...options, gatePassed: 'linux.json' }), /No receipt covers e2e-webkit/);
  await assert.rejects(runRelease(harness({ files }).ctx, { ...options, gatePassed: 'linux.json,old.json' }), /old\.json: for commit aaa, not HEAD bbb/);
  await assert.rejects(runRelease(harness({ files }).ctx, { ...options, gatePassed: 'linux.json,gate.log' }), /receipts or one gate log, not both/);
});

test("the release uploads the timings its receipts kept, per platform, as timing-baseline.json; a release whose receipts kept none has no such asset", async () => {
  const budgets = ms => [{ scenario: 'M1', check: 'first-paint-from-device-store', label: 'codex 300 ms 2% loss', valueMs: ms, budgetMs: 300 }];
  const receipt = (covers, patch = {}) => JSON.stringify({ version: 1, commit: 'bbb', tree: 'tree-bbb', dirty: false, base: 'controller-v0.3.8', plan: ['verify', 'smoke', 'e2e-webkit'], covers,
    smoke: covers.includes('smoke') ? { profile: 'codex', scenarios: ['M1', 'M2', 'M4', 'M7'], sessions: 3 } : undefined, tiers: covers.map(tier => ({ tier, code: 0 })), ...patch });
  const files = { 'linux.json': receipt(['verify', 'smoke'], { budgets: budgets(276), machine: { platform: 'linux' }, finishedAt: '2026-12-12T01:00:00Z' }), 'mac.json': receipt(['e2e-webkit'], { budgets: [], machine: { platform: 'darwin' } }) };
  const h = harness({ files });
  const written = {};
  h.ctx.writeText = (path, text) => { written[path] = JSON.parse(text); };
  await runRelease(h.ctx, { ...options, gatePassed: 'linux.json,mac.json' });
  assert.deepEqual(written['dist/agent-remote-controller/timing-baseline.json'], { version: 1, release: 'controller-v0.3.9', commit: 'bbb', platforms: { linux: { budgets: budgets(276), finishedAt: '2026-12-12T01:00:00Z' } } });
  assert.match(h.commands().find(command => command.startsWith('gh release create')), /dist\/agent-remote-controller\/timing-baseline\.json --target bbb/);
  const none = harness({ files: { 'linux.json': receipt(['verify', 'smoke']), 'mac.json': receipt(['e2e-webkit']) } });
  none.ctx.writeText = () => assert.fail('no baseline to write');
  await runRelease(none.ctx, { ...options, gatePassed: 'linux.json,mac.json' });
  assert.ok(!none.commands().find(command => command.startsWith('gh release create')).includes('timing-baseline'));
  assert.match(none.lines.join('\n'), /controller-v0\.3\.9 has no timing-baseline\.json/);
});

test('a rerun skips finished steps and continues where it stopped', async () => {
  const h = harness({ yes: false });
  await assert.rejects(runRelease(h.ctx, options));
  const before = h.calls.length;
  const again = { ...h.ctx, confirm: async () => true };
  await runRelease(again, options);
  const rerun = h.commands().slice(before);
  assert.ok(!rerun.some(command => command.includes('write version') || command === 'pnpm gate:release'));
  assert.ok(rerun.includes('git push origin main') && rerun.some(command => command.startsWith('gh release create')));
  assert.match(h.lines.join('\n'), /b\. bump: already done, skipped/);
});

test('refuses the release step when the tag exists or the assets are missing', async () => {
  const exists = harness({ releaseExists: true });
  await assert.rejects(runRelease(exists.ctx, options), /controller-v0\.3\.9 already exists/);
  const missing = harness({ missing: ['install.sh'] });
  await assert.rejects(runRelease(missing.ctx, options), /did not produce: install\.sh/);
  assert.ok(!missing.commands().some(command => command.startsWith('gh release create')));
});

test('a deploy whose version cannot be read stops before readiness', async () => {
  const h = harness({ changed: ['packages/agent-relay-core/src/a.ts'], deployOutput: 'no id here' });
  await assert.rejects(runRelease(h.ctx, options), /Could not read the new Version ID/);
  assert.ok(!h.commands().some(command => command.includes('deploy-readiness')));
});

test('--dry-run prints the effects, runs none, and does not record progress', async () => {
  const h = harness({ dry: true, repo: { branch: 'feat/x' }, yes: false, changed: ['packages/agent-relay-core/src/a.ts'] });
  await runRelease(h.ctx, options);
  assert.match(h.lines.join('\n'), /would refuse: A release runs on main/);
  assert.deepEqual(h.state, {});
  assert.ok(h.commands().includes('git push origin main'));
});

test('both previews on main use only local refs and report no deployment', async () => {
  for (const run of [runRelayDeploy, ctx => runRelease(ctx, options)]) {
    const h = harness({ dry: true });
    await run(h.ctx);
    assert.deepEqual(h.fetches, []);
    assert.match(h.lines.at(-1), /local refs only. No release or deployment performed/);
  }
});

test('names the deploy tag by UTC time', () => {
  assert.equal(relayDeployedTag(new Date('2026-11-26T10:05:09.123Z')), 'relay-deployed-20261126100509');
});

test('a Relay deploy in a release tags the deployed commit and pushes the tag after readiness', async () => {
  const h = harness({ changed: ['packages/agent-relay-core/src/a.ts'] });
  await runRelease(h.ctx, options);
  const commands = h.commands();
  const ready = commands.findIndex(command => command.includes('deploy-readiness'));
  assert.equal(commands[ready + 1], 'git tag relay-deployed-20261126100000 bbb');
  assert.equal(commands[ready + 2], 'git push origin relay-deployed-20261126100000');
  assert.equal(h.state.relayTag, 'relay-deployed-20261126100000');
});

test('no deploy tag when readiness fails or the deploy is skipped', async () => {
  const skipped = harness();
  await runRelease(skipped.ctx, options);
  assert.ok(!skipped.commands().some(command => command.startsWith('git tag')));
  const failed = harness({ changed: ['packages/agent-relay-core/src/a.ts'], deployOutput: 'no id here' });
  await assert.rejects(runRelease(failed.ctx, options));
  assert.ok(!failed.commands().some(command => command.startsWith('git tag')));
});

test('the deploy skip compares with a newer relay-deployed tag instead of the Controller tag', async () => {
  const h = harness({ repo: { relayTags: 'relay-deployed-20261125000000', times: { 'controller-v0.3.8': 100, 'relay-deployed-20261125000000': 200 } } });
  await runRelease(h.ctx, options);
  assert.match(h.lines.join('\n'), /nothing the Relay or the website ships changed since relay-deployed-20261125000000/);
});

test('deploy:relay runs only the deploy step with its confirmation and tags the commit', async () => {
  const h = harness();
  await runRelayDeploy(h.ctx);
  const commands = h.commands();
  assert.deepEqual(commands.map(command => command.split(' ').slice(0, 2).join(' ')).filter(command => !command.startsWith('pnpm --filter')), ['pnpm build:relay', 'node scripts/deploy-readiness.mjs', 'git tag', 'git push']);
  assert.ok(commands.some(command => command.includes('wrangler deployments list')) && commands.some(command => command.endsWith('wrangler deploy')));
  assert.equal(h.fetches.length, 1);
  assert.ok(commands.includes('git tag relay-deployed-20261126100000 aaa'));
  assert.match(h.lines.join('\n'), new RegExp(`Previous Worker version ${OLD}[^]*business recovery unverified`));
});

test('deploy:relay refuses off main, without confirmation, and under --dry-run runs nothing', async () => {
  const off = harness({ repo: { branch: 'feat/x' } });
  await assert.rejects(runRelayDeploy(off.ctx), Refusal);
  assert.deepEqual(off.calls, []);
  const declined = harness({ yes: false });
  await assert.rejects(runRelayDeploy(declined.ctx), /needs confirmation/);
  assert.deepEqual(declined.calls, []);
  const dry = harness({ dry: true });
  await runRelayDeploy(dry.ctx);
  assert.ok(dry.commands().some(command => command.startsWith('git tag relay-deployed-')));
  assert.deepEqual(dry.state, {});
});

function cutover() {
  const target = { worker: 'example', origin: 'https://relay.example', config: 'wrangler.journals-enabled.jsonc' };
  const selected = { host: 'a'.repeat(64), installation: 'b'.repeat(64) };
  const other = { host: 'c'.repeat(64), installation: 'd'.repeat(64) };
  const scope = { count: 1, writers: [selected] };
  const snapshot = { ...target, count: 2, complete: true, hosts: [selected, other].map((row, i) =>
    ({ ...row, affected: i === 0, state: i === 0 ? 'offline' : 'online', build: 'e'.repeat(64) })) };
  const binding = initialDrainBinding(scope);
  const plan = { target, snapshot, scope, forward: { ...target, binding }, recovery: { ...target, binding } };
  const config = { name: target.worker, vars: { AGENT_REMOTE_RELAY_URL: target.origin }, main: '../../dist/cloudflare/worker.js',
    durable_objects: { bindings: [{ name: 'RELAY', class_name: 'RelayObject' }] } };
  const files = { ['packages/agent-relay-cloudflare/' + target.config]: JSON.stringify(config) };
  const h = harness({ files });
  h.ctx.teamDrainPlan = 'cutover';
  h.ctx.requiresTeamDrain = () => true;
  return { h, plan, files, binding };
}

test('both deploy paths supply the reviewed Wrangler config and exact scoped variable, including the offline writer only', async () => {
  for (const run of [runRelayDeploy, ctx => runRelease(ctx, options)]) {
    const { h, plan, files, binding } = cutover();
    files.cutover = JSON.stringify(plan);
    await run(h.ctx);
    const commands = h.commands().filter(line => line.includes('wrangler deploy '));
    assert.equal(commands.length, 1);
    assert.ok(commands[0].endsWith('wrangler deploy --config ' + plan.target.config + ' --var AGENT_REMOTE_INITIAL_TEAM_DRAIN:' + binding));
    assert.ok(!commands[0].includes(plan.snapshot.hosts[1].installation));
    assert.ok(!h.lines.some(line => line.includes('with wrangler rollback')));
  }
});

test('invalid first-cutover inputs fail before fetching tags, building, releasing or deploying', async () => {
  for (const change of [
    ({ h }) => delete h.ctx.teamDrainPlan, ({ h }) => h.ctx.directTeamDrain = true,
    ({ plan }) => delete plan.recovery, ({ plan }) => delete plan.forward.binding,
    ({ plan }) => plan.recovery.binding = initialDrainBinding({ count: 1, writers: [plan.snapshot.hosts[1]] }),
    ({ plan }) => plan.scope.count++, ({ plan }) => plan.snapshot.complete = false,
    ({ plan }) => plan.snapshot.hosts[1].affected = true, ({ plan }) => plan.snapshot.hosts[0].affected = false,
    ({ plan }) => plan.snapshot.hosts.shift(), ({ plan }) => plan.snapshot.hosts[0].installation = '1'.repeat(64),
    ({ plan }) => plan.snapshot.hosts[1].host = plan.snapshot.hosts[0].host,
    ({ plan }) => plan.snapshot.origin = 'https://different.example', ({ plan }) => plan.forward.worker = 'different',
    ({ plan }) => plan.recovery.config = 'wrangler.jsonc',
    ({ plan }) => { for (const row of [plan.target, plan.snapshot, plan.forward, plan.recovery]) row.origin = 'https://different.example'; },
  ]) {
    const scenario = cutover();
    change(scenario);
    const { h, plan, files } = scenario;
    files.cutover = JSON.stringify(plan);
    await assert.rejects(runRelayDeploy(h.ctx), Refusal, String(change));
    await assert.rejects(runRelease(h.ctx, options), Refusal, String(change));
    assert.deepEqual(h.calls, []);
    assert.deepEqual(h.fetches, []);
  }
});

test('Controller-only publication gates the exact commit and leaves Relay deployment outstanding', async () => {
  const h = harness({ changed: ['packages/agent-relay-core/src/teams.ts'], repo: { relayTags: 'relay-deployed-20261126' } });
  await runRelease(h.ctx, { ...options, controllerOnly: true });
  assert.deepEqual(h.state.done, STEPS.filter(step => step !== 'deploy'));
  assert.equal(h.state.deployed, undefined);
  assert.ok(h.commands().includes('pnpm gate:release'));
  assert.ok(h.commands().includes('git push origin main'));
  assert.ok(h.commands().some(command => command.startsWith('gh release create') && command.includes('--target bbb')));
  assert.ok(!h.commands().some(command => /wrangler|deploy-readiness|git tag|npm publish/.test(command)));
  await assert.rejects(runRelease(h.ctx, options), /scope/);
});

test('Controller-only publication refuses changed release commits and conflicting plans', async () => {
  const h = harness({ yes: false });
  const scoped = { ...options, controllerOnly: true };
  await assert.rejects(runRelease({ ...h.ctx, teamDrainPlan: 'plan' }, scoped), /plan/);
  for (const gatePassed of ['check.log', ',']) await assert.rejects(runRelease(h.ctx, { ...scoped, gatePassed }), /receipts/);
  await assert.rejects(runRelease(h.ctx, scoped), /confirmation/);
  h.facts.head = 'another';
  await assert.rejects(runRelease({ ...h.ctx, confirm: async () => true }, scoped), /commit/);
  assert.ok(!h.commands().some(command => command.startsWith('git push')));
});

function protectedRelay() {
  const { h, plan, files, binding } = cutover();
  const sha256 = value => createHash('sha256').update(value).digest('hex');
  files.cutover = JSON.stringify(plan);
  const review = { targetCommit: 'a'.repeat(40), recoveryCommit: 'b'.repeat(40), workerVersion: OLD,
    planSHA256: sha256(files.cutover), bindingSHA256: sha256(binding) };
  h.facts.head = h.facts.origin = review.targetCommit;
  const recovery = harness({ repo: { head: review.recoveryCommit }, files: { ...files } });
  const read = h.ctx.read;
  h.ctx.read = argv => argv[1] === 'ls-remote' ? { status: 0, stdout: h.facts.origin + '\trefs/heads/main\n' } : read(argv);
  const facts = { targetCommit: review.targetCommit, recoveryCommit: review.recoveryCommit, planSHA256: review.planSHA256,
    active: [{ version: OLD, percentage: 100, bindingSHA256: review.bindingSHA256 }],
    exclusive: true, inventoryVerified: true, recoveryVerified: true, reserved: true };
  const attempts = [];
  const reserve = ({ attemptId }) => {
    attempts.push(attemptId);
    return { attemptId, ...facts };
  };
  return { h, facts, recovery, review, files, attempts, reserve,
    run: () => runReviewedRelayDeploy(h.ctx, recovery.ctx, review, reserve) };
}

test('offline Relay review checks both trees without fetching or exposing the plan', () => {
  const { h, recovery, review } = protectedRelay();
  assert.deepEqual(checkRelayReview(h.ctx, recovery.ctx, review), { count: 1, config: 'wrangler.journals-enabled.jsonc' });
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.fetches, []);
  recovery.ctx.readText = () => '{}';
  assert.throws(() => checkRelayReview(h.ctx, recovery.ctx, review), Refusal);
});

test('independent Relay deployment follows each approved commit without Controller release progress', async () => {
  for (const commit of ['a'.repeat(40), 'd'.repeat(40)]) {
    const { h, review, facts, run, attempts } = protectedRelay();
    h.facts.head = h.facts.origin = facts.targetCommit = review.targetCommit = commit;
    await run();
    assert.equal(attempts.length, 1);
    const writes = h.commands().filter(line => line.includes('wrangler deploy '));
    assert.equal(writes.length, 1);
    assert.match(writes[0], /--var AGENT_REMOTE_INITIAL_TEAM_DRAIN:v2:/);
    assert.ok(h.commands().includes('git tag ' + h.state.relayTag + ' ' + commit));
    assert.equal(h.state.deployed, NEW);
    assert.equal(h.state.done, undefined);
  }
});

test('independent Relay deployment stops before writes on missing or stale review and loss of protection', async () => {
  for (const change of [
    s => delete s.h.ctx.teamDrainPlan, s => s.h.ctx.directTeamDrain = true,
    s => s.review.recoveryCommit = s.review.targetCommit, s => s.recovery.facts.dirty = 'dirty',
    s => s.review.bindingSHA256 = '0'.repeat(64), s => s.review.workerVersion = NEW,
    s => s.facts.active[0].percentage = 50, s => delete s.facts.active[0].bindingSHA256,
    s => s.facts.active[0].version = NEW, s => s.facts.attemptId = 'old',
    s => s.facts.exclusive = false, s => s.facts.inventoryVerified = false,
    s => s.facts.recoveryVerified = false, s => s.facts.reserved = false,
    s => s.facts.planSHA256 = '0'.repeat(64), s => s.facts.recoveryCommit = 'd'.repeat(40),
  ]) {
    const s = protectedRelay();
    change(s);
    await assert.rejects(s.run(), Refusal);
    assert.ok(!s.h.commands().some(line => line.includes('wrangler deploy ') || line.startsWith('git push')));
  }
});

test('a change during build stops independent dispatch before reservation', async () => {
  for (const change of [
    s => s.files.cutover += '\n', s => s.h.facts.origin = 'c'.repeat(40),
    s => s.h.facts.head = 'c'.repeat(40), s => s.recovery.facts.head = 'c'.repeat(40),
  ]) {
    const s = protectedRelay();
    s.h.ctx.exec = () => change(s);
    await assert.rejects(s.run(), Refusal);
    assert.deepEqual(s.attempts, []);
    assert.ok(!s.h.commands().some(line => line.includes('wrangler deploy ')));
  }
});
