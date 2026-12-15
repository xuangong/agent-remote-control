// E53, a routine's run in a sub-session of its own behaves as a one-off job: the real page, Relay and Controller, with a scripted provider. The bot holds
// its 8 work sub-sessions; a routine that names a model still runs, its sub-session ends by itself with its turn, and the bot reads the result with
// nothing saying someone ended it (U1, U2). A failed run is E53b, a run that ends [SILENT] E53c. `E2E_BROWSER=webkit` runs it in WebKit.
import type { Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Stack } from '@orchardworks/agent-e2e/stack';
import { inputs } from './bot-team.js';
import { launchBrowser } from './browser.js';
import { routineBot, startRoutineStack } from './routine-runs.js';

let stack: Stack; let browser: Browser;
beforeAll(async () => { stack = await startRoutineStack(); browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); await stack?.close(); });

it('E53: a routine with a model runs while its bot holds 8 sub-sessions, and ends by itself', async () => {
  const { context, act, botId, runs } = await routineBot(stack, browser);

  // The chief holds the most work sub-sessions it may.
  for (let index = 0; index < 8; index++) await stack.provider.useTool('chief', 'create_sub_session', { name: `Work ${index}`, prompt: 'Hold this.' });
  await expect(stack.provider.useTool('chief', 'create_sub_session', { name: 'One more', prompt: 'Hold this.' })).rejects.toThrow('You already have 8 live sub-sessions');

  // A routine that names a model runs anyway, in a sub-session of its own, and its run is done with its turn.
  await act({ action: 'routine_test', botId, name: 'Progress' });
  await expect.poll(async () => (await runs('Progress'))[0]?.state, { timeout: 30_000 }).toBe('done');

  // Its sub-session ended by itself: the bot's 8 are still its only ones, and the bot read the result once, as a run that needs no ending.
  const listed = await stack.provider.useTool('chief', 'get_sub_session_status', {}) as { sub_sessions: Array<{ name: string }> };
  expect(listed.sub_sessions.map(item => item.name).sort()).toEqual(Array.from({ length: 8 }, (_, index) => `Work ${index}`));
  await expect.poll(() => inputs(stack, 'chief').filter(input => input.kind === 'done' && input.title === 'Progress').map(input => 'body' in input ? input.body : ''), { timeout: 20_000 }).toEqual(['The page is current.']);
  const sent = stack.provider.session('chief')!.sent.join('\n');
  expect(sent).toContain('Its sub-session ended on its own with its turn');
  expect(sent).not.toContain('The person ended this sub-session');
  await context.close();
});
