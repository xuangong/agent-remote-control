// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { differences, literalCounts } from '../../../../scripts/lib/style-literals.mjs';

const repository = fileURLToPath(new URL('../../../../', import.meta.url));
const file = JSON.parse(readFileSync(new URL('./style-literal-allowlist.json', import.meta.url), 'utf8')) as { allowlist: Record<string, Record<string, number>> };

it('writes font sizes and corner radii as tokens: no stylesheet holds a literal px beyond its allowlist entry, which only falls', () => {
  // A count above its entry is a new literal: use --orchard-type-*-size or --orchard-radius-*. Below it is a stale entry: node scripts/lint-style-literals.mjs --lower.
  expect(differences(literalCounts(repository), file.allowlist)).toEqual([]);
});

it('holds the kit stylesheets to no literal at all', () => {
  const listed = Object.keys(file.allowlist);
  expect(listed.filter(path => /\/(primitives|ui)\//.test(path) || path.endsWith('settings-row.css'))).toEqual([]);
});
