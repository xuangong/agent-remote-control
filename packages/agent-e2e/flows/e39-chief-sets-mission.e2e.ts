// E39, a chief sets its staff bot's mission: the real Relay and Controller, with scripted sessions that take tools and input inside a running turn.
// Chief recruits Scribe, whose first turn keeps running; Chief's `update_mission` reaches the Relay, which keeps the version on Scribe's inbox and
// queues the standing text as steer input. The Controller gives it to Scribe's session while that turn still runs, and Scribe's next step shows it.
// `E2E_BROWSER=webkit` runs it in WebKit.
import type { Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { hasTools, team } from './bot-team.js';
import { launchBrowser, openPage } from './browser.js';
import { assistantDetails, detailsTab, showsText } from './page.js';

let stack: Stack; let browser: Browser;
beforeAll(async () => {
  stack = await startStack({ teams: true, tools: true, steer: true, turns: text => text.includes('Start the notes.') ? [{ reply: 'Starting the notes.' }, { awaitSteer: true }] : undefined,
    sessions: { chief: { title: 'Chief', history: [{ role: 'user', text: 'Plan the release.' }, { role: 'assistant', text: 'Chief is ready.' }] },
      tracker: { title: 'Tracker', history: [{ role: 'user', text: 'Track the build.' }, { role: 'assistant', text: 'Tracker is ready.' }] } } });
  browser = await launchBrowser();
});
afterAll(async () => { await browser?.close(); await stack?.close(); });

type Teams = { teams: Array<{ inbox?: { botId: string; missions?: Array<{ by: string; why?: string; mission?: string }> } }> };

it('E39: a mission its chief sets joins the staff bot\'s running turn, and the Relay keeps the version on its inbox', async () => {
  const { context, page } = await openPage(browser, stack.origin + '/');
  await team(stack, context);
  await hasTools(stack, 'chief');
  const status = await (await context.request.get(stack.origin + '/auth/status')).json() as { basePath: string };
  const teams = async () => (await (await context.request.get(`${stack.origin}${status.basePath}v1/remote/teams`)).json()) as Teams;

  expect(await stack.provider.useTool('chief', 'create_bot', { name: 'Scribe', mission: 'Keep the release notes.', message: 'Start the notes.' })).toMatchObject({ status: 'ready' });
  const scribeId = () => stack.provider.known().filter(id => id.includes('-new-')).find(id => stack.provider.given(id)?.instructions?.includes('Keep the release notes.'));
  await expect.poll(scribeId, { timeout: 20_000 }).toBeDefined();
  const scribe = scribeId()!;
  // Its first turn started and keeps running: it waits for input.
  await expect.poll(() => stack.provider.session(scribe)?.sent.some(text => text.includes('Start the notes.')), { timeout: 20_000 }).toBe(true);
  await expect.poll(() => stack.provider.session(scribe)?.isRunning(), { timeout: 20_000 }).toBe(true);

  const mission = 'Keep the release notes short, and name every breaking change first.';
  expect(await stack.provider.useTool('chief', 'update_mission', { bot: 'Scribe', mission, why: 'Readers skim the notes.' })).toMatchObject({ bot: 'Scribe', mission });

  // The standing text reaches the session as input that joined its running turn, not one that started another; the turn's next step shows it.
  await expect.poll(() => stack.provider.session(scribe)?.joined.find(text => text.includes(mission)), { timeout: 20_000 }).toBeDefined();
  const received = stack.provider.session(scribe)!.joined.find(text => text.includes(mission))!;
  expect(received).toContain('Your standing instructions');
  expect(received).toContain('set by Chief');
  expect(received).toContain('Readers skim the notes.');
  expect(stack.provider.session(scribe)!.sent.filter(text => text.includes('Start the notes.'))).toHaveLength(1);
  await expect.poll(() => stack.provider.history(scribe).some(row => row.role === 'assistant' && row.text.startsWith('Following: ') && row.text.includes(mission)), { timeout: 20_000 }).toBe(true);
  await expect.poll(() => stack.provider.session(scribe)?.isRunning(), { timeout: 20_000 }).toBe(false);

  // The Teams the page reads keep the version on Scribe's inbox.
  await expect.poll(async () => (await teams()).teams.find(item => item.inbox?.missions?.length)?.inbox?.missions, { timeout: 20_000 })
    .toEqual([expect.objectContaining({ by: 'Chief', why: 'Readers skim the notes.', mission })]);

  // The page shows the version in Scribe's details, on the Setup tab under Mission.
  await page.goto(stack.origin + '/?mode=bot');
  await showsText(page, 'Scribe');
  await page.locator('.lab-assistant-roster, body').first().getByText('Scribe', { exact: true }).first().click();
  const title = page.locator('.lab-bot-conversation:visible button.lab-assistant-title').first();
  await title.waitFor({ timeout: 20_000 });
  if (await title.getAttribute('aria-expanded') !== 'true') await title.click();
  await detailsTab(page, 'Setup');
  const version = assistantDetails(page).locator('li.lab-mission-version').first();
  await version.waitFor({ timeout: 20_000 });
  await expect.poll(() => version.innerText()).toContain('Chief');
  expect(await version.innerText()).toContain('Readers skim the notes.');
  await context.close();
});
