import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { flowDirectory, flowIdFailures, flowIdOf } from './flow-ids.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const today = readdirSync(join(root, flowDirectory));

test('the flows in this tree hold one file per id', () => {
  assert.deepEqual(flowIdFailures({ flowFiles: today }), []);
});

test('two branches that each merge cleanly but take the same id fail together, naming both files', () => {
  const markRead = [...today, 'e56-mark-all-read.e2e.ts'];
  const otherBranch = [...today, 'e56-sub-session-subagents.e2e.ts'];
  assert.deepEqual(flowIdFailures({ flowFiles: markRead }), []);
  assert.deepEqual(flowIdFailures({ flowFiles: otherBranch }), []);
  const merged = [...new Set([...markRead, ...otherBranch])];
  const failures = flowIdFailures({ flowFiles: merged });
  assert.equal(failures.length, 1);
  assert.match(failures[0].detail, /E56 is held by two flow files: e56-mark-all-read\.e2e\.ts and e56-sub-session-subagents\.e2e\.ts/);
});

test('a lettered id is its own id, and support files hold none', () => {
  assert.deepEqual(flowIdFailures({ flowFiles: ['e52-send-at-release.e2e.ts', 'e52b-send-while-waking.e2e.ts', 'page.ts', 'send-at-release.ts'] }), []);
  assert.equal(flowIdOf('e14b-push.e2e.ts'), 'E14b');
  assert.equal(flowIdOf('push-device.ts'), null);
});

test('an id that already holds several files takes no new one, and its record shrinks when one leaves', () => {
  const shared = { E28: ['e28-a.e2e.ts', 'e28-b.e2e.ts'] };
  assert.deepEqual(flowIdFailures({ flowFiles: ['e28-b.e2e.ts', 'e28-a.e2e.ts'], shared }), []);
  assert.match(flowIdFailures({ flowFiles: ['e28-a.e2e.ts', 'e28-b.e2e.ts', 'e28-c.e2e.ts'], shared })[0].detail, /E28 is held by e28-a\.e2e\.ts, e28-b\.e2e\.ts, e28-c\.e2e\.ts/);
  assert.equal(flowIdFailures({ flowFiles: ['e28-a.e2e.ts'], shared }).length, 1);
});
