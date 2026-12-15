// E53b, a routine's run that fails tells its bot once: the real page, Relay and Controller, with a scripted provider. A run in a sub-session of its own
// whose turn fails tells the bot once, with the CLI's words and the fix; a second failure for the same cause is only recorded, and once a later run's
// result reached the bot nothing more of it came (U3). `E2E_BROWSER=webkit` runs it in WebKit.
import type { Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Stack } from '@orchardworks/agent-e2e/stack';
import { inputs } from './bot-team.js';
import { launchBrowser } from './browser.js';
import { BROKEN, MODEL_ERROR, routineBot, startRoutineStack } from './routine-runs.js';

let stack: Stack; let browser: Browser;
beforeAll(async () => { stack = await startRoutineStack(); browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); await stack?.close(); });

it('E53b: a routine whose run fails tells its bot once, with the cause and the fix', async () => {
  const { context, act, botId, runs } = await routineBot(stack, browser);

  // A routine whose turn fails tells the bot once, with the CLI's words and the fix; the same failure again is only recorded.
  await act({ action: 'routine_set', botId, name: 'Broken', schedule: { kind: 'every', minutes: 60 }, prompt: BROKEN, model: 'claude-haiku-4-5' });
  await act({ action: 'routine_test', botId, name: 'Broken' });
  await expect.poll(async () => (await runs('Broken'))[0], { timeout: 30_000 }).toMatchObject({ state: 'failed', reason: MODEL_ERROR });
  const notices = () => inputs(stack, 'chief').filter(input => input.kind === 'routine' && input.name === 'Broken' && input.detail.endsWith('failed'));
  await expect.poll(() => notices().length, { timeout: 20_000 }).toBe(1);
  expect(notices()[0]).toMatchObject({ detail: 'run 1 failed', body: expect.stringContaining(`Cause: ${MODEL_ERROR}`) });
  expect(notices()[0]).toMatchObject({ body: expect.stringContaining('Fix: The model "claude-haiku-4-5" did not run.') });
  await act({ action: 'routine_test', botId, name: 'Broken' });
  await expect.poll(async () => (await runs('Broken')).map(run => run.state), { timeout: 30_000 }).toEqual(['failed', 'failed']);
  // Inputs reach the bot in order: once a later run's result has arrived, a second notice would have come before it.
  await act({ action: 'routine_test', botId, name: 'Progress' });
  await expect.poll(() => inputs(stack, 'chief').filter(input => input.kind === 'done' && input.title === 'Progress').length, { timeout: 30_000 }).toBe(1);
  expect(notices()).toHaveLength(1);
  expect(inputs(stack, 'chief').filter(input => input.kind === 'failed' && input.title === 'Broken')).toEqual([]);
  await context.close();
});
