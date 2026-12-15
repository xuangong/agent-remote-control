// E53c, a routine's run that ends [SILENT] wakes nobody: the real page, Relay and Controller, with a scripted provider. Its run says so, nothing of it
// reaches the bot once a later result has, and the routine carries what it found to its next run under its daily cap (W31, W34, W35).
// `E2E_BROWSER=webkit` runs it in WebKit.
import type { Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Stack } from '@orchardworks/agent-e2e/stack';
import { inputs } from './bot-team.js';
import { launchBrowser } from './browser.js';
import { QUIET, routineBot, startRoutineStack } from './routine-runs.js';

let stack: Stack; let browser: Browser;
beforeAll(async () => { stack = await startRoutineStack(); browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); await stack?.close(); });

it('E53c: a routine whose run ends [SILENT] wakes nobody and carries what it found to the next run', async () => {
  const { context, view, act, botId, runs } = await routineBot(stack, browser);

  // A run that ends [SILENT] wakes nobody (W31): its run says so, and once a later result has reached the bot, nothing of it came before.
  // The next run of that routine is given what it found and the time to read the board since (W35); every routine has its daily cap (W34).
  await act({ action: 'routine_set', botId, name: 'Quiet', schedule: { kind: 'every', minutes: 60 }, prompt: QUIET, model: 'claude-haiku-4-5', maxUsdPerDay: 2 });
  await act({ action: 'routine_test', botId, name: 'Quiet' });
  await expect.poll(async () => (await runs('Quiet'))[0], { timeout: 30_000 }).toMatchObject({ state: 'done', reason: 'silent: nothing for the bot' });
  await act({ action: 'routine_test', botId, name: 'Progress' });
  await expect.poll(() => inputs(stack, 'chief').filter(input => input.kind === 'done' && input.title === 'Progress').length, { timeout: 30_000 }).toBe(1);
  expect(inputs(stack, 'chief').filter(input => 'title' in input && input.title === 'Quiet')).toEqual([]);
  const quiet = ((await view()).routines?.[botId] ?? []).find(routine => routine.name === 'Quiet')!;
  expect(quiet).toMatchObject({ maxUsdPerDay: 2, carry: { run: 1, summary: 'Nothing to report.' } });
  await context.close();
});
