import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { allowlistPath, countTags, differences, lowerAllowlist, rawControlCounts } from './raw-controls.mjs';

function repository(files, allowlist = {}) {
  const root = mkdtempSync(join(tmpdir(), 'arc-raw-controls-'));
  const all = { 'packages/agent-client-web/src/placeholder.ts': '', [allowlistPath]: `${JSON.stringify({ description: 'kept', allowlist }, null, 2)}\n`, ...files };
  for (const [path, text] of Object.entries(all)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

test('counts each raw tag, not a component that starts with its name, a comment or an attribute-like word', () => {
  const text = `// <button> in a line comment
    /* <input> in a block */
    export const A = () => <div>{/* <select> */}<button type="button" /><button/><Button /><ButtonRow /><input /><input-group /><textarea /><table><tr /></table></div>;`;
  assert.deepEqual(countTags(text), { button: 2, input: 1, textarea: 1, table: 1 });
});

test('scans the Workbench and the shared client, but not the kit, tests or fixtures', () => {
  const root = repository({
    'packages/agent-remote-lab/src/features/a/A.tsx': 'export const A = () => <button />;',
    'packages/agent-remote-lab/src/features/a/A.test.tsx': 'export const T = () => <button />;',
    'packages/agent-remote-lab/src/ui/Menu.tsx': 'export const M = () => <button />;',
    'packages/agent-client-web/src/primitives/Pill.tsx': 'export const P = () => <button />;',
    'packages/agent-client-web/src/react/items/Card.tsx': 'export const C = () => <><input /><input /></>;',
    'packages/agent-remote-lab/e2e/fixtures/F.tsx': 'export const F = () => <button />;',
  });
  assert.deepEqual(rawControlCounts(root), {
    'packages/agent-client-web/src/react/items/Card.tsx': { input: 2 },
    'packages/agent-remote-lab/src/features/a/A.tsx': { button: 1 },
  });
});

test('fails on a new raw control and on a stale entry, and a file without an entry holds none', () => {
  const counts = { 'a.tsx': { button: 3 }, 'new.tsx': { input: 1 } };
  const found = differences(counts, { 'a.tsx': { button: 2, input: 1 }, 'gone.tsx': { select: 1 } });
  assert.equal(found.length, 4);
  assert.match(found[0], /a\.tsx has 3 <button>, allowed 2/);
  assert.match(found[1], /a\.tsx has 0 <input>, the allowlist says 1/);
  assert.match(found[2], /gone\.tsx has 0 <select>/);
  assert.match(found[3], /new\.tsx has 1 <input>, allowed 0/);
  assert.deepEqual(differences({ 'a.tsx': { button: 2 } }, { 'a.tsx': { button: 2 } }), []);
});

test('lowers entries to the counts and never raises one', () => {
  const root = repository({
    'packages/agent-remote-lab/src/features/a/A.tsx': 'export const A = () => <><button /><input /></>;',
    'packages/agent-remote-lab/src/features/a/B.tsx': 'export const B = () => <><button /><button /><button /></>;',
  }, { 'packages/agent-remote-lab/src/features/a/A.tsx': { button: 4, input: 1 }, 'packages/agent-remote-lab/src/features/a/B.tsx': { button: 1 }, 'packages/agent-remote-lab/src/features/a/Gone.tsx': { button: 2 } });
  assert.equal(lowerAllowlist(root), true);
  const { allowlist } = JSON.parse(readFileSync(join(root, allowlistPath), 'utf8'));
  assert.deepEqual(allowlist, { 'packages/agent-remote-lab/src/features/a/A.tsx': { button: 1, input: 1 }, 'packages/agent-remote-lab/src/features/a/B.tsx': { button: 1 } });
  assert.equal(lowerAllowlist(root), false);
});
