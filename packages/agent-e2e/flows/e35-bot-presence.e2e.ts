// E35, a bot's presence across its states, through the real page, Relay and Controller (`bot-presence.md`). Both bots start dormant (their Host is up, their runtimes
// are not resident); Tracker, never opened, goes online when the owner prepares it, and Chief when the page opens it. Chief works during a scripted turn, needs the
// person on a scripted approval, sleeps when the owner lets it from its own details while the page shows it, and wakes to answer the next message. Tracker's open then fails: it is offline for that reason, the owner may retry, and the Host records a `bot_presence_abnormal` incident.
// Last the Controller stops: the bots are reconnecting during the grace, then offline because the Host is, and the incident of that episode is written once
// the Host is back. The Relay's recorded transitions are read through the owner's presence route, the dots on the page's roster at each step.
// Desktop viewport; `E2E_BROWSER=webkit` runs it in WebKit.
import type { Browser, BrowserContext, Page } from '@playwright/test';
import type { PresenceRecord, PresenceState, SessionIncidentList } from '@orchardworks/agent-remote-protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { team } from './bot-team.js';
import { launchBrowser, openPage } from './browser.js';
import { showsText } from './page.js';

/** The reconnect grace of a Host that went away (`RECONNECT_GRACE_MS`) plus the presence service's periodic pass (`PRESENCE_TICK_MS`). */
const GRACE_AND_TICK_MS = 30_000 + 10_000;
let stack: Stack; let browser: Browser;
beforeAll(async () => {
  stack = await startStack({ teams: true, tools: true, incidents: true,
    turns: text => text.includes('Build it slowly.') ? [{ tool: 'Bash', input: 'npm run build', output: 'built', ms: 6000 }, { reply: 'Built slowly.' }]
      : text.includes('Run the check.') ? [{ approval: 'Run the check', command: 'npm run check' }, { reply: 'Check passed.' }]
      : text.includes('After the nap.') ? [{ reply: 'Awake again.' }] : undefined,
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
async function botIds(context: BrowserContext): Promise<Record<string, string>> {
  const { groups } = await (await context.request.get(await basePath(context) + 'v1/windows')).json() as { groups: Array<{ bots?: { members: Record<string, { botId?: string; name?: string }> } }> };
  return Object.fromEntries(groups.flatMap(group => Object.values(group.bots?.members ?? {})).flatMap(member => member.botId && member.name ? [[member.name, member.botId]] : []));
}
async function presence(context: BrowserContext, botId: string): Promise<PresenceRecord> {
  const response = await context.request.get(`${await basePath(context)}v1/remote/bots/${botId}/presence`);
  expect(response.status()).toBe(200);
  return await response.json() as PresenceRecord;
}
async function act(context: BrowserContext, botId: string, action: 'prepare' | 'retry' | 'release'): Promise<PresenceRecord> {
  const response = await context.request.post(`${await basePath(context)}v1/remote/bots/${botId}/presence/actions`, { headers: { origin: stack.origin }, data: { action } });
  expect(response.status(), await response.text()).toBe(200);
  return await response.json() as PresenceRecord;
}
/** The Relay's current presence of the bot, as `state` or `state/reason`. */
const nowOf = async (context: BrowserContext, botId: string) => { const current = (await presence(context, botId)).current; return current ? `${current.state}${current.reason ? `/${current.reason}` : ''}` : 'unknown'; };
const becomes = (context: BrowserContext, botId: string, value: string, timeout = 20_000) => expect.poll(() => nowOf(context, botId), { timeout }).toBe(value);
/** The dot the page's roster shows on the bot's avatar. */
const dotOf = (page: Page, name: string) => page.locator('.lab-bot-row:visible', { hasText: name }).first().locator('.orchard-presence-dot').getAttribute('data-presence');
const shows = (page: Page, name: string, state: PresenceState, timeout = 20_000) => expect.poll(() => dotOf(page, name), { timeout }).toBe(state);
/** The bot's transitions oldest first, as `from>to[/reason]`. */
const steps = (record: PresenceRecord) => [...record.history].reverse().map(step => `${step.from ?? ''}>${step.to}${step.reason ? `/${step.reason}` : ''}`);
async function incidents(context: BrowserContext): Promise<SessionIncidentList['incidents']> {
  const response = await context.request.get(`${await basePath(context)}v1/remote/hosts/${stack.hostId}/incidents`);
  expect(response.status()).toBe(200);
  return ((await response.json()) as SessionIncidentList).incidents;
}
async function send(page: Page, text: string): Promise<void> {
  await page.locator('.lab-bot-conversation [data-testid="prompt-input"]').first().click();
  await page.keyboard.type(text);
  await page.locator('.lab-bot-conversation [data-testid="prompt-submit"]').first().click();
}

describe('E35 bot presence', () => {
  it('E35: dormant, online after prepare and after an open, working, needs you, offline for a failing open and for a Host that went away, with the transitions and incidents recorded', async () => {
    const { context, page } = await openPage(browser, stack.origin + '/?mode=bot', { viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
    await team(stack, context);
    const ids = await botIds(context);
    const chief = ids.Chief!, tracker = ids.Tracker!;
    expect(chief).toMatch(/^b_/); expect(tracker).toMatch(/^b_/);
    await page.goto(stack.origin + '/?mode=bot', { waitUntil: 'domcontentloaded' });

    // Nothing opened either bot: their Host is up, their runtimes are not resident, and the Relay has bound neither.
    await becomes(context, tracker, 'dormant');
    await becomes(context, chief, 'dormant');
    await shows(page, 'Tracker', 'dormant');

    // The owner prepares Tracker, which no page ever opened: the Relay attaches it as an open does, and it is resident.
    expect((await presence(context, tracker)).actions).toEqual(['prepare']);
    const opensBefore = stack.provider.opens('tracker');
    await act(context, tracker, 'prepare');
    await becomes(context, tracker, 'online');
    expect(stack.provider.opens('tracker')).toBeGreaterThan(opensBefore);
    await shows(page, 'Tracker', 'online');
    expect(steps(await presence(context, tracker))).toEqual(['>dormant', 'dormant>online']);
    expect((await presence(context, tracker)).actions).toEqual(['release']);

    // The page opens Chief: it is resident after the open.
    await page.locator('.lab-bot-row:visible', { hasText: 'Chief' }).first().click();
    await showsText(page, 'Chief is ready.');
    await becomes(context, chief, 'online');
    await shows(page, 'Chief', 'online');

    // A scripted turn runs a slow tool: working until it ends.
    await send(page, 'Build it slowly.');
    await becomes(context, chief, 'working', 10_000);
    await shows(page, 'Chief', 'working', 10_000);
    await showsText(page, 'Built slowly.', 20_000);
    await becomes(context, chief, 'online');

    // A scripted approval waits for the person: needs you until it is answered.
    await send(page, 'Run the check.');
    const card = page.locator('.agent-tool-approval').first();
    await card.waitFor({ timeout: 20_000 });
    await becomes(context, chief, 'needs_you', 10_000);
    await shows(page, 'Chief', 'needs_you', 10_000);
    await card.getByRole('button', { name: 'Allow', exact: true }).click();
    await showsText(page, 'Check passed.', 20_000);
    await becomes(context, chief, 'online');
    const chiefSteps = steps(await presence(context, chief));
    for (const step of ['online>working', 'working>online', 'online>needs_you', 'needs_you>online']) expect(chiefSteps).toContain(step);
    expect(chiefSteps.indexOf('online>needs_you')).toBeGreaterThan(chiefSteps.indexOf('online>working'));

    // The owner lets Chief sleep from its own details while the page shows it: the runtime closes anyway, the page keeps its history, and the open page does not warm it again.
    const title = page.locator('.lab-bot-conversation:visible button.lab-assistant-title').first();
    if (await title.getAttribute('aria-expanded') !== 'true') await title.click();
    await expect.poll(() => title.getAttribute('aria-expanded')).toBe('true');
    const sleep = page.locator('.lab-status-log [data-presence-action="release"]:visible').first();
    await sleep.waitFor({ timeout: 20_000 });
    await sleep.click();
    await becomes(context, chief, 'dormant');
    await shows(page, 'Chief', 'dormant');
    await page.waitForTimeout(5_000);
    expect(await nowOf(context, chief)).toBe('dormant');
    await page.keyboard.press('Escape');
    await showsText(page, 'Check passed.');
    // The next message opens it again and is answered.
    const opensAsleep = stack.provider.opens('chief');
    await send(page, 'After the nap.');
    await showsText(page, 'Awake again.', 30_000);
    expect(stack.provider.opens('chief')).toBeGreaterThan(opensAsleep);
    await becomes(context, chief, 'online');
    await shows(page, 'Chief', 'online');
    // Asleep, then awake: the turn may be too short for the Relay to see it working.
    const woke = steps(await presence(context, chief)), slept = woke.lastIndexOf('online>dormant');
    expect(slept).toBeGreaterThan(0);
    expect(woke.slice(slept + 1)[0]).toMatch(/^dormant>(working|online)$/);
    expect(woke.slice(slept + 1).every(step => !step.includes('offline'))).toBe(true);

    // Tracker is let sleep, then its CLI stops answering: the next open fails and it is offline for that, with retry offered and an incident on its Host.
    await act(context, tracker, 'release');
    await becomes(context, tracker, 'dormant');
    stack.provider.failOpens('tracker', 'native_unresponsive');
    await act(context, tracker, 'prepare');
    await becomes(context, tracker, 'offline/open_failed');
    await shows(page, 'Tracker', 'offline');
    await expect.poll(async () => (await presence(context, tracker)).current?.incidentId, { timeout: 10_000 }).toBeTruthy();
    const failed = await presence(context, tracker);
    expect(failed.current).toMatchObject({ state: 'offline', reason: 'open_failed', failure: 'native_unresponsive', abnormal: 'offline' });
    expect(failed.actions).toEqual(['retry']);
    expect(failed.history[0]).toMatchObject({ from: 'dormant', to: 'offline', reason: 'open_failed', abnormal: 'offline', repeats: 1, incidentId: failed.current!.incidentId });
    const openFailedIncident = (await incidents(context)).find(incident => incident.id === failed.current!.incidentId);
    expect(openFailedIncident).toMatchObject({ trigger: 'presence_abnormal', code: 'bot_presence_abnormal' });

    // The CLI answers again and the owner retries: online, and the episode is over.
    stack.provider.failOpens('tracker');
    await act(context, tracker, 'retry');
    await becomes(context, tracker, 'online');
    await shows(page, 'Tracker', 'online');

    // The Controller stops: reconnecting during the grace (not abnormal), then offline because the Host is.
    await stack.stopController();
    await becomes(context, chief, 'offline/reconnecting', 15_000);
    expect((await presence(context, chief)).current?.abnormal).toBeUndefined();
    await shows(page, 'Chief', 'offline', 15_000);
    await becomes(context, chief, 'offline/host_offline', GRACE_AND_TICK_MS + 10_000);
    await becomes(context, tracker, 'offline/host_offline');
    const away = await presence(context, chief);
    expect(away.history[0]).toMatchObject({ from: 'offline', to: 'offline', reason: 'host_offline', abnormal: 'offline' });
    expect(away.history[1]).toMatchObject({ to: 'offline', reason: 'reconnecting' });
    expect(away.history[1]!.abnormal).toBeUndefined();
    expect(away.history[0]!.incidentId).toBeUndefined();
    expect(away.actions).toEqual([]);

    // The Host is back: the bots leave offline, and the episode the Host could not be told of while away becomes its incident.
    const before = new Set((await incidents(context).catch(() => [])).map(incident => incident.id));
    await stack.startController();
    await expect.poll(async () => (await presence(context, chief)).current?.state, { timeout: 30_000 }).toMatch(/^(online|dormant)$/);
    await expect.poll(async () => (await presence(context, chief)).history.find(step => step.reason === 'host_offline')?.incidentId, { timeout: 20_000 }).toBeTruthy();
    const hostAway = (await presence(context, chief)).history.find(step => step.reason === 'host_offline')!;
    expect(before.has(hostAway.incidentId!)).toBe(false);
    expect((await incidents(context)).find(incident => incident.id === hostAway.incidentId)).toMatchObject({ trigger: 'presence_abnormal', code: 'bot_presence_abnormal' });
    await expect.poll(() => dotOf(page, 'Chief'), { timeout: 30_000 }).toMatch(/^(online|dormant)$/);

    // The record, for the run log.
    process.stderr.write(`E35 transitions ${JSON.stringify({ browser: process.env.E2E_BROWSER ?? 'chromium', chief: steps(await presence(context, chief)), tracker: steps(await presence(context, tracker)) })}\n`);
    await context.close();
  }, 240_000);
});
