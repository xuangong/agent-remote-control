// Fails when a stylesheet holds a literal px font size or corner radius beyond its allowlist entry (scripts/lib/style-literals.mjs).
// `--lower` lowers entries to the current counts; `--init` writes the allowlist from the counts, the only way to raise one.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { allowlistPath, differences, literalCounts, lowerAllowlist, render } from './lib/style-literals.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
if (process.argv.includes('--init')) {
  const description = 'The literal px font sizes (fontSize, and fontShorthand for `font:`) and corner radii each stylesheet may still hold; new rules use --orchard-type-*-size and --orchard-radius-*. The counts only fall: a task that replaces literals with tokens lowers its files here (node scripts/lint-style-literals.mjs --lower). A stylesheet not listed holds none; the kit stylesheets (primitives, ui, settings-row) hold none.';
  writeFileSync(join(root, allowlistPath), render({ description }, literalCounts(root)));
  console.log('Wrote', allowlistPath);
} else if (process.argv.includes('--lower')) {
  console.log(lowerAllowlist(root) ? `Lowered ${allowlistPath}` : 'The allowlist already matches the counts.');
} else {
  const found = differences(literalCounts(root), JSON.parse(readFileSync(join(root, allowlistPath), 'utf8')).allowlist);
  if (found.length) { console.error(found.join('\n')); process.exit(1); }
  console.log('Stylesheet literals are within the allowlist.');
}
