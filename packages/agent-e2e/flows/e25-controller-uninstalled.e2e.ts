// E25: the Controller is uninstalled with `agent-remote-controller uninstall` (the real plan over a fake file system and service ports, the real
// notice to the real Relay). The page shows the computer as uninstalled, not offline: Computers says so, and a session on it shows the specific notice.
import type { Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { launchBrowser, openPage } from './browser.js';
import { openComputer, openSettings, showsText } from './page.js';

let stack: Stack; let browser: Browser;
beforeAll(async () => {
  stack = await startStack({ sessions: { work: { title: 'Work', history: [{ role: 'user', text: 'Start' }] } } });
  browser = await launchBrowser();
});
afterAll(async () => { await browser?.close(); await stack?.close(); });

it('E25: after the uninstall the computer reads Uninstalled, and its open session says its Controller was uninstalled instead of offline', async () => {
  const { context, page } = await openPage(browser, stack.sessionUrl('work'));
  await showsText(page, 'Start');
  const { uninstalledAt } = await stack.uninstallController();
  expect(uninstalledAt).toBeGreaterThan(0);
  await showsText(page, "Controller was uninstalled");
  expect(await page.locator('body').innerText()).not.toContain('E2E Host is offline');
  await openSettings(page, 'Computers');
  await showsText(page, 'Uninstalled');
  await openComputer(page, 'E2E Host');
  await showsText(page, 'Remove computer');
  await expect(page.getByRole('button', { name: 'Update Host', exact: true }).count()).resolves.toBe(0);
  await context.close();
});
