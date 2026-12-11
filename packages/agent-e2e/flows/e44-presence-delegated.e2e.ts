// E44, a bot whose own runtime sleeps while its sub-session works (`bot-presence.md` P16, P19), through the real page, Relay and Controller with a scripted provider.
// In its own turn Chief starts a sub-session that works a slow turn: Chief's dot wears the halo of that work within seconds of that turn ending. The owner then lets Chief sleep while the sub-session
// works: Chief stays online with that work, never dormant, on the Relay's record and on the page's dot. Within seconds of the sub-session's turn ending Chief is
// dormant again, without its halo, until its result wakes it.
// The flow prints both delays.
// Desktop viewport; `E2E_BROWSER=webkit` runs it in WebKit.
import type { Browser, BrowserContext, Page } from '@playwright/test';
import type { PresenceRecord, PresenceState } from '@orchardworks/agent-remote-protocol';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { hasTools, team } from './bot-team.js';
import { launchBrowser, openPage } from './browser.js';
import { showsText } from './page.js';

/** How long the sub-session's turn works: long enough to read Chief's presence while it runs. */
const SLOW_TURN_MS = 30_000;
/** The most a presence may lag a real change: the Controller's state report (2 s), the Relay's refresh and the page's push, with room for a loaded machine. */
const PROMPT_MS = 8_000;
/** How long Chief's runtime must stay closed after a release before the flow counts it released. */
const RELEASE_SETTLED_MS = 3_000;
/** How long opening Chief takes at the end, so it reads dormant between its sub-session's end and its result waking it. */
const WAKE_DELAY_MS = 15_000;
let stack: Stack; let browser: Browser;
beforeAll(async () => {
  stack = await startStack({ teams: true, tools: true,
    turns: text => text.includes('Work slowly.') ? [{ tool: 'Bash', input: 'npm run build', output: 'built', ms: SLOW_TURN_MS }, { reply: 'Done slowly.' }]
      : text.includes('Start the build.') ? [{ tool: 'create_sub_session', input: 'Build', output: 'started', ms: 3_000 }, { reply: 'The build runs in a sub-session.' }] : undefined,
    sessions: {
      chief: { title: 'Chief', history: [{ role: 'user', text: 'Plan the release.' }, { role: 'assistant', text: 'Chief is ready.' }] },
      tracker: { title: 'Tracker', history: [{ role: 'user', text: 'Track the build.' }, { role: 'assistant', text: 'Tracker is ready.' }] },
    } });
  browser = await launchBrowser();
});
afterAll(async () => { await browser?.close(); await stack?.close(); });

async function basePath(context: BrowserContext): Promise<string> {
  return stack.origin + ((await (await context.request.get(stack.origin + '/auth/status')).json()) as { basePath: string }).basePath;
}
async function botId(context: BrowserContext, name: string): Promise<string> {
  const { groups } = await (await context.request.get(await basePath(context) + 'v1/windows')).json() as { groups: Array<{ bots?: { members: Record<string, { botId?: string; name?: string }> } }> };
  return groups.flatMap(group => Object.values(group.bots?.members ?? {})).find(member => member.name === name)!.botId!;
}
async function presence(context: BrowserContext, id: string): Promise<PresenceRecord> {
  const response = await context.request.get(`${await basePath(context)}v1/remote/bots/${id}/presence`);
  expect(response.status()).toBe(200);
  return await response.json() as PresenceRecord;
}
const stateOf = async (context: BrowserContext, id: string) => (await presence(context, id)).current?.state ?? 'unknown';
const dot = (page: Page, name: string) => page.locator('.lab-bot-row:visible', { hasText: name }).first().locator('.orchard-presence-dot');
/** Waits until both the Relay's record and the page's dot show the state, and answers how long that took. */
async function settlesOn(context: BrowserContext, page: Page, id: string, name: string, state: PresenceState, timeout: number): Promise<number> {
  const started = Date.now();
  await expect.poll(async () => `${await stateOf(context, id)}|${await dot(page, name).getAttribute('data-presence')}`, { timeout, interval: 100 }).toBe(`${state}|${state}`);
  return Date.now() - started;
}

it('E44: a bot whose runtime sleeps is online with its sub-session\'s work while that works, within seconds, and dormant again within seconds of its end', async () => {
  const { context, page } = await openPage(browser, stack.origin + '/?mode=bot', { viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
  await team(stack, context);
  await page.goto(stack.origin + '/?mode=bot', { waitUntil: 'domcontentloaded' });
  const chief = await botId(context, 'Chief');

  // The page opens Chief, which gets its tools.
  await page.locator('.lab-bot-row:visible', { hasText: 'Chief' }).first().click();
  await showsText(page, 'Chief is ready.');
  await hasTools(stack, 'chief');
  await settlesOn(context, page, chief, 'Chief', 'online', 20_000);

  // In a turn of its own Chief starts a sub-session that works a slow turn (the flow calls the tool in the model's place): within seconds of Chief's turn ending,
  // its dot wears the halo of the work going on for it.
  await page.locator('.lab-bot-conversation [data-testid="prompt-input"]').first().click();
  await page.keyboard.type('Start the build.');
  await page.locator('.lab-bot-conversation [data-testid="prompt-submit"]').first().click();
  await settlesOn(context, page, chief, 'Chief', 'working', 10_000);
  await stack.provider.useTool('chief', 'create_sub_session', { name: 'Build', prompt: 'Work slowly.' });
  await showsText(page, 'The build runs in a sub-session.', 20_000);
  const turnEnded = Date.now();
  await expect.poll(() => dot(page, 'Chief').getAttribute('data-halo'), { timeout: PROMPT_MS, interval: 100 }).toBe('');
  const startDelay = Date.now() - turnEnded;
  expect(await dot(page, 'Chief').getAttribute('aria-label')).toContain('1 sub-session working');
  await page.locator('.lab-bot-row:visible', { hasText: 'Tracker' }).first().click();

  // The owner lets Chief sleep while its sub-session works: Chief stays online with that work, on the Relay and on the page, never dormant.
  // Right after a sub-session starts, its acknowledgement may still open Chief once more, and an open already under way when the owner releases Chief
  // makes it resident again after the release: the owner asks again until Chief's runtime has stayed closed for a few seconds.
  let closedSince: number | undefined;
  await expect.poll(async () => {
    const record = await presence(context, chief);
    if (record.actions.includes('release')) {
      closedSince = undefined;
      const release = await context.request.post(`${await basePath(context)}v1/remote/bots/${chief}/presence/actions`, { headers: { origin: stack.origin }, data: { action: 'release' } });
      expect(release.status(), await release.text()).toBe(200);
      return 'released just now';
    }
    if (record.actions.join() !== 'prepare') { closedSince = undefined; return record.actions.join(); }
    closedSince ??= Date.now();
    return Date.now() - closedSince >= RELEASE_SETTLED_MS ? 'stays closed' : 'closed';
  }, { timeout: 30_000, interval: 250 }).toBe('stays closed');
  const released = Date.now();
  const sampled: string[] = [];
  for (let i = 0; i < 4; i++) { sampled.push(`${await stateOf(context, chief)}|${await dot(page, 'Chief').getAttribute('data-presence')}|${await dot(page, 'Chief').getAttribute('data-halo')}`); await page.waitForTimeout(1_000); }
  expect(sampled).toEqual(Array(4).fill('online|online|'));

  // The sub-session's turn ends: within seconds no work goes on for Chief, so it is dormant again, on the Relay and on the page, without its halo. Then its
  // result wakes it. Opening Chief is made slow here so the moment between the two lasts long enough to read.
  stack.provider.slowResume(WAKE_DELAY_MS);
  const worker = stack.provider.known().filter(id => id.includes('-new-')).at(-1)!;
  // The last moment the turn was seen still running: a transition up to then happened while the sub-session worked.
  let stillWorking = Date.now();
  await expect.poll(() => {
    const checked = Date.now();
    const done = stack.provider.history(worker).some(entry => entry.role === 'assistant' && entry.text.includes('Done slowly.'));
    if (!done) stillWorking = checked;
    return done;
  }, { timeout: SLOW_TURN_MS + 20_000, interval: 100 }).toBe(true);
  const ended = Date.now();
  const endDelay = await settlesOn(context, page, chief, 'Chief', 'dormant', PROMPT_MS);
  expect(await dot(page, 'Chief').getAttribute('data-halo')).toBeNull();
  expect(await dot(page, 'Chief').getAttribute('aria-label')).not.toContain('sub-session');
  // From the release until the sub-session's turn was last seen running Chief never read as dormant: the release while its sub-session worked changed nothing.
  const history = (await presence(context, chief)).history;
  expect(history.filter(step => step.at >= released && step.at <= stillWorking && step.to === 'dormant')).toEqual([]);
  expect(history[0]).toMatchObject({ from: 'online', to: 'dormant' });
  // Its result then wakes Chief to take it.
  stack.provider.slowResume(0);
  await expect.poll(async () => ['online', 'working'].includes(await stateOf(context, chief)), { timeout: WAKE_DELAY_MS + 20_000, interval: 100 }).toBe(true);
  process.stderr.write(`E44 presence delays: sub-session known after its bot's turn → halo ${startDelay} ms; its turn ended → dormant ${endDelay} ms\n`);
  await context.close();
}, 150_000);
