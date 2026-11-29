// Fails when feature code holds a raw <button>, <input>, <select>, <textarea> or <table> beyond its allowlist entry
// (scripts/lib/raw-controls.mjs). `--lower` lowers entries to the current counts; `--init` writes the allowlist from the
// counts, the only way to raise one, for the day the lint is introduced.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { allowlistPath, differences, lowerAllowlist, rawControlCounts, render } from './lib/raw-controls.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
if (process.argv.includes('--init')) {
  const description = 'The raw <button>, <input>, <select>, <textarea> and <table> each source file of the Workbench and the shared client may still hold; the kit (agent-client-web/primitives, agent-remote-lab/src/ui) holds none of its own. The counts only fall: a task that replaces raw controls with the kit lowers its files here (node scripts/lint-raw-controls.mjs --lower). A file not listed holds none.';
  writeFileSync(join(root, allowlistPath), render({ description }, rawControlCounts(root)));
  console.log('Wrote', allowlistPath);
} else if (process.argv.includes('--lower')) {
  console.log(lowerAllowlist(root) ? `Lowered ${allowlistPath}` : 'The allowlist already matches the counts.');
} else {
  const found = differences(rawControlCounts(root), JSON.parse(readFileSync(join(root, allowlistPath), 'utf8')).allowlist);
  if (found.length) { console.error(found.join('\n')); process.exit(1); }
  console.log('Raw controls are within the allowlist.');
}
