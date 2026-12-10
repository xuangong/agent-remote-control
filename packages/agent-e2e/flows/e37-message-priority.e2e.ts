// E37, message priority: the real page, Relay and Controller, with scripted sessions that take tools and input inside a running turn. A bot's message is
// urgent by default (operating model 2.4): Chief's request reaches Tracker while Tracker's turn still runs, and Chief reads the receipt (delivered, seen
// inside the running turn, answered). A note marked not urgent is kept back from Chief and arrives with Chief's next input, read after the urgent one
// that came later. `E2E_BROWSER=webkit` runs it in WebKit.
import type { Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { hasTools, inputs, team } from './bot-team.js';
import { launchBrowser, openPage } from './browser.js';

let stack: Stack; let browser: Browser;
beforeAll(async () => {
  stack = await startStack({ teams: true, tools: true, steer: true, turns: text => text.includes('Watch the build.') ? [{ reply: 'Watching.' }, { awaitSteer: true }] : undefined,
    sessions: { chief: { title: 'Chief', history: [{ role: 'user', text: 'Plan the release.' }, { role: 'assistant', text: 'Chief is ready.' }] },
      tracker: { title: 'Tracker', history: [{ role: 'user', text: 'Track the build.' }, { role: 'assistant', text: 'Tracker is ready.' }] } } });
  browser = await launchBrowser();
});
afterAll(async () => { await browser?.close(); await stack?.close(); });

type Listing = { bots: Array<{ name: string; your_messages?: Array<{ id: string; delivered?: string; seen_in?: string; answered?: true }> }> };

it('E37: a bot\'s message joins the receiver\'s running turn by default and its sender reads the receipt; one marked not urgent waits for the receiver\'s next input', async () => {
  const { context } = await openPage(browser, stack.origin + '/');
  await team(stack, context);
  await hasTools(stack, 'chief');
  await hasTools(stack, 'tracker');
  const messages = (id: string) => inputs(stack, id).filter((input): input is Extract<typeof input, { kind: 'assistant' }> => input.kind === 'assistant');

  // Tracker is in a turn that keeps running; Chief's request, which names no priority, joins it.
  // A message that names no priority is urgent: it reaches Tracker, idle, at once, starts its turn, and its frame says urgent.
  expect(await stack.provider.useTool('chief', 'message', { to: 'Tracker', text: 'Watch the build.', operationId: 'e37-watch' })).toMatchObject({ priority: 'urgent' });
  await expect.poll(() => messages('tracker').at(-1), { timeout: 20_000 }).toMatchObject({ from: 'Chief', urgent: true, body: 'Watch the build.' });
  await expect.poll(() => stack.provider.session('tracker')?.isRunning(), { timeout: 20_000 }).toBe(true);
  const asked = await stack.provider.useTool('chief', 'message', { to: 'Tracker', text: 'Is the build green?' }) as { messageId: string; priority?: string };
  expect(asked).toMatchObject({ priority: 'urgent' });
  await expect.poll(() => stack.provider.session('tracker')?.joined.some(text => text.includes('Is the build green?')), { timeout: 20_000 }).toBe(true);
  await expect.poll(() => stack.provider.session('tracker')?.isRunning(), { timeout: 20_000 }).toBe(false);
  // The turn that took the steered message ended, and the Relay no longer shows Tracker working (item 52).
  const presence = async () => ((await stack.provider.useTool('chief', 'list_bots', {})) as { bots: Array<{ name: string; presence?: { state: string } }> }).bots.find(bot => bot.name === 'Tracker')?.presence?.state;
  await expect.poll(presence, { timeout: 20_000 }).not.toBe('working');
  expect(await presence()).toBeDefined();
  expect(await stack.provider.useTool('tracker', 'message', { to: 'Chief', text: 'Green.', reply_to: asked.messageId })).toMatchObject({ priority: 'urgent' });
  await expect.poll(() => messages('chief').at(-1), { timeout: 20_000 }).toMatchObject({ from: 'Tracker', urgent: true, body: 'Green.' });
  const receipt = async () => ((await stack.provider.useTool('chief', 'list_bots', {})) as Listing).bots.find(bot => bot.name === 'Tracker')?.your_messages?.find(item => item.id === asked.messageId);
  await expect.poll(receipt, { timeout: 20_000 }).toMatchObject({ delivered: expect.any(String), seen_in: 'running turn', answered: true });

  // A note marked not urgent is kept back: Chief, idle, is not given it.
  expect(await stack.provider.useTool('tracker', 'message', { to: 'Chief', text: 'Nightly run started.', priority: 'not_urgent' })).toMatchObject({ priority: 'not_urgent' });
  await new Promise(resolve => setTimeout(resolve, 3_000));
  expect(messages('chief').map(message => message.body)).not.toContain('Nightly run started.');

  // Chief's next input, an urgent message, brings it, read after the urgent one.
  await stack.provider.useTool('tracker', 'message', { to: 'Chief', text: 'Main is red.', operationId: 'e37-red' });
  await expect.poll(() => messages('chief').map(message => message.body).slice(-2), { timeout: 20_000 }).toEqual(['Main is red.', 'Nightly run started.']);
  await context.close();
});
