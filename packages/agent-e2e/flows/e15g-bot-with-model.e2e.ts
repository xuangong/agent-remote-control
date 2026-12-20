// E15g, a bot creates a bot with a model: the real Relay and Controller, with scripted sessions that take tools.
// Chief calls `create_bot` with a model. The Relay keeps the new bot's inbox valid (its seat carries no model) and hands the model to the
// Controller with the seat's creation, so the new bot's session is created with it, its inbox is saved, and it joins Chief's group.
// `E2E_BROWSER=webkit` runs it in WebKit.
import type { Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { hasTools, team } from './bot-team.js';
import { showsText } from './page.js';
import { launchBrowser, openPage } from './browser.js';

let stack: Stack; let browser: Browser;
beforeAll(async () => {
  stack = await startStack({ teams: true, tools: true,
    sessions: { chief: { title: 'Chief', history: [{ role: 'user', text: 'Plan the release.' }, { role: 'assistant', text: 'Chief is ready.' }] },
      tracker: { title: 'Tracker', history: [{ role: 'user', text: 'Track the build.' }, { role: 'assistant', text: 'Tracker is ready.' }] } } });
  browser = await launchBrowser();
});
afterAll(async () => { await browser?.close(); await stack?.close(); });

type Teams = { teams: Array<{ inbox?: { botId: string } }> };

it('E15g: a bot created with a model starts its session with that model, and its inbox is saved', async () => {
  const { context, page } = await openPage(browser, stack.origin + '/');
  await team(stack, context);
  await hasTools(stack, 'chief');
  const status = await (await context.request.get(stack.origin + '/auth/status')).json() as { basePath: string };
  const teams = async () => (await (await context.request.get(`${stack.origin}${status.basePath}v1/remote/teams`)).json()) as Teams;

  const created = await stack.provider.useTool('chief', 'create_bot', { name: 'Scribe', mission: 'Keep the release notes.', model: 'scripted/notes-model', message: 'Start the notes.' }) as { botId?: string; status?: string };
  expect(created).toMatchObject({ botId: expect.stringMatching(/^b_[0-9a-f]{32}$/), status: 'ready' });
  const scribeId = () => stack.provider.known().filter(id => id.includes('-new-')).find(id => stack.provider.given(id)?.instructions?.includes('Keep the release notes.'));
  await expect.poll(scribeId, { timeout: 20_000 }).toBeDefined();
  expect(stack.provider.createdModel(scribeId()!)).toBe('scripted/notes-model');
  await expect.poll(async () => (await teams()).teams.some(item => item.inbox?.botId === created.botId), { timeout: 20_000 }).toBe(true);
  // It is one of Chief's bots now, and reads its first message.
  await expect.poll(async () => ((await stack.provider.useTool('chief', 'list_bots', {})) as { bots: Array<{ name: string }> }).bots.map(bot => bot.name), { timeout: 20_000 }).toContain('Scribe');
  await expect.poll(() => stack.provider.session(scribeId()!)?.sent.some(text => text.includes('Start the notes.')), { timeout: 20_000 }).toBe(true);
  await stack.restartRelay();
  expect((await teams()).teams.filter(item => item.inbox?.botId === created.botId)).toHaveLength(1);
  await page.goto(stack.sessionUrl(scribeId()!));
  await showsText(page, 'Start the notes.');
  await context.close();
});
