import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { workflow } from './controller-workflow.mjs';

/**
 * A launcher test as scripts/start.test.mjs writes them, run by scripts/start-teardown.test.mjs under `node --test`. Once its stack
 * is ready it writes what it owns (the launcher, every fixture process, the ports) to START_STACK_RECORD, then fails on purpose
 * (START_STACK_OUTCOME=fail) or waits to be killed.
 */
test('a launcher test whose stack is up', async (t) => {
  const { directory, child, ports, launched } = await workflow(t);
  await launched();
  const events = (await readFile(join(directory, 'events.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  const fixtures = events.filter((event) => event.fixturePid).map((event) => ({ pid: event.fixturePid, mode: event.mode }));
  await writeFile(process.env.START_STACK_RECORD, JSON.stringify({ launcher: child.pid, fixtures, ports }));
  if (process.env.START_STACK_OUTCOME === 'fail') assert.fail('The launcher test fails on purpose.');
  await new Promise(() => {});
});
