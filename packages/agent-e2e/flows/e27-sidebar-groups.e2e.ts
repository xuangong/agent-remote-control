// E27, groups from the Chats sidebar: the real page, Relay and Controller. A group is made from the + menu, an assistant is dragged onto it
// with the mouse, and the Relay keeps a chief and the bot it recruited in one group: dragging the recruited bot moves the chief's team.
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { hasTools as hasToolsOf, team as teamOf } from './bot-team.js';
import { launchBrowser, openPage } from './browser.js';
import { showsText } from './page.js';

let stack: Stack; let browser: Browser;
beforeAll(async () => {
  stack = await startStack({ teams: true, tools: true, sessions: {
    chief: { title: 'Chief', history: [{ role: 'user', text: 'Plan the release.' }, { role: 'assistant', text: 'Chief is ready.' }] },
    tracker: { title: 'Tracker', history: [{ role: 'user', text: 'Track the build.' }, { role: 'assistant', text: 'Tracker is ready.' }] },
  } });
  browser = await launchBrowser();
});
afterAll(async () => { await browser?.close(); await stack?.close(); });

/** The groups of the account as the Relay holds them: each group's title and the names of its bots. */
async function groupsOf(context: BrowserContext): Promise<Array<{ title: string; id: string; views: string[] }>> {
  const status = await (await context.request.get(stack.origin + '/auth/status')).json() as { basePath: string };
  const { groups } = await (await context.request.get(stack.origin + status.basePath + 'v1/windows')).json() as { groups: Array<{ window: { id: string; title: string; views: Array<{ id: string }> }; bots?: { members: Record<string, { name?: string }> } }> };
  return groups.map(group => ({ id: group.window.id, title: group.window.title, views: group.window.views.map(view => group.bots?.members[view.id]?.name ?? view.id).sort() }));
}
const section = (page: Page, title: string) => page.locator('.lab-chat-group').filter({ has: page.locator('.lab-chat-group-title', { hasText: new RegExp(`^\\s*${title}\\s*$`) }) });
async function drag(page: Page, from: ReturnType<Page['locator']>, to: ReturnType<Page['locator']>, during?: () => Promise<void>) {
  await from.scrollIntoViewIfNeeded();
  const a = (await from.boundingBox())!, b = (await to.boundingBox())!;
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2); await page.mouse.down();
  await page.mouse.move(a.x + a.width / 2 + 10, a.y + a.height / 2 + 10, { steps: 3 });
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 });
  await during?.();
  await page.mouse.up();
}

it('E27: a group made from the + menu takes an assistant by a drag, and a recruited bot drags its chief and the team with it', async () => {
  // The chief's session is open first, so the Controller knows it as a bot once its group exists; then the page shows Chats.
  const { context, page } = await openPage(browser, stack.sessionUrl('chief'));
  await teamOf(stack, context);
  await hasToolsOf(stack, 'chief');
  await page.goto(stack.origin + '/?mode=bot');
  expect(await stack.provider.useTool('chief', 'create_bot', { name: 'Scribe', mission: 'Keep the release notes.' })).toMatchObject({ status: 'ready' });
  await showsText(page, 'Scribe');
  expect((await groupsOf(context)).find(group => group.title === 'Release')!.views).toEqual(['Chief', 'Scribe', 'Tracker']);

  await page.locator('.lab-sidebar-header').getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByRole('menuitem', { name: 'New group', exact: true }).click();
  await page.locator('dialog.orchard-sheet[open]').getByRole('textbox', { name: 'Group name' }).fill('Archive');
  await page.locator('dialog.orchard-sheet[open]').getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => section(page, 'Archive').count()).toBe(1);

  // Tracker has no chief but the person: it moves alone.
  await drag(page, section(page, 'Release').locator('.lab-bot-row', { hasText: 'Tracker' }), section(page, 'Archive').locator('.lab-chat-group-head'));
  await expect.poll(async () => (await groupsOf(context)).find(group => group.title === 'Archive')?.views, { timeout: 20_000 }).toEqual(['Tracker']);
  // Scribe was recruited by Chief: the drag says so, and the Relay moves both.
  await drag(page, section(page, 'Release').locator('.lab-bot-row', { hasText: 'Scribe' }), section(page, 'Archive').locator('.lab-chat-group-head'),
    async () => { await expect.poll(() => page.locator('.lab-roster-ghost').textContent()).toContain('moves Chief’s team (2)'); });
  await expect.poll(async () => (await groupsOf(context)).find(group => group.title === 'Archive')?.views, { timeout: 20_000 }).toEqual(['Chief', 'Scribe', 'Tracker']);
  const release = (await groupsOf(context)).find(group => group.title === 'Release');
  expect(release?.views ?? []).toEqual([]);
  await context.close();
});
