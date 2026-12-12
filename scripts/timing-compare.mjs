// pnpm timing:compare <smoke report.json> [--baseline <timing-baseline.json path or URL>]: compares a smoke run's timing budgets with
// the last release's, as the release gate does after its smoke tier: the release's timing-baseline.json asset for this platform, else
// its receipt on this machine. `--baseline` reads another baseline instead. Warnings print to stderr; the exit is 0 unless an input
// cannot be read, since a rise is a warning and the budget itself is the failure.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { platform } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { describeBudgets, timingBudgets } from './lib/release-gate.mjs';
import { compareWithLastRelease, downloadJson } from './lib/timing-baseline.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const git = (...args) => { const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' }); return result.status === 0 ? result.stdout.trim() : null; };
const { values, positionals } = parseArgs({ allowPositionals: true, options: { baseline: { type: 'string' } } });
const [reportPath] = positionals;
if (!reportPath) { console.error('Usage: pnpm timing:compare <smoke report.json> [--baseline <path or URL>]'); process.exit(1); }
const budgets = timingBudgets(JSON.parse(readFileSync(resolve(reportPath), 'utf8')));
if (!budgets.length) { console.log('The report measured no timing budgets.'); process.exit(0); }
console.log(describeBudgets(budgets).lines.join('\n'));

const runs = join(root, '.artifacts/gate-release');
const localReceipts = (existsSync(runs) ? readdirSync(runs) : []).flatMap(run => {
  try { return [JSON.parse(readFileSync(join(runs, run, 'receipt.json'), 'utf8'))]; } catch { return []; }
});
const given = values.baseline;
const download = given && !/^https?:/.test(given) ? async () => JSON.parse(readFileSync(resolve(given), 'utf8')) : url => downloadJson(given ?? url);
const tags = (git('tag', '--list', 'controller-v*', '--sort=-v:refname') ?? '').split('\n').filter(Boolean);
const comparison = await compareWithLastRelease(budgets, { tags, tagCommit: tag => git('rev-parse', '--verify', '--quiet', `${tag}^{commit}`), head: git('rev-parse', 'HEAD'),
  platform: platform(), remote: git('remote', 'get-url', 'origin'), download, localReceipts });
if (comparison.missing) console.log(`Not compared: ${comparison.missing}.`);
else {
  console.log(`Against ${given ? `${given} (read as ${comparison.source})` : comparison.source}\n${comparison.lines.join('\n')}`);
  for (const warning of comparison.warnings) console.warn(warning);
}
