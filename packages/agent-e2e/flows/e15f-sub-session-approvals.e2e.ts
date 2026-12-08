// E15f, a sub-session's standing approval (bots plan 9d): the real page, Relay and Controller, with a scripted sub-session that asks for an
// approval. The person allows it "for this sub-session in this folder"; its bot then hands it more work, which is a new chain, and the next
// approval in the same folder is answered without the person.
import type { Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { hasTools as hasToolsOf, inputs, team as teamOf } from './bot-team.js';
import { launchBrowser, openPage } from './browser.js';
import { holdsText } from './page.js';

let stack: Stack; let browser: Browser;
beforeAll(async () => {
  stack = await startStack({ teams: true, tools: true,
    turns: text => text.includes('Run the first check.') ? [{ approval: 'Run the check', command: 'make first-check' }, { reply: 'First check passed.' }]
      : text.includes('Run the second check.') ? [{ approval: 'Run the check', command: 'make second-check', toolName: 'Edit' }, { reply: 'Second check passed.' }] : undefined,
    sessions: {
      chief: { title: 'Chief', history: [{ role: 'user', text: 'Plan the release.' }, { role: 'assistant', text: 'Chief is ready.' }] },
      tracker: { title: 'Tracker', history: [{ role: 'user', text: 'Track the build.' }, { role: 'assistant', text: 'Tracker is ready.' }] },
    } });
  browser = await launchBrowser();
});
afterAll(async () => { await browser?.close(); await stack?.close(); });

it('E15f: a sub-session\'s approval for its folder holds after its bot hands it more work in another chain', async () => {
  const { context, page } = await openPage(browser, stack.sessionUrl('chief'));
  await teamOf(stack, context);
  await hasToolsOf(stack, 'chief');
  const created = await stack.provider.useTool('chief', 'create_sub_session', { name: 'Checks', prompt: 'Run the first check.' }) as { sub_session_id: string };
  const worker = () => stack.provider.known().filter(id => id.includes('-new-')).at(-1);
  await expect.poll(worker, { timeout: 20_000 }).toBeDefined();

  // The person opens the sub-session and allows its request for this sub-session in this folder.
  await page.goto(stack.sessionUrl(worker()!));
  const cards = page.locator('.agent-tool-approval');
  await cards.first().waitFor({ timeout: 30_000 });
  // Its bot reads the pending approval in the sub-session's status: what it asks and since when.
  await expect.poll(async () => (await stack.provider.useTool('chief', 'get_sub_session_status', {}) as { sub_sessions: Array<Record<string, unknown>> }).sub_sessions[0], { timeout: 20_000 })
    .toMatchObject({ lifecycle: 'needs_you', pending_approval: { summary: 'Run the check make first-check', since_ms: expect.any(Number), waiting_for_ms: expect.any(Number) } });
  expect(await cards.first().getByRole('button', { name: 'Allow for this chain in this folder', exact: true }).count()).toBe(0);
  await cards.first().getByRole('button', { name: 'Allow for this sub-session in this folder', exact: true }).click();
  await holdsText(page, 'First check passed.');

  // Its bot hands it more work: a call outside any turn of the person's, so a chain of its own. Its request in the same folder is answered at once.
  await stack.provider.useTool('chief', 'send_to_sub_session', { sub_session_id: created.sub_session_id, message: 'Run the second check.', title: 'Second check' });
  await holdsText(page, 'Second check passed.', 30_000);
  expect(await cards.count()).toBe(0);
  // Both requests cleared within the settle window, the second by the folder rule alone: the bot reads the results and never a request for the person.
  await expect.poll(() => inputs(stack, 'chief').filter(input => input.kind === 'done').length, { timeout: 30_000 }).toBe(2);
  expect(inputs(stack, 'chief').filter(input => input.kind === 'needs_you' || input.kind === 'resolved')).toEqual([]);
  await context.close();
}, 120_000);
