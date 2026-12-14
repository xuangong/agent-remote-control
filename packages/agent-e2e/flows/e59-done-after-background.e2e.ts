// E59, done only when the background work is (`conversation-column.md` V28, bot-presence P21, item 110): the real page, Relay and Controller with a
// scripted provider whose sessions end their turns with a background command still running, as Claude Code's background commands do, and the push
// service simulator in place of the browsers' push services. Chief starts a sub-session whose turn ends with its probe running: the work session's row
// under Chief says "In the background", never "Done", until the probe ends. Tracker's turn ends with its deploy watch running while no page runs:
// no "finished" push goes out, and its row says "Running in the background"; when the watch ends, its row is quiet again and exactly one "finished"
// push goes out. At a desktop and a phone viewport; `E2E_BROWSER=webkit` runs both in WebKit.
import type { Browser, Page } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startStack, type ScriptedStep, type Stack } from '@orchardworks/agent-e2e/stack';
import { startPushService, type PushService } from '@orchardworks/agent-remote-fixtures/push-service';
import { hasTools, inputs, team } from './bot-team.js';
import { launchBrowser, openPage, openPageIn, type PageOptions } from './browser.js';
import { goTo, openSettings, showsText } from './page.js';
import { modelBrowserPush } from './push-device.js';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

// Push needs the service worker, so it is not blocked as other flows block it.
const variants: Array<[string, PageOptions]> = [
  ['desktop 1280x800', { viewport: { width: 1280, height: 800 } }],
  ['phone 390x844', { viewport: { width: 390, height: 844 }, mobile: true }],
];
const PROBE = 'Probe the flaky test.', WATCH = 'Watch the deploy.';
/** Each turn ends with a background command still running; Tracker's works a while first, so the app has ended before its turn does. */
const turns = (text: string): ScriptedStep[] | undefined => text.includes(PROBE) ? [{ backgroundTask: { id: 'probe', title: 'npx playwright test board-open --repeat-each 30' } }, { reply: 'The probe runs in the background.' }]
  : text === WATCH ? [{ tool: 'Bash', input: 'deploy --staging', output: 'Deployed', ms: 4_000 }, { backgroundTask: { id: 'deploy', title: 'tail -f deploy.log', kind: 'monitor' } }, { reply: 'Watching the deploy log.' }]
  : undefined;

/** The background-work line of the conversation on screen (V22). */
const line = (page: Page) => page.locator('.lab-bot-conversation:visible .agent-background-line');
const botRow = (page: Page, name: string) => page.locator('.lab-bot-row:visible', { hasText: name }).first();
/** Back to the list on a phone, where no chat is shown; the desktop list is always beside the chat. */
async function showList(page: Page, phone: boolean): Promise<void> {
  if (phone) await goTo(page, 'Chats');
  await botRow(page, 'Chief').waitFor({ timeout: 20_000 });
}

describe.each(variants)('E59 at %s', (_name, view) => {
  let stack: Stack; let push: PushService;
  beforeAll(async () => {
    push = await startPushService();
    stack = await startStack({ teams: true, tools: true, background: true, pushServices: [push.origin], turns, sessions: {
      chief: { title: 'Chief', history: [{ role: 'user', text: 'Plan the release.' }, { role: 'assistant', text: 'Chief is ready.' }] },
      tracker: { title: 'Tracker', history: [{ role: 'user', text: 'Track the build.' }, { role: 'assistant', text: 'Tracker is ready.' }] },
    } });
  });
  afterAll(async () => { await stack?.close(); await push?.close(); });

  it('E59: a turn that ends with background work running reads "In the background" and sends no finished push; the last task ending makes it done and sends one', async () => {
    const phone = view.mobile === true;
    // The device that takes the pushes is a desktop browser in either case: a phone's browser takes them only in the app added to its home screen,
    // which a test browser cannot be. The phone is the device the person then reads the rows on.
    const first = await openPage(browser, stack.sessionUrl('chief'), { viewport: { width: 1280, height: 800 } });
    let { context, page } = first;
    try {
      await team(stack, context);
      await hasTools(stack, 'chief');
      // This device takes push reminders, as E14b sets them up.
      const status = await (await context.request.get(`${stack.origin}/auth/status`)).json() as { basePath: string };
      const relay = await (await context.request.get(`${stack.origin}${status.basePath}v1/push-subscriptions`)).json() as { publicKey: string };
      const subscription = await push.subscribe({ applicationServerKey: relay.publicKey });
      await modelBrowserPush(page, subscription);
      await page.goto(stack.origin + '/?mode=bot', { waitUntil: 'domcontentloaded' });
      await openSettings(page, 'Assistants');
      const notify = page.getByRole('switch', { name: 'Notify me on this device', exact: true });
      await notify.click();
      await expect.poll(() => notify.getAttribute('aria-checked'), { timeout: 10_000 }).toBe('true');
      await goTo(page, 'Chats');

      // Tracker is asked to watch the deploy, and the app is closed while its turn runs: no page shows it when the turn ends.
      await botRow(page, 'Tracker').click();
      await showsText(page, 'Tracker is ready.');
      await page.locator('.lab-bot-conversation:visible [data-testid="prompt-input"]').click();
      await page.keyboard.type(WATCH);
      await page.locator('.lab-bot-conversation:visible [data-testid="prompt-submit"]').click();
      await expect.poll(() => stack.provider.session('tracker')?.sent ?? [], { timeout: 20_000 }).toContain(WATCH);
      await context.close();
      // Its turn ended with the watch running: no finished push goes out.
      await expect.poll(() => stack.provider.history('tracker').map(row => row.text), { timeout: 20_000 }).toContain('Watching the deploy log.');
      await new Promise(resolve => setTimeout(resolve, 2_000));
      expect(push.received()).toEqual([]);

      // The person opens the app on the device of this run, at Chief.
      // A new context of its own, keeping the account's group (`openPage` would reset its Windows).
      context = await browser.newContext({ viewport: view.viewport!, ...(phone ? { isMobile: true, hasTouch: true } : {}) });
      ({ page } = await openPageIn(context, stack.origin + '/?mode=bot', view));
      await botRow(page, 'Chief').click();
      await showsText(page, 'Chief is ready.');

      // Chief starts a sub-session whose turn ends with its probe running; the person opens it from Chief's delegated work, so it nests under Chief.
      await stack.provider.useTool('chief', 'create_sub_session', { name: 'Atlas package', prompt: PROBE });
      const worker = () => stack.provider.known().filter(id => id.includes('-new-')).at(-1);
      await expect.poll(worker, { timeout: 20_000 }).toBeDefined();
      await expect.poll(() => inputs(stack, 'chief').length, { timeout: 30_000 }).toBeGreaterThan(0);
      // The page reads the sub-sessions with its roster: a fresh load has the one just started.
      await page.goto(stack.origin + '/?mode=bot', { waitUntil: 'domcontentloaded' });
      await botRow(page, 'Chief').click();
      const delegated = page.locator('.lab-bot-conversation:visible [data-sub-session-id]').first();
      await delegated.waitFor({ state: 'attached', timeout: 20_000 });
      if (!await delegated.isVisible()) await page.locator('.lab-bot-conversation:visible details.agent-child-sessions > summary').first().click();
      await delegated.click();
      await showsText(page, 'The probe runs in the background.');
      await showList(page, phone);

      // The work session's row: in the background, never done, while its probe runs.
      const work = page.locator('[data-work-sessions-of="chief"] [data-work-session-place]').first();
      const workState = () => work.locator('.lab-subagent-state').textContent();
      await expect.poll(workState, { timeout: 30_000 }).toBe('In the background');
      expect(await work.getAttribute('data-state')).toBe('background');

      // Tracker's row says its watch still runs, and still no push has gone out.
      const tracker = botRow(page, 'Tracker');
      await expect.poll(() => tracker.getAttribute('data-state'), { timeout: 30_000 }).toBe('background');
      expect(await tracker.locator('.lab-bot-sentence').textContent()).toBe('Running in the background');
      expect(push.received()).toEqual([]);

      // The person reads Tracker while its watch runs, so the page keeps a copy of its conversation with the count in it.
      await tracker.click();
      await showsText(page, 'Watching the deploy log.');
      await expect.poll(() => line(page).locator('summary').textContent(), { timeout: 20_000 }).toBe('1 running in the background');
      // The page is closed while the watch still runs, and the watch ends while it is: exactly one finished push names Tracker.
      await page.goto('about:blank');
      stack.provider.endBackground('tracker', 'deploy', 'completed');
      await expect.poll(() => push.received().length, { timeout: 15_000 }).toBe(1);
      await new Promise(resolve => setTimeout(resolve, 1_500));
      expect(push.received()).toHaveLength(1);
      const [delivered] = await push.delivered(subscription.endpoint);
      expect(JSON.parse(delivered!.payload!)).toMatchObject({ kind: 'finished', name: 'Tracker', text: 'Watching the deploy log.' });
      // Opened again, the page keeps nothing of the count it saw: Tracker's row and its conversation never say the work runs.
      await page.goto(stack.origin + '/?mode=bot', { waitUntil: 'domcontentloaded' });
      await tracker.waitFor({ timeout: 20_000 });
      const seen = new Set<string | null>();
      for (let sample = 0; sample < 20; sample++) { seen.add(await tracker.getAttribute('data-state')); await new Promise(resolve => setTimeout(resolve, 100)); }
      expect([...seen]).not.toContain('background');
      await expect.poll(() => tracker.getAttribute('data-state'), { timeout: 30_000 }).toBe('idle');
      await tracker.click();
      await showsText(page, 'Watching the deploy log.');
      // From its first frame, Syncing included: the saved copy's count is not shown before the Relay confirms the copy (V13).
      for (let sample = 0; sample < 20; sample++) { expect(await line(page).count()).toBe(0); await new Promise(resolve => setTimeout(resolve, 100)); }

      // The work session runs a second task and its probe ends, 2 to 1: its conversation counts one, its row still says the background.
      await showList(page, phone);
      await work.locator('.lab-subagent-open').click();
      await showsText(page, 'The probe runs in the background.');
      await expect.poll(() => line(page).locator('summary').textContent(), { timeout: 20_000 }).toBe('1 running in the background');
      stack.provider.startBackground(worker()!, { id: 'watch', title: 'Watch the deploy log', kind: 'monitor' });
      await expect.poll(() => line(page).locator('summary').textContent(), { timeout: 20_000 }).toBe('2 running in the background');
      stack.provider.endBackground(worker()!, 'probe', 'completed');
      await expect.poll(() => line(page).locator('summary').textContent(), { timeout: 20_000 }).toBe('1 running in the background');
      await showList(page, phone);
      expect(await workState()).toBe('In the background');
      await new Promise(resolve => setTimeout(resolve, 1_500));
      expect(await workState()).toBe('In the background');

      // The last ends: the work session is done.
      stack.provider.endBackground(worker()!, 'watch', 'completed');
      await expect.poll(workState, { timeout: 30_000 }).toBe('Done');
    } finally { await context.close(); await first.context.close().catch(() => undefined); }
  }, 150_000);
});
