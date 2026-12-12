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
for (const name of process.argv.slice(2)) {
  await page.locator('.lab-bot-row:visible', { hasText: name }).first().click();
  const input = page.locator('.lab-bot-conversation [data-testid="prompt-input"]').first();
  await input.click(); await input.fill('Without using any tools, write a numbered list of 30 short lines about birds.');
  const t = Date.now();
  await input.press('Enter');
  await page.waitForFunction(() => /(Dawn|dawn|eggs|flock)/.test(document.querySelector('.lab-bot-conversation')?.innerText ?? ''), undefined, { timeout: 180000 }).catch(e => console.log('wait failed', String(e).slice(0, 100)));
  console.log(name, 'reply after', Date.now() - t);
  await page.screenshot({ path: `.tmp/audit/seed-${name}.png` });
}
await browser.close();
