// E30: the owner reads the machine status of a computer and ends a stuck session process from the page. The page asks the Relay, the Relay asks the Controller over its
// uplink, and the Controller ends the real stub process it tracks for the session, releases the session and records the action; a process it does not track is refused.
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import type { Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { actAsLocalUser, startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { launchBrowser, openPage } from './browser.js';
import { lacksText, openComputer, openComputerTab, openSettings, showsText } from './page.js';

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
let stack: Stack, browser: Browser, stuck: ChildProcess & { pid: number }, bystander: ChildProcess & { pid: number };
async function stub(): Promise<ChildProcess & { pid: number }> {
  const child = spawn(process.execPath, ['-e', "process.on('SIGTERM',()=>process.exit(0));setInterval(()=>{},1000);console.log('up')"], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  await once(child.stdout!, 'data');
  return child as ChildProcess & { pid: number };
}
beforeAll(async () => {
  [stuck, bystander] = [await stub(), await stub()];
  stack = await startStack({ maintenance: { supervisor: true }, nativeProcess: id => id === 'work' ? { pid: stuck.pid, alive: alive(stuck.pid), ageMs: 3_600_000 } : undefined,
    sessions: { work: { title: 'Stuck work', history: [{ role: 'user', text: 'Start' }] } } });
  browser = await launchBrowser();
});
afterAll(async () => { for (const child of [stuck, bystander]) if (child && child.exitCode === null) child.kill('SIGKILL'); await browser?.close(); await stack?.close(); });

it('E30: the page shows the machine now with the session process the Controller started, ends it after asking, and the Controller refuses a process it did not start', async () => {
  const { context, page } = await openPage(browser, stack.sessionUrl('work'));
  await showsText(page, 'Start');
  await openSettings(page, 'Computers');
  await openComputer(page, 'E2E Host');
  await showsText(page, 'What uses this machine');
  await showsText(page, 'Stuck work');
  // The rows close with the remainder, which names nothing.
  expect(await page.locator('.lab-machine-row[data-key="others"]').count()).toBe(1);

  const refused = await actAsLocalUser(stack.origin, async request => { const answer = await request('POST', `v1/remote/hosts/${stack.hostId}/maintenance/end-process`, { pid: bystander.pid }); return { status: answer.status, body: await answer.json() }; });
  expect(refused).toMatchObject({ status: 409, body: { code: 'process_not_owned' } });
  expect(alive(bystander.pid)).toBe(true);

  await page.getByRole('button', { name: 'End process', exact: true }).click();
  await showsText(page, 'End the process of');
  expect(alive(stuck.pid)).toBe(true);
  await page.getByRole('button', { name: 'End process now', exact: true }).click();
  await showsText(page, `Ended process ${stuck.pid}.`);
  expect(alive(stuck.pid)).toBe(false);
  expect(alive(bystander.pid)).toBe(true);

  await openComputerTab(page, 'Maintenance');
  await showsText(page, 'Recent actions');
  await showsText(page, 'End process');
  await showsText(page, 'Refused');
  await lacksText(page, 'Update this computer to use this.');
  await context.close();
});

it('E30: restart is accepted by a supervised Controller, asks it to exit once, and a second request while it is pending is refused', async () => {
  const { context, page } = await openPage(browser, stack.sessionUrl('work'));
  await showsText(page, 'Start');
  const first = await actAsLocalUser(stack.origin, async request => { const send = async (operationId: string) => { const answer = await request('POST', `v1/remote/hosts/${stack.hostId}/maintenance/restart`, { operationId }); return { status: answer.status, body: await answer.json() }; }; return [await send('restart-op-0001'), await send('restart-op-0002')]; });
  expect(first[0]).toMatchObject({ status: 202, body: { supervisor: 'launchd' } });
  expect(first[1]).toMatchObject({ status: 409, body: { code: 'restart_pending' } });
  await expect.poll(() => stack.maintenance.exits, { timeout: 5_000 }).toBe(1);
  await context.close();
});
