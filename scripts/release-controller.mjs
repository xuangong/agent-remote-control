// pnpm deploy:relay [--yes] [--dry-run] runs only the Relay deploy step (rollback target, builds, wrangler deploy, readiness, tag).
// pnpm release:controller <version> --summary "<text>" [--gate-passed <log>|<receipt.json>,<receipt.json>] [--controller-only] [--yes] [--dry-run]
// Cuts a Controller release from main (docs/controller-npm-release.md). The steps are scripts/lib/release-controller.mjs. Pushing,
// deploying and creating the GitHub release each need --yes or an interactive yes; --dry-run prints every command and runs none.
// Progress is kept in the git directory, so rerunning the same command skips finished steps and continues.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { checkedDrain, Refusal, runRelayDeploy, runRelease } from './lib/release-controller.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { values, positionals } = parseArgs({ allowPositionals: true, options: { 'controller-only': { type: 'boolean' }, 'team-drain-plan': { type: 'string' }, 'check-team-drain': { type: 'boolean' }, summary: { type: 'string' }, 'gate-passed': { type: 'string' }, yes: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, 'relay-only': { type: 'boolean' } } });
const [version] = positionals;
const dry = Boolean(values['dry-run']);
const spawnIn = (argv, extra) => spawnSync(argv[0], argv.slice(1), { cwd: root, encoding: 'utf8', timeout: argv[1] === 'fetch' ? 60_000 : undefined, ...extra });
const gitPath = spawnIn(['git', 'rev-parse', '--git-path', `arc-release-${version ?? 'relay'}.json`]).stdout.trim();
const statePath = resolve(root, gitPath);
const load = () => existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : {};
const manifest = join(root, 'packages/agent-controller/package.json');
const show = argv => `$ ${argv.map(part => /[\s"']/.test(part) ? JSON.stringify(part) : part).join(' ')}`;

const ctx = {
  dry,
  teamDrainPlan: values['team-drain-plan'],
  directTeamDrain: process.env.AGENT_REMOTE_INITIAL_TEAM_DRAIN !== undefined,
  requiresTeamDrain() {
    const previous = spawnIn(['git', 'tag', '--list', 'relay-deployed-*', '--sort=-refname']);
    if (previous.status !== 0) throw new Refusal('Cannot determine the deployed Relay baseline.');
    const tag = previous.stdout.trim().split('\n')[0];
    return !!tag && spawnIn(['git', 'cat-file', '-e', tag + ':packages/agent-relay-cloudflare/src/initial-team-drain.ts']).status !== 0;
  },
  log: line => console.log(dry ? '[preview] ' + line : line),
  read: argv => { const { status, stdout } = spawnIn(argv); return { status, stdout: stdout ?? '' }; },
  exec(argv, extra) {
    console.log(show(argv));
    if (dry) return '';
    const result = spawnIn(argv, { stdio: 'inherit', ...extra });
    if (result.status !== 0) throw new Error(`${argv[0]} exited with ${result.status}; fix it and rerun to continue at this step.`);
    return '';
  },
  capture(argv) {
    console.log(show(argv.map(part => part.startsWith('AGENT_REMOTE_INITIAL_TEAM_DRAIN:') ? 'AGENT_REMOTE_INITIAL_TEAM_DRAIN:<reviewed>' : part)));
    if (dry) return '';
    const result = spawnIn(argv);
    process.stdout.write(result.stdout ?? '');
    process.stderr.write(result.stderr ?? '');
    if (result.status !== 0) throw new Error(`${argv[0]} exited with ${result.status}.`);
    return `${result.stdout}\n${result.stderr}`;
  },
  async confirm(what) {
    if (values.yes) return true;
    if (!process.stdin.isTTY) return false;
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await rl.question(`   ${what}? [y/N] `);
    rl.close();
    return /^y(es)?$/i.test(answer.trim());
  },
  state: { get: () => dry ? {} : load(), set(patch) { if (dry) return; mkdirSync(dirname(statePath), { recursive: true }); writeFileSync(statePath, JSON.stringify({ ...load(), ...patch }, null, 2)); } },
  exists: path => existsSync(resolve(root, path)),
  readText: path => readFileSync(resolve(root, path), 'utf8'),
  writeText: (path, text) => { console.log(`write ${path}`); if (!dry) { mkdirSync(dirname(resolve(root, path)), { recursive: true }); writeFileSync(resolve(root, path), text); } },
  localReceipts: commit => {
    const runs = join(root, '.artifacts/gate-release');
    return (existsSync(runs) ? readdirSync(runs) : []).flatMap(run => {
      try { const receipt = JSON.parse(readFileSync(join(runs, run, 'receipt.json'), 'utf8')); return receipt.commit === commit ? [receipt] : []; } catch { return []; }
    });
  },
  now: () => new Date(),
  readVersion: () => JSON.parse(readFileSync(manifest, 'utf8')).version,
  writeVersion: next => {
    console.log(`edit packages/agent-controller/package.json: version -> ${next}`);
    if (dry) return;
    writeFileSync(manifest, readFileSync(manifest, 'utf8').replace(/("version":\s*")[^"]+(")/, `$1${next}$2`));
  },
};
if (values['controller-only'] && (values['relay-only'] || values['check-team-drain'])) {
  console.error('Choose either Controller publication or Relay maintenance.'); process.exit(1);
}
if (values['check-team-drain']) {
  try {
    const drain = checkedDrain(ctx);
    if (!drain) throw new Refusal('Supply --team-drain-plan FILE.');
    console.log(`Checked ${drain.count} Team writers for ${drain.config}. No deployment attempted.`);
  } catch (error) { console.error(error.message); process.exit(1); }
  process.exit(0);
}
if (values['relay-only']) {
  try { await runRelayDeploy(ctx); } catch (error) { console.error(error instanceof Refusal ? error.message : error.stack ?? error); process.exit(1); }
  process.exit(0);
}
if (!version) { console.error('Usage: pnpm release:controller <version> --summary "<text>" [--gate-passed <log>|<receipt.json>,<receipt.json>] [--controller-only] [--yes] [--dry-run]'); process.exit(1); }
try {
  await runRelease(ctx, { controllerOnly: values['controller-only'], version, summary: values.summary, gatePassed: values['gate-passed'], dry });
} catch (error) {
  console.error(error instanceof Refusal ? error.message : error.stack ?? error);
  process.exit(1);
}
