// E26, a bot's self-review: the real page, Relay and Controller, with scripted sessions that take tools and declare read-only sessions. After the person
// talked to Chief, its review routine exists; the person starts one (Test, which ignores the schedule). The review is a read-only sub-session that reads
// the conversation, writes a memory fact and a fact about the person with a verbatim quote (a made-up quote is refused), and ends silently: Chief is sent
// no result. Chief hears of the changes with its next input, by a note and not by its whole standing text. Settings shows the fact as added on review, the
// person undoes a write, and turns reflection off on the page. `E2E_BROWSER=webkit` runs it in WebKit.
import type { Browser, Page } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { ChainView } from '@orchardworks/agent-remote-protocol';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { hasTools, inputs, team } from './bot-team.js';
import { launchBrowser, openPage } from './browser.js';

const REVIEW = /Review the recent conversation/;
let stack: Stack; let browser: Browser;
beforeAll(async () => {
  // The review's own turn is slow, so the flow calls its tools while it runs.
  stack = await startStack({ teams: true, tools: true, readOnly: true,
    turns: text => REVIEW.test(text) ? [{ tool: 'Bash', input: 'wait', output: 'ok', ms: 25_000 }, { reply: 'Saved what is worth keeping.' }]
      : text.includes('I live in Berlin') ? [{ reply: 'Noted.' }] : undefined,
    sessions: { chief: { title: 'Chief', history: [{ role: 'user', text: 'Plan the release.' }, { role: 'assistant', text: 'Chief is ready.' }] },
      tracker: { title: 'Tracker', history: [{ role: 'user', text: 'Track the build.' }, { role: 'assistant', text: 'Tracker is ready.' }] } } });
  browser = await launchBrowser();
});
afterAll(async () => { await browser?.close(); await stack?.close(); });

async function says(page: Page, text: string): Promise<void> {
  const composer = page.locator('[data-testid="prompt-input"][data-placeholder^="Message Chief"]');
  await composer.click();
  await page.keyboard.type(text);
  await page.waitForFunction(text => document.querySelector('[data-testid="prompt-input"]')?.textContent?.includes(text) === true && document.querySelector<HTMLButtonElement>('[data-testid="prompt-submit"]')?.disabled === false, text);
  await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  await page.keyboard.press('Enter');
}

it('E26: a review reads the conversation read-only, saves attributed facts with a verified quote, ends silently, is undone and is switched off from the page', async () => {
  const { context, page } = await openPage(browser, stack.sessionUrl('chief'));
  const status = await (await context.request.get(stack.origin + '/auth/status')).json() as { basePath: string };
  const chains = `${stack.origin}${status.basePath}v1/remote/chains`;
  const view = async () => await (await context.request.get(chains)).json() as ChainView;
  const act = async (action: unknown) => { const response = await context.request.post(`${chains}/action`, { headers: { origin: stack.origin }, data: action }); if (!response.ok()) throw new Error(`${response.status()} ${await response.text()}`); return response.json(); };
  await team(stack, context);
  await hasTools(stack, 'chief');
  // A bot with a mission has its standing instructions and so an inbox, where a review counts the person's turns.
  await act({ action: 'about_set', about: [{ text: 'Name: Xian.' }] });
  await expect.poll(() => inputs(stack, 'chief').some(input => input.kind === 'standing'), { timeout: 20_000 }).toBe(true);

  // The person talks to Chief: the turn counts, and the review routine is there for the bot.
  await says(page, 'I live in Berlin, please keep it short.');
  await expect.poll(() => stack.provider.session('chief')!.sent.some(text => text.includes('I live in Berlin')), { timeout: 20_000 }).toBe(true);
  const botId = async () => Object.keys((await view()).routines ?? {})[0]!;
  await expect.poll(async () => Object.values((await view()).routines ?? {}).flat().some(routine => routine.review), { timeout: 30_000 }).toBe(true);
  const id = await botId();
  expect(((await view()).routines![id] ?? []).find(routine => routine.review)).toMatchObject({ name: 'review', by: 'system', schedule: { kind: 'quiet', minutes: 10 } });
  const chiefBefore = stack.provider.session('chief')!.sent.length;

  // The person starts a review: a read-only sub-session that is given the prompt and the tools of a review, and no others.
  await act({ action: 'routine_test', botId: id, name: 'review' });
  const reviewer = () => stack.provider.known().filter(name => name.includes('-new-')).find(name => stack.provider.session(name)?.sent.some(text => REVIEW.test(text)));
  await expect.poll(reviewer, { timeout: 30_000 }).toBeDefined();
  await expect.poll(() => stack.provider.given(reviewer()!)?.tools.map(tool => tool.name).sort(), { timeout: 20_000 }).toEqual(['communicate_update', 'list_skills', 'read_main_session', 'record_review']);

  // It reads Chief's conversation; a quote the person never wrote is refused, the one they wrote is saved with the bot's name, on review.
  const read = await stack.provider.useTool(reviewer()!, 'read_main_session', {}) as { entries: unknown[] };
  expect(JSON.stringify(read.entries)).toContain('I live in Berlin');
  const saved = await stack.provider.useTool(reviewer()!, 'record_review', {
    memory: [{ text: 'The person lives in Berlin and wants short answers.' }],
    about: [{ text: 'Lives in Berlin.', quote: 'I live in Berlin' }, { text: 'Is an administrator.', quote: 'I am the administrator' }] }) as { saved: number; rejected: Array<{ reason: string }> };
  expect(saved.saved).toBe(2);
  expect(saved.rejected).toMatchObject([{ reason: expect.stringContaining('quote') }]);
  const after = await view();
  expect(after.library!.about.find(fact => fact.text === 'Lives in Berlin.')).toMatchObject({ by: 'Chief', via: 'review' });
  expect(after.reviews![id]).toMatchObject([{ kind: 'memory', op: 'add' }, { kind: 'about', op: 'add' }]);
  await expect.poll(async () => ((await view()).routines![id] ?? []).find(routine => routine.review)!.runs.at(-1), { timeout: 40_000 }).toMatchObject({ state: 'done', reason: 'saved 2, rejected 1' });

  // The review ended silently: Chief was sent no result of it and no turn of its own started.
  expect(inputs(stack, 'chief').filter(input => input.kind === 'done' || input.kind === 'cancelled')).toEqual([]);
  expect(stack.provider.session('chief')!.sent.length).toBe(chiefBefore);
  // With its next input from the Relay, Tracker's message, Chief is told what changed by a note, and not by its whole standing text.
  await stack.provider.useTool('tracker', 'message', { to: 'Chief', text: 'Build is green.', operationId: 'review-note-1' });
  await expect.poll(() => inputs(stack, 'chief').filter(input => input.kind === 'standing' && input.update).length, { timeout: 30_000 }).toBe(1);
  const standing = inputs(stack, 'chief').filter(input => input.kind === 'standing');
  expect(standing.at(-1)).toMatchObject({ update: true, body: expect.stringContaining('on review · Lives in Berlin.') });
  expect(standing.filter(input => !input.update)).toHaveLength(1);

  // The page shows the fact as added on review; the person undoes the write, and an undo of something changed since says so.
  await page.goto(stack.origin + '/?page=settings&group=assistants');
  await expect.poll(() => page.getByText('Added by Chief, on review').count(), { timeout: 15_000 }).toBeGreaterThan(0);
  const aboutEntry = (await view()).reviews![id]!.findIndex(entry => entry.kind === 'about');
  expect(await act({ action: 'review_undo', botId: id, entry: aboutEntry })).toEqual({ undone: true });
  expect((await view()).library!.about.map(fact => fact.text)).toEqual(['Name: Xian.']);
  expect(await act({ action: 'review_undo', botId: id, entry: aboutEntry })).toEqual({ undone: false });

  // The person turns reflection off on the page.
  const row = page.locator('.lab-setting-row', { hasText: 'Self-review of assistants' });
  await expect.poll(() => row.count(), { timeout: 15_000 }).toBe(1);
  await row.getByRole('switch', { name: 'Self-review of assistants' }).click();
  await expect.poll(async () => (await view()).unattended?.settings.reflection, { timeout: 10_000 }).toBe(false);
  await context.close();
}, 240_000);
