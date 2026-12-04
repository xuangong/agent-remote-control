// E28, a bot's native subagent: the real page, Relay and Controller with a scripted provider whose session reports a subagent. Opening it from
// the bot's conversation nests it under the bot in Chats, it takes messages like any session, it is never a bot (not in list_bots, whoever saved
// it), and the Relay keeps it a child even when a page saves a view of it without its parent.
import { randomUUID } from 'node:crypto';
import type { Browser, BrowserContext } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createWindowView } from '@orchardworks/agent-remote-protocol';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { hasTools as hasToolsOf, team as teamOf } from './bot-team.js';
import { launchBrowser, openPage } from './browser.js';
import { showsText } from './page.js';

let stack: Stack; let browser: Browser;
beforeAll(async () => {
  stack = await startStack({ teams: true, tools: true, children: { chief: [{ id: 'reviewer', title: 'Review transport' }] }, sessions: {
    chief: { title: 'Chief', history: [{ role: 'user', text: 'Plan the release.' }, { role: 'assistant', text: 'Chief is ready.' }] },
    tracker: { title: 'Tracker', history: [{ role: 'user', text: 'Track the build.' }, { role: 'assistant', text: 'Tracker is ready.' }] },
  } });
  browser = await launchBrowser();
});
afterAll(async () => { await browser?.close(); await stack?.close(); });

interface ReadGroup { window: { id: string; views: Array<{ id: string; placement: string; attachedTo?: string; binding?: { nativeSessionId: string; parentNativeSessionId?: string } }> }; bots?: { members: Record<string, unknown> } }
async function groupsOf(context: BrowserContext): Promise<{ basePath: string; groups: ReadGroup[] }> {
  const status = await (await context.request.get(stack.origin + '/auth/status')).json() as { basePath: string };
  const { groups } = await (await context.request.get(stack.origin + status.basePath + 'v1/windows')).json() as { groups: ReadGroup[] };
  return { basePath: status.basePath, groups };
}

it('E28: a subagent opened from its bot nests under it, takes messages, and is no bot however it was saved', async () => {
  const { context, page } = await openPage(browser, stack.sessionUrl('chief'));
  await teamOf(stack, context);
  await hasToolsOf(stack, 'chief'); await hasToolsOf(stack, 'tracker');
  await page.goto(stack.origin + '/?mode=bot');
  await showsText(page, 'Tracker');
  await page.locator('.lab-bot-row', { hasText: 'Chief' }).first().click();
  const child = page.locator('.lab-bot-conversation [data-child-session-id="reviewer"]');
  await child.waitFor({ state: 'attached' });
  if (!await child.isVisible()) await page.locator('.lab-bot-conversation details.agent-child-sessions > summary').first().click();
  await child.click();

  // It nests under Chief, tagged as a subagent, and the roster still lists two assistants.
  const nested = page.locator('[data-subagents-of="chief"] [data-subagent-place]');
  await expect.poll(() => nested.count(), { timeout: 20_000 }).toBe(1);
  expect(await nested.first().textContent()).toContain('Review transport');
  expect(await page.locator('nav[aria-label="Chats"] [data-bot-place]').count()).toBe(2);

  // The Relay holds it as a child view attached to Chief, not as a bot.
  await expect.poll(async () => (await groupsOf(context)).groups.flatMap(group => group.window.views).find(view => view.binding?.nativeSessionId === 'reviewer')?.attachedTo, { timeout: 20_000 }).toBe('chief');
  let { groups } = await groupsOf(context);
  const saved = groups.flatMap(group => group.window.views).find(view => view.binding?.nativeSessionId === 'reviewer')!;
  expect(saved.binding?.parentNativeSessionId).toBe('chief');

  // The person talks to it: the message reaches the subagent's own session.
  await page.locator('.lab-bot-conversation [data-testid="prompt-input"]').click();
  await page.keyboard.type('Check the second file');
  await page.locator('.lab-bot-conversation [data-testid="prompt-submit"]').click();
  await expect.poll(() => stack.provider.session('reviewer')?.sent ?? [], { timeout: 20_000 }).toContain('Check the second file');

  // No other bot sees it or can reach it.
  const listed = await stack.provider.useTool('tracker', 'list_bots', {}) as { bots: Array<{ name: string }> };
  expect(listed.bots.map(bot => bot.name)).toEqual(['Chief']);

  // A page that saves a view of it with no parent cannot make it a bot: the Relay marks it a child of Chief.
  const { basePath } = await groupsOf(context);
  const binding = { hostId: stack.hostId, providerId: stack.provider.providerId, nativeSessionId: 'reviewer', title: 'Review transport' };
  const stray = await context.request.post(stack.origin + basePath + 'v1/windows', { headers: { origin: stack.origin }, data: { operationId: randomUUID(), issuedAt: Date.now(),
    window: { schemaVersion: 3, id: randomUUID(), title: 'Stray', revision: 0, selectedPrimaryViewId: 'stray', selectedViewId: 'stray', views: [createWindowView('stray', binding, 'primary')] },
    bots: { rank: 'n', members: { stray: { name: 'Review transport' } } } } });
  expect(stray.ok()).toBe(true);
  ({ groups } = await groupsOf(context));
  const strays = groups.find(group => group.window.views.some(view => view.id === 'stray'))!;
  expect(strays.window.views[0]!.binding?.parentNativeSessionId).toBe('chief');
  expect(Object.keys(strays.bots?.members ?? {})).toEqual([]);
  const after = await stack.provider.useTool('tracker', 'list_bots', {}) as { bots: Array<{ name: string }> };
  expect(after.bots.map(bot => bot.name)).toEqual(['Chief']);
  await context.close();
}, 120_000);
