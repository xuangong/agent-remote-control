import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
const root = process.cwd();
const { origin } = JSON.parse(execFileSync('pnpm', ['--silent', 'local', 'status', '--json'], { cwd: root, encoding: 'utf8' }));
const { chromium } = createRequire(join(root, 'packages/agent-remote-lab/package.json'))('@playwright/test');
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
await page.goto(origin + '/?mode=bot'); await page.locator('main.lab-bot-workspace').waitFor();
for (const provider of ['Claude Code', 'Claude Code', 'Codex']) {
  await page.getByRole('button', { name: 'Add' }).first().click();
  const menu = await page.locator('body').ariaSnapshot();
  if (!(await page.getByRole('dialog', { name: 'New assistant' }).isVisible())) { console.log(menu.split('\n').filter(l => /menu/.test(l)).join('\n')); await page.getByRole('menuitem').first().click(); }
  const dialog = page.getByRole('dialog', { name: 'New assistant' });
  await dialog.getByRole('combobox', { name: 'Provider' }).selectOption({ label: provider });
  await dialog.getByRole('button', { name: 'Start' }).click();
  await dialog.waitFor({ state: 'hidden', timeout: 30000 });
  await page.waitForTimeout(3000);
}
console.log(await page.getByRole('navigation', { name: 'Chats' }).ariaSnapshot());
await browser.close();
