// E53, a routine's run in a sub-session of its own behaves as a one-off job: the real page, Relay and Controller, with a scripted provider. The bot holds
// its 8 work sub-sessions; a routine that names a model still runs, its sub-session ends by itself with its turn, and the bot reads the result with
// nothing saying someone ended it. A run whose turn fails tells the bot once, with the cause and the fix; a second failure for the same cause is only
// recorded. A run that ends [SILENT] wakes nobody, and carries what it found to the next run (W31, W35). `E2E_BROWSER=webkit` runs it in WebKit.
import type { Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { ChainView } from '@orchardworks/agent-remote-protocol';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { hasTools, inputs, team } from './bot-team.js';
import { launchBrowser, openPage } from './browser.js';

const SUMMARY = 'Sum up the day on the page.', QUIET = 'Say what changed since the last run.', BROKEN = 'Sum up with a model that does not run.', MODEL_ERROR = 'There is an issue with the selected model (no-such-model).';
let stack: Stack; let browser: Browser;
beforeAll(async () => {
  stack = await startStack({ teams: true, tools: true,
    turns: text => text.includes(BROKEN) ? [{ fail: MODEL_ERROR }] : text.includes(QUIET) ? [{ reply: 'Read the board since the last run.\n[SILENT]' }] : text.includes(SUMMARY) ? [{ reply: 'The page is current.' }] : text.includes('Hold this.') ? [{ reply: 'Holding.' }] : undefined,
    sessions: { chief: { title: 'Chief', history: [{ role: 'user', text: 'Plan the release.' }, { role: 'assistant', text: 'Chief is ready.' }] },
      tracker: { title: 'Tracker', history: [{ role: 'user', text: 'Track the build.' }, { role: 'assistant', text: 'Tracker is ready.' }] } } });
  browser = await launchBrowser();
});
afterAll(async () => { await browser?.close(); await stack?.close(); });

it('E53: a routine with a model runs while its bot holds 8 sub-sessions, ends by itself, and a failed run tells the bot once', async () => {
  const { context } = await openPage(browser, stack.origin + '/?page=settings&group=assistants');
  const status = await (await context.request.get(stack.origin + '/auth/status')).json() as { basePath: string };
  const chains = `${stack.origin}${status.basePath}v1/remote/chains`;
  const view = async () => await (await context.request.get(chains)).json() as ChainView;
  const act = async (action: unknown) => { const response = await context.request.post(`${chains}/action`, { headers: { origin: stack.origin }, data: action }); if (!response.ok()) throw new Error(`${response.status()} ${await response.text()}`); return response.json(); };
  await team(stack, context);
  await hasTools(stack, 'chief');

  // The chief holds the most work sub-sessions it may.
  for (let index = 0; index < 8; index++) await stack.provider.useTool('chief', 'create_sub_session', { name: `Work ${index}`, prompt: 'Hold this.' });
  await expect(stack.provider.useTool('chief', 'create_sub_session', { name: 'One more', prompt: 'Hold this.' })).rejects.toThrow('You already have 8 live sub-sessions');

  // A routine that names a model runs anyway, in a sub-session of its own, and its run is done with its turn.
  const set = await stack.provider.useTool('chief', 'set_routine', { name: 'Progress', every_minutes: 60, prompt: SUMMARY, model: 'claude-haiku-4-5' }) as { routines: Array<{ name: string }> };
  expect(set.routines.map(routine => routine.name)).toContain('Progress');
  await expect.poll(async () => Object.keys((await view()).routines ?? {}).length, { timeout: 15_000 }).toBe(1);
  const botId = Object.keys((await view()).routines!)[0]!;
  const runs = async (name: string) => ((await view()).routines?.[botId] ?? []).find(routine => routine.name === name)?.runs ?? [];
  await act({ action: 'routine_test', botId, name: 'Progress' });
  await expect.poll(async () => (await runs('Progress'))[0]?.state, { timeout: 30_000 }).toBe('done');

  // Its sub-session ended by itself: the bot's 8 are still its only ones, and the bot read the result once, as a run that needs no ending.
  const listed = await stack.provider.useTool('chief', 'get_sub_session_status', {}) as { sub_sessions: Array<{ name: string }> };
  expect(listed.sub_sessions.map(item => item.name).sort()).toEqual(Array.from({ length: 8 }, (_, index) => `Work ${index}`));
  await expect.poll(() => inputs(stack, 'chief').filter(input => input.kind === 'done' && input.title === 'Progress').map(input => 'body' in input ? input.body : ''), { timeout: 20_000 }).toEqual(['The page is current.']);
  const sent = stack.provider.session('chief')!.sent.join('\n');
  expect(sent).toContain('Its sub-session ended on its own with its turn');
  expect(sent).not.toContain('The person ended this sub-session');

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
  await expect.poll(() => inputs(stack, 'chief').filter(input => input.kind === 'done' && input.title === 'Progress').length, { timeout: 30_000 }).toBe(2);
  expect(notices()).toHaveLength(1);
  expect(inputs(stack, 'chief').filter(input => input.kind === 'failed' && input.title === 'Broken')).toEqual([]);

  // A run that ends [SILENT] wakes nobody (W31): its run says so, and once a later result has reached the bot, nothing of it came before.
  // The next run of that routine is given what it found and the time to read the board since (W35); every routine has its daily cap (W34).
  await act({ action: 'routine_set', botId, name: 'Quiet', schedule: { kind: 'every', minutes: 60 }, prompt: QUIET, model: 'claude-haiku-4-5', maxUsdPerDay: 2 });
  await act({ action: 'routine_test', botId, name: 'Quiet' });
  await expect.poll(async () => (await runs('Quiet'))[0], { timeout: 30_000 }).toMatchObject({ state: 'done', reason: 'silent: nothing for the bot' });
  await act({ action: 'routine_test', botId, name: 'Progress' });
  await expect.poll(() => inputs(stack, 'chief').filter(input => input.kind === 'done' && input.title === 'Progress').length, { timeout: 30_000 }).toBe(3);
  expect(inputs(stack, 'chief').filter(input => 'title' in input && input.title === 'Quiet')).toEqual([]);
  const quiet = ((await view()).routines?.[botId] ?? []).find(routine => routine.name === 'Quiet')!;
  expect(quiet).toMatchObject({ maxUsdPerDay: 2, carry: { run: 1, summary: 'Nothing to report.' } });
  await context.close();
});
