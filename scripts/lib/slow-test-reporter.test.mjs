import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { SlowTestReporter } from './slow-test-reporter.mjs';

const root = new URL('../..', import.meta.url).pathname;
const fakeTest = (name, duration, state = 'passed') => ({ fullName: name, diagnostic: () => ({ duration }), result: () => ({ state }) });
const fakeModule = (file, tests) => ({ moduleId: join(root, file), project: { name: 'unit' }, children: { allTests: () => tests } });

test('daily records keep original slow cases and fast runs without retries, prompts or changes to the result', async t => {
  const history = mkdtempSync(join(tmpdir(), 'arc-slow-'));
  const previous = process.exitCode;
  const env = process.env;
  t.after(() => {
    process.exitCode = previous;
    process.env = env;
    rmSync(history, { recursive: true, force: true });
  });
  process.env = { ...env, ARC_SLOW_TEST_ENFORCE: '1', ARC_SLOW_TEST_FAIL_MS: 'invalid' };
  delete process.env.ARC_SLOW_TEST_DIR;
  const warn = t.mock.method(console, 'warn', () => {});
  const error = t.mock.method(console, 'error', () => {});
  const remeasure = t.mock.fn();
  const reporter = new SlowTestReporter({ history, remeasure });
  process.exitCode = 0;
  await reporter.onTestRunEnd([
    fakeModule('packages/a/src/x.test.ts', [
      fakeTest('fast', 5), fakeTest('boundary', 300), fakeTest('one second', 1000),
      fakeTest('very slow', 1500), fakeTest('skipped', 2000, 'skipped'), fakeTest('unknown', undefined),
    ]),
    fakeModule('packages/a/src/x.transport.test.ts', [fakeTest('real socket', 4000)]),
  ]);
  assert.equal(process.exitCode, 0);
  process.exitCode = 1;
  await reporter.onTestRunEnd([fakeModule('packages/a/src/x.test.ts', [fakeTest('broken', 5, 'failed')])]);
  assert.equal(process.exitCode, 1);
  assert.equal(remeasure.mock.callCount(), 0);
  assert.equal(warn.mock.callCount(), 0);
  assert.equal(error.mock.callCount(), 0);
  const reports = readdirSync(history).sort().flatMap(file => readFileSync(join(history, file), 'utf8').trim().split('\n').map(line => JSON.parse(line)));
  assert.deepEqual(reports.map(r => [r.tests, r.over300ms, r.over1s]), [[4, 2, 1], [1, 0, 0]]);
  assert.equal(reports[0].slowest[0].key, 'packages/a/src/x.test.ts > very slow');
  assert.deepEqual(reports[0].slowest.map(entry => entry.durationMs), [1500, 1000, 300]);
});

test('an unavailable report directory does not fail a run', async t => {
  const warn = t.mock.method(console, 'warn', () => {});
  const env = process.env;
  const previous = process.exitCode;
  t.after(() => { process.env = env; process.exitCode = previous; });
  process.env = { ...env, ARC_SLOW_TEST_DIR: import.meta.filename };
  process.exitCode = 0;
  await new SlowTestReporter().onTestRunEnd([]);
  assert.equal(process.exitCode, 0);
  assert.equal(warn.mock.callCount(), 1);
});
