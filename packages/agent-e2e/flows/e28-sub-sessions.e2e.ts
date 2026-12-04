// E28 (sub-sessions), a bot's own sub-session: the real page, Relay and Controller with a scripted provider. A bot starts a sub-session with
// create_sub_session; the person opens it from the bot's details and it nests under the bot as a work session; it takes messages, is never
// a bot (not in list_bots, whoever saved it), and the Relay marks a plain view of it as a work session of its bot.
import { randomUUID } from 'node:crypto';
import type { Browser, BrowserContext } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createWindowView } from '@orchardworks/agent-remote-protocol';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { hasTools as hasToolsOf, inputs as inputsOf, team as teamOf } from './bot-team.js';
import { launchBrowser, openPage } from './browser.js';
import { showsText } from './page.js';

let stack: Stack; let browser: Browser;
beforeAll(async () => {
  stack = await startStack({ teams: true, tools: true, turns: text => text.includes('Collect the logs.') ? [{ reply: 'Logs saved in /tmp/logs.' }] : undefined, sessions: {
    chief: { title: 'Chief', history: [{ role: 'user', text: 'Plan the release.' }, { role: 'assistant', text: 'Chief is ready.' }] },
    tracker: { title: 'Tracker', history: [{ role: 'user', text: 'Track the build.' }, { role: 'assistant', text: 'Tracker is ready.' }] },
  } });
  browser = await launchBrowser();
});
afterAll(async () => { await browser?.close(); await stack?.close(); });

interface ReadGroup { window: { id: string; views: Array<{ id: string; placement: string; attachedTo?: string; binding?: { nativeSessionId: string; parentNativeSessionId?: string; subSessionOf?: { nativeSessionId: string } } }> }; bots?: { members: Record<string, unknown> } }
async function groupsOf(context: BrowserContext): Promise<{ basePath: string; groups: ReadGroup[] }> {
  const status = await (await context.request.get(stack.origin + '/auth/status')).json() as { basePath: string };
  const { groups } = await (await context.request.get(stack.origin + status.basePath + 'v1/windows')).json() as { groups: ReadGroup[] };
  return { basePath: status.basePath, groups };
}

it('E28: a bot\'s sub-session opened by the person nests under the bot as a work session, takes messages, and is no bot however it was saved', async () => {
  const { context, page } = await openPage(browser, stack.sessionUrl('chief'));
  await teamOf(stack, context);
  await hasToolsOf(stack, 'chief'); await hasToolsOf(stack, 'tracker');
  await page.goto(stack.origin + '/?mode=bot');
  await showsText(page, 'Tracker');
  await page.locator('.lab-bot-row', { hasText: 'Chief' }).first().click();
  await stack.provider.useTool('chief', 'create_sub_session', { name: 'Logs', prompt: 'Collect the logs.' });
  const worker = () => stack.provider.known().filter(id => id.includes('-new-')).at(-1);
  await expect.poll(worker, { timeout: 20_000 }).toBeDefined();

  // Its turn ends with a result, which reaches Chief as input; then its session exists for the page to open.
  await expect.poll(() => inputsOf(stack, 'chief').map(input => input.kind), { timeout: 30_000 }).toContain('done');
  // The person opens it from the bot's details: it nests under Chief as a work session, and the roster still lists two assistants.
  // The page reads the sub-sessions with its roster; a fresh page has the one that was just started.
  await page.goto(stack.origin + '/?mode=bot');
  await page.locator('.lab-bot-row', { hasText: 'Chief' }).first().click();
  const row = page.locator('.lab-assistant-tasks .lab-detail-row-main').first();
  await row.waitFor({ timeout: 30_000 });
  await row.click();
  const nested = page.locator('[data-work-sessions-of="chief"] [data-work-session-place]');
  await expect.poll(() => nested.count(), { timeout: 20_000 }).toBe(1);
  expect(await nested.first().textContent()).toContain('Work session');
  expect(await page.locator('nav[aria-label="Chats"] [data-bot-place]').count()).toBe(2);

  // The Relay holds it as a work session view of Chief, not as a bot.
  const sessionId = worker()!;
  await expect.poll(async () => (await groupsOf(context)).groups.flatMap(group => group.window.views).find(view => view.binding?.nativeSessionId === sessionId)?.binding?.subSessionOf?.nativeSessionId, { timeout: 20_000 }).toBe('chief');
  let { groups } = await groupsOf(context);
  expect(groups.flatMap(group => group.window.views).find(view => view.binding?.nativeSessionId === sessionId)!.binding?.parentNativeSessionId).toBeUndefined();

  // The person talks to it: the message reaches the sub-session's own session.
  await page.locator('.lab-bot-conversation [data-testid="prompt-input"]').click();
  await page.keyboard.type('Compress them');
  await page.locator('.lab-bot-conversation [data-testid="prompt-submit"]').click();
  await expect.poll(() => stack.provider.session(sessionId)?.sent ?? [], { timeout: 20_000 }).toContain('Compress them');

  // No other bot sees it or can reach it.
  const listed = await stack.provider.useTool('tracker', 'list_bots', {}) as { bots: Array<{ name: string }> };
  expect(listed.bots.map(bot => bot.name)).toEqual(['Chief']);

  // A page that saves a plain view of it as a bot cannot: the Relay marks it a work session of Chief and drops its bot details.
  const { basePath } = await groupsOf(context);
  const binding = { hostId: stack.hostId, providerId: stack.provider.providerId, nativeSessionId: sessionId, title: 'Logs' };
  const stray = await context.request.post(stack.origin + basePath + 'v1/windows', { headers: { origin: stack.origin }, data: { operationId: randomUUID(), issuedAt: Date.now(),
    window: { schemaVersion: 3, id: randomUUID(), title: 'Stray', revision: 0, selectedPrimaryViewId: 'stray', selectedViewId: 'stray', views: [createWindowView('stray', binding, 'primary')] },
    bots: { rank: 'n', members: { stray: { name: 'Logs' } } } } });
  expect(stray.ok()).toBe(true);
  ({ groups } = await groupsOf(context));
  const strays = groups.find(group => group.window.views.some(view => view.id === 'stray'))!;
  expect(strays.window.views[0]!.binding?.subSessionOf?.nativeSessionId).toBe('chief');
  expect(Object.keys(strays.bots?.members ?? {})).toEqual([]);
  const after = await stack.provider.useTool('tracker', 'list_bots', {}) as { bots: Array<{ name: string }> };
  expect(after.bots.map(bot => bot.name)).toEqual(['Chief']);
  await context.close();
}, 120_000);
