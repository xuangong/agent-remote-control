// E31: a Host's environment note over the real Relay and Controller. A bot writes it with its tool, the person's page shows it with the bot as author, the person
// edits and restores an earlier version from the page, and the bot reads the person's text. A credential-shaped note is refused and changes nothing.
import type { Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { hasTools as hasToolsOf, team as teamOf } from './bot-team.js';
import { launchBrowser, openPage } from './browser.js';
import { openComputer, openSettings, showsText } from './page.js';

let stack: Stack, browser: Browser;
beforeAll(async () => {
  stack = await startStack({ teams: true, tools: true, sessions: { chief: { title: 'Chief', history: [{ role: 'user', text: 'Plan the release.' }, { role: 'assistant', text: 'Chief is ready.' }] } } });
  browser = await launchBrowser();
});
afterAll(async () => { await browser?.close(); await stack?.close(); });

it('E31: a bot writes the note, the page shows it with the bot as author, the person restores an earlier version, and the bot reads the restored text', async () => {
  const { context, page } = await openPage(browser, stack.sessionUrl('chief'));
  await teamOf(stack, context);
  await showsText(page, 'Chief is ready.');
  await hasToolsOf(stack, 'chief');
  const listed = async () => (await stack.provider.useTool('chief', 'list_hosts', {}) as { hosts: Array<{ id: string; note?: { text: string; truncated?: true } }> }).hosts.find(host => host.id === stack.hostId);
  expect((await listed())?.note).toBeUndefined();

  // The person writes the first version on the page; the bot adds what it learned.
  await openSettings(page, 'Computers');
  await openComputer(page, 'E2E Host');
  await showsText(page, 'No note yet.');
  await page.getByRole('button', { name: 'Add a note' }).click();
  await page.getByRole('textbox', { name: 'Environment note' }).fill('Front-end repos under ~/work, use Claude.');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await showsText(page, 'Front-end repos under ~/work, use Claude.');
  expect((await listed())?.note).toEqual({ text: 'Front-end repos under ~/work, use Claude.' });

  const saved = await stack.provider.useTool('chief', 'update_host_note', { host: stack.hostId, text: 'Front-end repos under ~/work, use Claude. Node here is v18, too old for X.', why: 'the build failed on node 18' });
  expect(saved).toMatchObject({ changed: true, note: { version: 2, by: { kind: 'bot', name: 'Chief' }, why: 'the build failed on node 18' } });
  const read = await stack.provider.useTool('chief', 'read_host', { host: stack.hostId });
  expect(read).toMatchObject({ id: stack.hostId, note: { text: expect.stringContaining('Node here is v18'), by: { kind: 'bot', name: 'Chief' } } });

  // A credential-shaped note, and one over the limit, are refused and change nothing.
  await expect(stack.provider.useTool('chief', 'update_host_note', { host: stack.hostId, text: 'api_key=' + 'k'.repeat(16), why: 'x' })).rejects.toThrow(/credential/);
  await expect(stack.provider.useTool('chief', 'update_host_note', { host: stack.hostId, text: 'x'.repeat(2001), why: 'x' })).rejects.toThrow();
  expect(((await stack.provider.useTool('chief', 'read_host', { host: stack.hostId })) as { note: { version: number } }).note.version).toBe(2);

  // The person sees the bot's edit after reading the computer again, with its reason, and restores the first version.
  await page.reload();
  await openSettings(page, 'Computers');
  await openComputer(page, 'E2E Host');
  await showsText(page, 'Node here is v18, too old for X.');
  await showsText(page, 'Last edited by Chief (bot)');
  await showsText(page, 'Reason: the build failed on node 18');
  await page.getByRole('button', { name: 'History', exact: true }).click();
  await showsText(page, 'Version 2');
  await page.getByRole('button', { name: 'Restore version 1' }).click();
  await showsText(page, 'Restored from version 1');
  await expect.poll(async () => ((await stack.provider.useTool('chief', 'read_host', { host: stack.hostId })) as { note: { text: string; version: number } }).note, { timeout: 15_000 })
    .toMatchObject({ text: 'Front-end repos under ~/work, use Claude.', version: 3 });
  expect((await listed())?.note?.text).toBe('Front-end repos under ~/work, use Claude.');
  await context.close();
});
