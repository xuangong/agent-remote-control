// E37, message priority: the real page, Relay and Controller, with scripted sessions that take tools. Chief asks Tracker urgently and Tracker is given the
// message at once, marked urgent; Tracker's answer names no priority and goes urgent, since Chief waits on it. A normal progress note from Tracker is kept back from Chief, and arrives with Chief's next input,
// read after an urgent message that came later. `E2E_BROWSER=webkit` runs it in WebKit.
import type { Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { hasTools, inputs, team } from './bot-team.js';
import { launchBrowser, openPage } from './browser.js';

let stack: Stack; let browser: Browser;
beforeAll(async () => {
  stack = await startStack({ teams: true, tools: true,
    sessions: { chief: { title: 'Chief', history: [{ role: 'user', text: 'Plan the release.' }, { role: 'assistant', text: 'Chief is ready.' }] },
      tracker: { title: 'Tracker', history: [{ role: 'user', text: 'Track the build.' }, { role: 'assistant', text: 'Tracker is ready.' }] } } });
  browser = await launchBrowser();
});
afterAll(async () => { await browser?.close(); await stack?.close(); });

it('E37: an urgent message reaches an idle bot at once and is read first; a normal one waits for the receiver\'s next input', async () => {
  const { context } = await openPage(browser, stack.origin + '/');
  await team(stack, context);
  await hasTools(stack, 'chief');
  await hasTools(stack, 'tracker');
  const messages = (id: string) => inputs(stack, id).filter((input): input is Extract<typeof input, { kind: 'assistant' }> => input.kind === 'assistant');

  // An urgent request reaches Tracker, idle, at once, and its frame says so.
  const asked = await stack.provider.useTool('chief', 'message', { to: 'Tracker', text: 'Is the build green?', priority: 'urgent' }) as { messageId: string };
  await expect.poll(() => messages('tracker').at(-1), { timeout: 20_000 }).toMatchObject({ from: 'Chief', urgent: true, body: 'Is the build green?' });
  // The answer names no priority: it answers an urgent request, so it goes urgent and the result says so.
  expect(await stack.provider.useTool('tracker', 'message', { to: 'Chief', text: 'Green.', reply_to: asked.messageId })).toMatchObject({ priority: 'urgent' });
  await expect.poll(() => messages('chief').at(-1), { timeout: 20_000 }).toMatchObject({ from: 'Tracker', urgent: true, body: 'Green.' });

  // A note that nothing makes urgent goes normal and is kept back: Chief, idle, is not given it.
  expect(await stack.provider.useTool('tracker', 'message', { to: 'Chief', text: 'Nightly run started.' })).toMatchObject({ priority: 'normal' });
  await new Promise(resolve => setTimeout(resolve, 3_000));
  expect(messages('chief').map(message => message.body)).not.toContain('Nightly run started.');

  // Chief's next input, an urgent message, brings it, read after the urgent one.
  await stack.provider.useTool('tracker', 'message', { to: 'Chief', text: 'Main is red.', priority: 'urgent', operationId: 'e37-red' });
  await expect.poll(() => messages('chief').map(message => message.body).slice(-2), { timeout: 20_000 }).toEqual(['Main is red.', 'Nightly run started.']);
  await context.close();
});
