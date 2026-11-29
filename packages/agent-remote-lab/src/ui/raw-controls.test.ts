// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { differences, rawControlCounts } from '../../../../scripts/lib/raw-controls.mjs';

const repository = fileURLToPath(new URL('../../../../', import.meta.url));
const file = JSON.parse(readFileSync(new URL('./raw-control-allowlist.json', import.meta.url), 'utf8')) as { allowlist: Record<string, Record<string, number>> };

it('holds no raw button, input, select, textarea or table in feature code beyond the allowlist, which only falls', () => {
  // A count above its entry is a new raw control: compose the kit. A count below it is a stale entry: node scripts/lint-raw-controls.mjs --lower.
  expect(differences(rawControlCounts(repository), file.allowlist)).toEqual([]);
});
