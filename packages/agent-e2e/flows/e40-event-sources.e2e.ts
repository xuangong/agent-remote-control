// E40, event sources: the real page, Relay and Controller with scripted sessions that take tools. A GitHub routine takes a signed workflow_run delivery
// through the Relay's public address (an unsigned one and a run that succeeded start nothing); a signed webhook routine takes a signed call. The event
// run ends quietly unless it wakes the bot: the run that calls nothing leaves the bot untouched, the run that calls wake_main reaches it, urgent.
// `E2E_BROWSER=webkit` runs it in WebKit.
import { createHmac } from 'node:crypto';
import type { Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { ChainView } from '@orchardworks/agent-remote-protocol';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { hasTools, inputs, team } from './bot-team.js';
import { launchBrowser, openPage } from './browser.js';

const CI = 'Look at the failed run.', ALERT = 'Look at the alert.';
let stack: Stack; let browser: Browser;
beforeAll(async () => {
  stack = await startStack({ teams: true, tools: true, turns: text => text.includes(CI) || text.includes(ALERT) ? [{ reply: 'Checked.' }] : undefined,
    sessions: { chief: { title: 'Chief', history: [{ role: 'user', text: 'Plan the release.' }, { role: 'assistant', text: 'Chief is ready.' }] } } });
  browser = await launchBrowser();
});
afterAll(async () => { await browser?.close(); await stack?.close(); });

const hmac = (key: string, text: string) => 'sha256=' + createHmac('sha256', key).update(text).digest('hex');
const failedRun = { action: 'completed', repository: { full_name: 'orchard/remote' }, workflow_run: { name: 'CI', head_branch: 'main', head_sha: 'c'.repeat(40), conclusion: 'failure', html_url: 'https://github.com/orchard/remote/actions/runs/1' } };

it('E40: a signed GitHub delivery and a signed call start quiet event runs; only a run that wakes the bot reaches it', async () => {
  const { context } = await openPage(browser, stack.sessionUrl('chief'));
  const status = await (await context.request.get(stack.origin + '/auth/status')).json() as { basePath: string };
  const namespace = /^\/u\/([^/]+)\/$/.exec(status.basePath)![1]!;
  const chains = `${stack.origin}${status.basePath}v1/remote/chains`;
  const view = async () => await (await context.request.get(chains)).json() as ChainView;
  const act = async (action: unknown) => { const response = await context.request.post(`${chains}/action`, { headers: { origin: stack.origin }, data: action }); if (!response.ok()) throw new Error(`${response.status()} ${await response.text()}`); return response.json(); };
  await team(stack, context); await hasTools(stack, 'chief');
  await stack.provider.useTool('chief', 'set_routine', { name: 'Seed', every_minutes: 60, prompt: 'x' });
  await expect.poll(async () => Object.keys((await view()).routines ?? {}).length, { timeout: 15_000 }).toBe(1);
  const botId = Object.keys((await view()).routines!)[0]!;
  const runs = async (name: string) => ((await view()).routines?.[botId] ?? []).find(routine => routine.name === name)?.runs ?? [];

  // GitHub: the address and the signing secret, shown once; the run is the reduced event only.
  const github = await act({ action: 'routine_set', botId, name: 'CI', schedule: { kind: 'event', source: 'github', on: ['workflow_run'] }, prompt: CI, workspace: 'same' }) as { hook: { token: string; signing: string } };
  const address = `${stack.origin}/hooks/${namespace}/${github.hook.token}`;
  const deliver = (event: string, value: unknown, sign = true) => { const body = JSON.stringify(value);
    return fetch(address, { method: 'POST', headers: { 'content-type': 'application/json', 'x-github-event': event, ...(sign ? { 'x-hub-signature-256': hmac(github.hook.signing, body) } : {}) }, body }); };
  expect((await deliver('workflow_run', failedRun, false)).status).toBe(401);
  expect(await (await deliver('ping', { zen: 'z', repository: { full_name: 'orchard/remote' } })).json()).toEqual({ accepted: false, reason: 'ping' });
  expect(await (await deliver('workflow_run', { ...failedRun, workflow_run: { ...failedRun.workflow_run, conclusion: 'success' } })).json()).toEqual({ accepted: false, reason: 'not watched' });
  expect(await runs('CI')).toEqual([]);
  expect((await deliver('workflow_run', failedRun)).status).toBe(202);
  const worker = (task: string) => stack.provider.known().find(id => id.includes('-new-') && (stack.provider.session(id)?.sent.join('\n') ?? '').includes(task));
  await expect.poll(() => worker(CI), { timeout: 25_000 }).toBeDefined();
  expect(stack.provider.session(worker(CI)!)!.sent.join('\n')).toContain('"conclusion":"failure"');
  // That run called nothing: it ends quietly and the bot is given nothing of it.
  await expect.poll(async () => (await runs('CI'))[0]?.state, { timeout: 30_000 }).toBe('done');
  expect(inputs(stack, 'chief').some(input => input.kind === 'done' || (input.kind === 'routine' && input.name === 'CI'))).toBe(false);

  // A signed webhook: the run wakes the bot with its finding, urgent.
  const signed = await act({ action: 'routine_set', botId, name: 'Alerts', schedule: { kind: 'event', signed: true }, prompt: ALERT, workspace: 'same' }) as { hook: { token: string; signing: string } };
  const at = String(Math.floor(Date.now() / 1000)), body = 'api is down';
  const alert = await fetch(`${stack.origin}/hooks/${namespace}/${signed.hook.token}`, { method: 'POST', headers: { 'content-type': 'text/plain', 'x-arc-timestamp': at, 'x-arc-signature': hmac(signed.hook.signing, `${at}.${body}`) }, body });
  expect(alert.status).toBe(202);
  await expect.poll(() => worker(ALERT), { timeout: 25_000 }).toBeDefined();
  expect(await stack.provider.useTool(worker(ALERT)!, 'wake_main', { reason: 'The api is down.', text: 'Roll back 0.3.38.' })).toMatchObject({ woke: true });
  await expect.poll(() => inputs(stack, 'chief').find(input => input.kind === 'routine' && input.name === 'Alerts'), { timeout: 20_000 }).toMatchObject({ detail: 'event run 1 · woke' });
  await context.close();
});
