// E15c, one approval per chain and folder, for every kind of tool (bots plan 9d): the real page, Relay and Controller, with scripted sessions that ask for an
// approval. The person allows a tool for a chain in a folder once; a bot of the same chain asking for any tool in that folder is answered at once, another
// chain is asked about, and the audit lists what was allowed and takes it back.
import type { Browser, Page } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { hasTools as hasToolsOf, team as teamOf } from './bot-team.js';
import { launchBrowser, openPage } from './browser.js';
import { auditChains, holdsText, lacksText, showsText } from './page.js';

let stack: Stack; let browser: Browser;
beforeAll(async () => {
  stack = await startStack({ teams: true, tools: true,
    turns: text => text.includes('Run the chief check.') ? [{ approval: 'Run the check', command: 'npm run check' }, { reply: 'Chief check passed.' }]
      : text.includes('Run the second tracker check.') ? [{ approval: 'Run the check', command: 'npm run check' }, { reply: 'Second tracker check passed.' }]
      : text.includes('Run two checks.') ? [{ approval: 'Run the first check', command: 'npm run first' }, { tool: 'Bash', input: 'npm run build', output: 'built', ms: 8000 }, { approval: 'Run the second check', command: 'npm run second' }, { reply: 'Both checks passed.' }]
      : text.includes('Run the tracker check.') ? [{ approval: 'Edit the changelog', command: 'npm run check', toolName: 'Edit' }, { reply: 'Tracker check passed.' }] : undefined,
    sessions: {
      chief: { title: 'Chief', history: [{ role: 'user', text: 'Plan the release.' }, { role: 'assistant', text: 'Chief is ready.' }] },
      tracker: { title: 'Tracker', history: [{ role: 'user', text: 'Track the build.' }, { role: 'assistant', text: 'Tracker is ready.' }] },
    } });
  browser = await launchBrowser();
});
afterAll(async () => { await browser?.close(); await stack?.close(); });

async function typeInto(page: Page, bot: string, text: string): Promise<void> {
  const composer = page.locator(`[data-testid="prompt-input"][data-placeholder^="Message ${bot}"]`);
  await composer.click();
  await page.keyboard.type(text);
  await page.waitForFunction(({ bot, text }) => {
    const input = document.querySelector(`[data-testid="prompt-input"][data-placeholder^="Message ${bot}"]`);
    const send = input?.closest('.agent-composer')?.querySelector<HTMLButtonElement>('[data-testid="prompt-submit"]');
    return input?.textContent?.includes(text) === true && send?.disabled === false;
  }, { bot, text });
  await page.keyboard.press('Enter');
}

it('E15c: allowing a tool for the chain in this folder answers any tool of another bot of the chain in that folder, not another chain\'s, and the audit takes it back', async () => {
  const { context, page } = await openPage(browser, stack.sessionUrl('chief'));
  await teamOf(stack, context);
  await page.locator('[data-testid="prompt-input"][data-placeholder^="Message Tracker"]').waitFor();
  await hasToolsOf(stack, 'chief'); await hasToolsOf(stack, 'tracker');
  const cards = page.locator('.agent-tool-approval');

  // Chief asks; the person allows it for this chain in this folder.
  await typeInto(page, 'Chief', 'Run the chief check.');
  await cards.first().waitFor({ timeout: 20_000 });
  await cards.first().getByRole('button', { name: 'Allow for this chain in this folder', exact: true }).click();
  await showsText(page, 'Chief check passed.');

  // Chief hands Tracker work in the same chain; Tracker asks for another kind of tool in the same folder and is answered without the person.
  await stack.provider.useTool('chief', 'message', { priority: 'urgent', to: 'Tracker', text: 'Run the tracker check.' });
  await holdsText(page, 'Tracker check passed.');
  expect(await cards.count()).toBe(0);

  // The person's own input to Tracker is another chain: its approval waits for the person.
  await typeInto(page, 'Tracker', 'Run the second tracker check.');
  await cards.first().waitFor({ timeout: 20_000 });
  expect(await page.evaluate(() => document.body.textContent?.includes('Second tracker check passed.'))).toBe(false);
  expect(await cards.first().getByRole('button', { name: 'Allow for this chain in this folder', exact: true }).count()).toBe(1);
  await cards.first().getByRole('button', { name: 'Allow', exact: true }).click();
  await holdsText(page, 'Second tracker check passed.');

  // The audit lists what was allowed, how many times it applied, and revokes it.
  await page.goto(stack.origin + '/?page=settings&group=assistants');
  await auditChains(page).first().waitFor({ timeout: 20_000 });
  const approvals = page.getByRole('list', { name: 'Allowed for this chain', exact: true });
  await expect.poll(() => approvals.count(), { timeout: 20_000 }).toBe(1);
  expect(await approvals.innerText()).toContain('Any tool in');
  expect(await approvals.innerText()).toContain('applied 1 time');
  await approvals.getByRole('button', { name: 'Ask me again', exact: true }).click();
  await expect.poll(() => approvals.count(), { timeout: 20_000 }).toBe(0);
  await context.close();
});

it('E15c: a choice for the chain that the Relay refuses says on the card why and that nothing happened, shows no toast, and the card stays answerable', async () => {
  const { context, page } = await openPage(browser, stack.sessionUrl('chief'));
  await teamOf(stack, context);
  await page.locator('[data-testid="prompt-input"][data-placeholder^="Message Tracker"]').waitFor();
  await hasToolsOf(stack, 'chief');
  const cards = page.locator('.agent-tool-approval');

  // The person starts the turn directly and allows the first approval for the chain: that records the turn's chain on the Relay.
  await typeInto(page, 'Chief', 'Run two checks.');
  await cards.first().waitFor({ timeout: 20_000 });
  await cards.first().getByRole('button', { name: 'Allow for this chain in this folder', exact: true }).click();

  // The person stops that chain from the audit, so a standing allowance for it could never apply.
  const audit = await context.newPage();
  await audit.goto(stack.origin + '/?page=settings&group=assistants');
  const chain = auditChains(audit).filter({ hasText: 'Chief' }).first();
  await chain.waitFor({ timeout: 20_000 });
  await chain.getByRole('button', { name: 'Stop', exact: true }).first().click();
  await expect.poll(() => auditChains(audit).filter({ hasText: 'Stopped' }).count(), { timeout: 20_000 }).toBeGreaterThan(0);
  await audit.close();
  await page.bringToFront();
  await cards.first().waitFor({ timeout: 30_000 });

  await cards.first().getByRole('button', { name: 'Allow for this chain in this folder', exact: true }).click();
  const note = cards.first().getByRole('alert');
  await note.waitFor({ timeout: 20_000 });
  expect(await note.innerText()).toBe('You stopped this chain, so the choice would not apply. Nothing changed; you can choose again.');
  expect(await page.locator('.lab-toast-region').innerText()).not.toContain('rejected');
  for (const name of ['Allow', 'Allow for this chain in this folder', 'Not now']) expect(await cards.first().getByRole('button', { name, exact: true }).isEnabled()).toBe(true);

  // Allowing once still reaches the session, and the turn ends.
  await cards.first().getByRole('button', { name: 'Allow', exact: true }).click();
  await holdsText(page, 'Both checks passed.');
  await lacksText(page, 'You stopped this chain');
  await context.close();
});
