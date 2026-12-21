// E17, a bot's workbench: the real page, Relay and Controller, with scripted sessions that take tools. The bot starts and ends
// sub-sessions in its model's place (`useTool`); the page shows them as tiles of the bot's workbench without writing the Window, the ledger
// beside them links an item's owner to its tile, and a free workbench is bound to a bot and unbound again with its tiles kept.
import { randomUUID } from 'node:crypto';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createWindowView } from '@orchardworks/agent-remote-protocol';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { hasTools as hasToolsOf, team as teamOf } from './bot-team.js';
import { launchBrowser, openPage } from './browser.js';
import { showsText } from './page.js';

let stack: Stack; let browser: Browser;
beforeAll(async () => {
  stack = await startStack({ teams: true, tools: true,
    turns: text => text.includes('Collect the logs.') ? [{ reply: 'Logs saved in /tmp/logs.' }] : text.includes('Collect the tests.') ? [{ reply: 'Two tests fail.' }] : undefined,
    sessions: { chief: { title: 'Chief', history: [{ role: 'user', text: 'Plan the release.' }, { role: 'assistant', text: 'Chief is ready.' }] },
      tracker: { title: 'Tracker', history: [{ role: 'user', text: 'Track the build.' }, { role: 'assistant', text: 'Tracker is ready.' }] } } });
  browser = await launchBrowser();
});
afterAll(async () => { await browser?.close(); await stack?.close(); });

const windowsApi = async (context: BrowserContext) => {
  const status = await (await context.request.get(stack.origin + '/auth/status')).json() as { basePath: string };
  return stack.origin + status.basePath + 'v1/windows';
};
type Group = { window: { id: string; revision: number; views: Array<{ id: string; feature?: { kind: string; id: string }; binding?: { nativeSessionId: string } }> }; bots?: { members: Record<string, { botId?: string; name?: string }> } };
const groups = async (context: BrowserContext) => (await (await context.request.get(await windowsApi(context))).json() as { groups: Group[] }).groups;
const botIdOf = async (context: BrowserContext, name: string) => (await groups(context)).flatMap(group => Object.values(group.bots?.members ?? {})).find(member => member.name === name)!.botId!;

/** The workbench the page makes for a bot: a Window for it alone, with the bot's session as its tagged main tile. */
async function bindingWorkbench(context: BrowserContext, botId: string, nativeSessionId: string, title: string): Promise<string> {
  const id = `wb-${botId}`;
  const view = { ...createWindowView('main', { hostId: stack.hostId, providerId: stack.provider.providerId, nativeSessionId, title }, 'primary'), feature: { kind: 'bot', id: botId }, bindingPolicy: 'managed' };
  const response = await context.request.post(await windowsApi(context), { headers: { origin: stack.origin }, data: { operationId: randomUUID(), issuedAt: Date.now(),
    window: { schemaVersion: 3, id, title, revision: 0, selectedPrimaryViewId: 'main', selectedViewId: 'main', views: [view] }, presentation: { bots: false } } });
  if (!response.ok()) throw new Error(`The workbench could not be created (${response.status()}).`);
  return id;
}
const tiles = (page: Page) => page.locator('[data-primary-group-id^="sub:"]');
const revisionOf = async (context: BrowserContext, id: string) => (await groups(context)).find(group => group.window.id === id)!.window.revision;

it('E17: the bot starts and ends sub-sessions and its workbench shows them as tiles without writing the Window', async () => {
  const { context, page } = await openPage(browser, stack.sessionUrl('chief'));
  await teamOf(stack, context);
  await hasToolsOf(stack, 'chief');
  const workbench = await bindingWorkbench(context, await botIdOf(context, 'Chief'), 'chief', 'Chief');
  await page.goto(`${stack.origin}/?mode=window&window=${workbench}`);
  await showsText(page, 'Chief is ready.');
  await expect.poll(() => page.locator('.lab-workbench-header').count(), { timeout: 20_000 }).toBe(1);
  const revision = await revisionOf(context, workbench);
  const started = [];
  for (const name of ['Logs', 'Tests']) started.push(await stack.provider.useTool('chief', 'create_sub_session', { name, prompt: `Collect the ${name.toLowerCase()}.` }) as { sub_session_id: string });
  await expect.poll(() => tiles(page).count(), { timeout: 30_000 }).toBe(2);
  // Each tile stands folded until the person opens it, and the bot's work never edited the Window.
  for (const tile of await tiles(page).all()) expect(await tile.getAttribute('data-minimized')).toBe('true');
  expect(await revisionOf(context, workbench)).toBe(revision);
  // Ending one moves it to the Ended fold.
  await stack.provider.useTool('chief', 'stop_sub_session', { sub_session_id: started[0]!.sub_session_id });
  await expect.poll(() => page.locator('[data-primary-group-id="group:ended"]').count(), { timeout: 30_000 }).toBe(1);
  await expect.poll(() => tiles(page).count(), { timeout: 30_000 }).toBe(1);
  expect(await revisionOf(context, workbench)).toBe(revision);
  // The person opens the remaining tile: its conversation, with the result its turn ended with.
  await tiles(page).first().locator('button.lab-folded-bot').click();
  await showsText(page, 'Two tests fail.');
  await context.close();
});

it('E17: an item of the ledger links its owner to the sub-session\'s tile', async () => {
  const { context, page } = await openPage(browser, stack.sessionUrl('chief'));
  await teamOf(stack, context);
  await hasToolsOf(stack, 'chief');
  const workbench = await bindingWorkbench(context, await botIdOf(context, 'Chief'), 'chief', 'Chief');
  await stack.provider.useTool('chief', 'update_board', { items: [{ title: 'Collect the logs' }] });
  await stack.provider.useTool('chief', 'create_sub_session', { name: 'Logs', prompt: 'Collect the logs.', tracked_task_keys: [1] });
  await page.goto(`${stack.origin}/?mode=window&window=${workbench}`);
  await page.getByRole('button', { name: 'Ledger', exact: true }).first().waitFor();
  const ledger = page.locator('.lab-workbench-ledger');
  if (!await ledger.count()) await page.getByRole('button', { name: 'Ledger', exact: true }).first().click();
  await expect.poll(() => ledger.textContent(), { timeout: 30_000 }).toContain('Collect the logs');
  await ledger.locator('.lab-board-toggle').first().click();
  await ledger.getByRole('button', { name: /Open Logs/ }).first().click();
  await expect.poll(() => page.locator('.lab-derived-tile').count(), { timeout: 20_000 }).toBe(1);
  await context.close();
});

it('E17: a free workbench is bound to a bot and unbound again, keeping its tiles', async () => {
  const { context, page } = await openPage(browser, stack.sessionUrl('chief'));
  const groupId = await teamOf(stack, context);
  await hasToolsOf(stack, 'chief');
  await page.goto(`${stack.origin}/?mode=window&window=${groupId}`);
  await page.getByRole('button', { name: 'Group actions', exact: true }).waitFor();
  const choose = async (item: string) => { await page.getByRole('button', { name: 'Group actions', exact: true }).click(); await page.getByRole('menuitem', { name: item }).click(); };
  expect(await page.locator('.lab-workbench-header').count()).toBe(0);
  await choose('Bind to a bot…');
  await page.getByRole('dialog').getByRole('button', { name: 'Chief', exact: true }).click();
  await expect.poll(() => page.locator('.lab-workbench-header').count(), { timeout: 20_000 }).toBe(1);
  await expect.poll(async () => (await groups(context)).find(group => group.window.id === groupId)!.window.views.find(view => view.feature?.kind === 'bot')?.binding?.nativeSessionId, { timeout: 20_000 }).toBe('chief');
  await choose('Unbind from Chief');
  await page.getByRole('dialog').getByRole('button', { name: 'Unbind', exact: true }).click();
  await expect.poll(() => page.locator('.lab-workbench-header').count(), { timeout: 20_000 }).toBe(0);
  await expect.poll(async () => (await groups(context)).find(group => group.window.id === groupId)!.window.views.some(view => view.feature?.kind === 'bot'), { timeout: 20_000 }).toBe(false);
  const unbound = (await groups(context)).find(group => group.window.id === groupId)!.window;
  expect(unbound.views.map(view => view.binding?.nativeSessionId)).toEqual(expect.arrayContaining(['chief', 'tracker']));
  await context.close();
});

it('E17: on a phone the workbench is a list, a row pushes the sub-session full screen and Back returns to the list', async () => {
  const { context, page } = await openPage(browser, stack.sessionUrl('chief'), { mobile: true, viewport: { width: 390, height: 844 } });
  await teamOf(stack, context);
  await hasToolsOf(stack, 'chief');
  const workbench = await bindingWorkbench(context, await botIdOf(context, 'Chief'), 'chief', 'Chief');
  await stack.provider.useTool('chief', 'create_sub_session', { name: 'Phone check', prompt: 'Collect the tests.' });
  await page.goto(`${stack.origin}/?mode=window&window=${workbench}`);
  const overview = page.locator('.lab-workbench-overview');
  await expect.poll(() => overview.count(), { timeout: 30_000 }).toBe(1);
  // Sub-sessions of the flows before it are still the bot's, so the row is found by its own name.
  await expect.poll(() => overview.locator('[data-tile^="sub:"]', { hasText: 'Phone check' }).count(), { timeout: 30_000 }).toBe(1);
  // A phone opens a Window address with the sessions drawer over it; dismissing it shows the workbench.
  await page.keyboard.press('Escape');
  expect(await page.locator('[data-primary-group-id]').count()).toBe(0);
  // The row is tapped once nothing covers it: the drawer takes a moment to leave.
  const row = overview.locator('[data-tile^="sub:"]', { hasText: 'Phone check' });
  await expect.poll(() => row.evaluate(element => { const box = element.getBoundingClientRect(); return element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)); }), { timeout: 10_000 }).toBe(true);
  await row.click();
  await showsText(page, 'Two tests fail.');
  expect(await overview.count()).toBe(0);
  await page.getByRole('button', { name: /^‹/ }).click();
  await expect.poll(() => overview.count(), { timeout: 10_000 }).toBe(1);
  await context.close();
});

async function openLedgerItem(page: Page, workbench: string, key: number) {
  await page.goto(`${stack.origin}/?mode=window&window=${workbench}`);
  const toggle = page.getByRole('button', { name: 'Ledger', exact: true }).first();
  await toggle.waitFor();
  const ledger = page.locator('.lab-workbench-ledger');
  if (!await ledger.count()) await toggle.click();
  const row = ledger.locator(`[data-board-item="${key}"]`);
  await row.locator('.lab-board-toggle').click();
  return { ledger, row };
}

it('E17: a second ledger cannot close an item another page changed while the form was open', async () => {
  const { context, page } = await openPage(browser, stack.sessionUrl('chief'));
  try {
    await teamOf(stack, context);
    await hasToolsOf(stack, 'chief');
    const workbench = await bindingWorkbench(context, await botIdOf(context, 'Chief'), 'chief', 'Chief');
    const created = await stack.provider.useTool('chief', 'update_board', { items: [{ title: 'Review notes' }] }) as { items: { key: number }[] };
    const key = created.items[0]!.key;
    const editor = async (tab: Page) => {
      const { row } = await openLedgerItem(tab, workbench, key);
      await row.getByRole('button', { name: 'Edit item' }).click();
      return row.locator('form');
    };
    const other = await context.newPage();
    const first = await editor(page), late = await editor(other);
    await late.getByLabel('Status').selectOption('done');
    await first.getByLabel('Status').selectOption('waiting');
    await first.getByRole('button', { name: 'Save item' }).click();
    await first.waitFor({ state: 'detached' });
    await late.getByRole('button', { name: 'Save item' }).click();
    await expect.poll(() => other.locator('.lab-board [role="alert"]').allTextContents()).toContainEqual(expect.stringContaining('Your edit was not saved'));
    expect(await stack.provider.useTool('chief', 'board', { item: key })).toMatchObject({ item: { version: 2, status: 'waiting', updatedBy: 'person' } });
  } finally { await context.close(); }
});

it('E17: owner and main session guard each other, while a legacy owner write still needs separate exclusion', async () => {
  const { context, page } = await openPage(browser, stack.sessionUrl('chief'));
  try {
    await teamOf(stack, context);
    await hasToolsOf(stack, 'chief');
    const botId = await botIdOf(context, 'Chief');
    const workbench = await bindingWorkbench(context, botId, 'chief', 'Chief');
    const write = (args: Record<string, unknown>) => stack.provider.useTool('chief', 'update_board', args);
    const created = await write({ items: [{ title: 'Review handoff' }] }) as { items: { key: number }[] };
    const key = created.items[0]!.key;
    const read = async () => await stack.provider.useTool('chief', 'board', { item: key }) as {
      item: { version: number; status: string }; ifCurrent: string; conditionalUpdate: string };
    const guard = async () => {
      const { item, conditionalUpdate, ifCurrent } = await read();
      expect(conditionalUpdate).toContain('conditional');
      expect(ifCurrent).toMatch(/^[0-9a-f]{64}$/);
      return { conditional: { key, version: item.version, ifCurrent, status: 'waiting' } };
    };
    const before = await guard();
    const { ledger, row } = await openLedgerItem(page, workbench, key);
    const edit = async (status: string) => {
      await row.getByRole('button', { name: 'Edit item' }).click();
      await row.getByLabel('Status').selectOption(status);
    };
    const save = () => row.getByRole('button', { name: 'Save item' }).click();
    await edit('working');
    await save();
    await row.locator('form').waitFor({ state: 'detached' });
    await expect(write(before)).rejects.toThrow('Board or item changed');
    expect(await read()).toMatchObject({ item: { version: 2, status: 'working', updatedBy: 'person' } });

    await edit('done');
    await write(await guard());
    await save();
    await ledger.getByRole('alert').filter({ hasText: 'Your edit was not saved' }).waitFor();
    expect(await read()).toMatchObject({ item: { version: 3, status: 'waiting', updatedBy: botId } });

    // A cached page can still send the previous wire shape. Keep the legacy behavior visible in rollout coverage.
    const { basePath } = await (await context.request.get(stack.origin + '/auth/status')).json() as { basePath: string };
    const legacy = await context.request.post(stack.origin + basePath + 'v1/remote/chains/action', { headers: { origin: stack.origin },
      data: { action: 'update_board', botId, items: [{ key, version: 2, status: 'done' }] } });
    expect(legacy.status()).toBe(200);
    expect(await legacy.json()).toMatchObject({ items: [{ key, version: 4, overwrote: [{ field: 'status', was: 'waiting', by: botId }] }] });
    expect(await read()).toMatchObject({ item: { version: 4, status: 'done', updatedBy: 'person' } });
  } finally { await context.close(); }
});
