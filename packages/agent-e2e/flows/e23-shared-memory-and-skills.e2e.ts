// E23, shared memory and skills: the real page, Relay and Controller, with scripted sessions that take tools. A bot keeps a fact about the person
// and the other bot is told of it by a note with its next input; the person sees it in Settings with the bot's name, edits it, and the bots are
// told again. A bot saves a skill; the person reads and edits it on the page, the other bot reads it with its tool (a stale update is refused),
// and the person deletes it on the page. `E2E_BROWSER=webkit` runs it in WebKit.
import type { Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { ChainView } from '@orchardworks/agent-remote-protocol';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { hasTools, team } from './bot-team.js';
import { launchBrowser, openPage } from './browser.js';

let stack: Stack; let browser: Browser;
beforeAll(async () => {
  stack = await startStack({ teams: true, tools: true,
    sessions: { chief: { title: 'Chief', history: [{ role: 'user', text: 'Plan the release.' }, { role: 'assistant', text: 'Chief is ready.' }] },
      tracker: { title: 'Tracker', history: [{ role: 'user', text: 'Track the build.' }, { role: 'assistant', text: 'Tracker is ready.' }] } } });
  browser = await launchBrowser();
});
afterAll(async () => { await browser?.close(); await stack?.close(); });

it('E23: a fact one bot keeps about the person reaches the other bot and Settings, and a skill one bot saves is read by the other, edited and deleted on the page', async () => {
  const { context, page } = await openPage(browser, stack.origin + '/?page=settings&group=assistants');
  const status = await (await context.request.get(stack.origin + '/auth/status')).json() as { basePath: string };
  const chains = `${stack.origin}${status.basePath}v1/remote/chains`;
  const library = async () => (await (await context.request.get(chains)).json() as ChainView).library!;
  const sent = (id: string) => (stack.provider.session(id)?.sent ?? []).join('\n');
  await team(stack, context);
  await hasTools(stack, 'chief');
  await hasTools(stack, 'tracker');

  // Chief keeps a fact about the person; Tracker is sent it with its standing instructions, and the page shows whose it is.
  await stack.provider.useTool('chief', 'remember_about_person', { text: 'Prefers short answers.', tier: 'profile' });
  expect((await library()).about).toEqual([]);
  expect(sent('tracker')).not.toContain('Prefers short answers.');
  await page.goto(stack.origin + '/?page=settings&group=assistants');
  await page.getByRole('button', { name: 'Share with all assistants' }).click();
  await expect.poll(async () => (await library()).about[0]?.text).toBe('Prefers short answers.');
  // A change of the lists is told by a note that rides with the bot's next input, here a message from Chief; it starts no turn of its own.
  await stack.provider.useTool('chief', 'message', { priority: 'urgent', to: 'Tracker', text: 'Hello.', operationId: 'e23-hello-1' });
  await expect.poll(() => sent('tracker'), { timeout: 20_000 }).toContain('Prefers short answers.');
  expect((await library()).about).toMatchObject([{ text: 'Prefers short answers.', by: 'Chief' }]);
  await page.goto(stack.origin + '/?page=settings&group=assistants');
  await expect.poll(() => page.getByText('Added by Chief').count(), { timeout: 15_000 }).toBeGreaterThan(0);

  // The person edits it on the page: both bots are sent the new text.
  const field = page.getByRole('textbox', { name: 'Fact' }).first();
  await field.fill('Prefers one-line answers.');
  await field.blur();
  await expect.poll(async () => (await library()).about[0]?.text, { timeout: 15_000 }).toBe('Prefers one-line answers.');
  await stack.provider.useTool('chief', 'message', { priority: 'urgent', to: 'Tracker', text: 'Hello again.', operationId: 'e23-hello-2' });
  await stack.provider.useTool('tracker', 'message', { priority: 'urgent', to: 'Chief', text: 'Hello back.', operationId: 'e23-hello-3' });
  await expect.poll(() => sent('tracker'), { timeout: 20_000 }).toContain('Prefers one-line answers.');
  await expect.poll(() => sent('chief'), { timeout: 20_000 }).toContain('Prefers one-line answers.');

  // Chief saves a skill; it is in force at once: Tracker reads it by name, and a stale update is refused with the current version.
  const skill = { name: 'release-notes', description: 'Write release notes.', body: '1. List the merged pull requests.\n2. Write one line each.' };
  expect(await stack.provider.useTool('chief', 'save_skill', skill)).toEqual({ name: 'release-notes', version: 1 });
  expect(await stack.provider.useTool('tracker', 'list_skills', { name: 'release-notes' })).toMatchObject({ skill: { body: skill.body, version: 1, by: 'Chief' } });
  await expect(stack.provider.useTool('tracker', 'save_skill', { ...skill, body: 'Other.' })).rejects.toThrow(/version 1/);
  expect(await stack.provider.useTool('tracker', 'save_skill', { ...skill, body: `${skill.body}\n3. Link them.`, base_version: 1 })).toEqual({ name: 'release-notes', version: 2 });

  // The person reads it on the page, edits it, and deletes it; the library is empty after.
  await page.goto(stack.origin + '/?page=settings&group=assistants');
  const row = page.locator('li[data-skill="release-notes"]');
  await expect.poll(() => row.count(), { timeout: 15_000 }).toBe(1);
  await expect.poll(() => row.innerText(), { timeout: 10_000 }).toContain('Version 2 · Tracker');
  await row.getByRole('button', { name: 'Open', exact: true }).click();
  await row.getByLabel('Steps').fill('Read the pull requests and write one line each.');
  await row.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(async () => (await library()).skills[0]?.version, { timeout: 10_000 }).toBe(3);
  expect((await library()).skills[0]).toMatchObject({ body: 'Read the pull requests and write one line each.', history: [{ version: 1, by: 'Chief' }, { version: 2, by: 'Tracker' }] });
  await row.getByRole('button', { name: 'Delete', exact: true }).click();
  await row.getByRole('button', { name: 'Delete release-notes for every bot', exact: true }).click();
  await expect.poll(async () => (await library()).skills, { timeout: 10_000 }).toEqual([]);
  await expect(stack.provider.useTool('chief', 'list_skills', { name: 'release-notes' })).rejects.toThrow(/No skill/);
  await context.close();
});
