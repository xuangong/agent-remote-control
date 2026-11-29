import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { allowlistPath, countLiterals, differences, literalCounts, lowerAllowlist } from './style-literals.mjs';

function repository(files, allowlist = {}) {
  const root = mkdtempSync(join(tmpdir(), 'arc-style-literals-'));
  const all = { 'packages/agent-client-web/src/placeholder.css': '', [allowlistPath]: `${JSON.stringify({ description: 'kept', allowlist }, null, 2)}\n`, ...files };
  for (const [path, text] of Object.entries(all)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

test('counts px font sizes and radii, not tokens, percentages, comments or px line heights', () => {
  const css = `/* font-size: 12px; border-radius: 4px; */
    .a { font-size: 12px; border-radius: 4px 4px 0 0; }
    .b { font-size: var(--orchard-type-caption-size); border-radius: 50%; border-radius: var(--orchard-radius-card); }
    .c { font: 600 13px/1.2 var(--orchard-font-text); border-top-left-radius: 6px; }
    .d { font: var(--orchard-type-body-weight) var(--orchard-type-body-size) / 18px var(--orchard-font-text); padding: 12px; margin: 0 12px; }
    .e { font-size: 1.1em; border-radius: 0; line-height: 16px; }`;
  assert.deepEqual(countLiterals(css), { fontSize: 1, fontShorthand: 1, radius: 2 });
});

test('scans the Workbench and shared stylesheets, but not the files that define the tokens', () => {
  const root = repository({
    'packages/agent-remote-lab/src/features/a/a.css': '.a { font-size: 11px; }',
    'packages/agent-remote-lab/src/ui/tokens.css': ':root { --ui-size-caption: 12px; --ui-radius-control: 8px; font-size: 14px; }',
    'packages/agent-client-web/src/theme/theme.css': ':root { --orchard-radius-card: 14px; }',
  });
  assert.deepEqual(literalCounts(root), { 'packages/agent-remote-lab/src/features/a/a.css': { fontSize: 1 } });
});

test('fails on a new literal and on a stale entry, and a stylesheet without an entry holds none', () => {
  const found = differences({ 'a.css': { fontSize: 3 }, 'new.css': { radius: 1 } }, { 'a.css': { fontSize: 2, radius: 1 }, 'gone.css': { fontShorthand: 1 } });
  assert.equal(found.length, 4);
  assert.match(found[0], /a\.css has 3 literal px fontSize declarations, allowed 2/);
  assert.match(found[1], /a\.css has 0 literal px radius declarations, the allowlist says 1/);
  assert.match(found[2], /gone\.css has 0/);
  assert.match(found[3], /new\.css has 1 literal px radius declarations, allowed 0/);
});

test('lowers entries to the counts and never raises one', () => {
  const root = repository({ 'packages/agent-remote-lab/src/features/a/a.css': '.a { font-size: 11px; } .b { font-size: 12px; } .c { border-radius: 4px; }' },
    { 'packages/agent-remote-lab/src/features/a/a.css': { fontSize: 3, radius: 0 }, 'packages/agent-remote-lab/src/features/a/gone.css': { fontSize: 1 } });
  assert.equal(lowerAllowlist(root), true);
  assert.deepEqual(JSON.parse(readFileSync(join(root, allowlistPath), 'utf8')).allowlist, { 'packages/agent-remote-lab/src/features/a/a.css': { fontSize: 2 } });
  assert.equal(lowerAllowlist(root), false);
});
