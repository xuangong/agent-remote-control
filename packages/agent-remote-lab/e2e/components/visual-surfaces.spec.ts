import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test, type Browser } from '@playwright/test';

// The visual-regression scene: the key surfaces of the Workbench on their fixture pages, at desktop 1440 x 900 and phone 390 x 844, in
// light and dark, in English (and in Chinese for the surfaces with the longest labels), compared against stored baselines with a pixel
// threshold of 0.2% (playwright.components.config.ts). Baselines live in e2e/components/__screenshots__/<platform>/ and are rewritten only by
// a task that says so:
//   pnpm --filter @orchardworks/agent-remote-lab exec playwright test -c playwright.components.config.ts visual-surfaces --project=chromium-desktop --update-snapshots
// Time is fixed so "5m ago" and "in 5 hours" read the same on every run. Chromium only: it is one scene, not one per project.

const sizes = {
  desktop: { viewport: { width: 1440, height: 900 }, isMobile: false },
  phone: { viewport: { width: 390, height: 844 }, isMobile: true },
} as const;

interface Surface { name: string; url: string; full?: boolean; zh?: boolean }
const surfaces: Surface[] = [
  { name: 'design-kit', url: '/e2e/fixtures/design-kit.html', full: true, zh: true },
  { name: 'chats-conversation', url: '/e2e/fixtures/assistant-conversation.html?layout=bot&mode=bot&section=notes&bot=chief&pending=none' },
  { name: 'bot-details', url: '/e2e/fixtures/board-details.html' },
  { name: 'workbench', url: '/e2e/fixtures/window-tiles.html?tiles=3&bots=1' },
  { name: 'settings-general', url: '/e2e/fixtures/settings-page.html?group=general', full: true, zh: true },
  { name: 'settings-assistants', url: '/e2e/fixtures/settings-page.html?group=assistants', full: true, zh: true },
  { name: 'settings-unattended', url: '/e2e/fixtures/routines.html?settings', full: true, zh: true },
  { name: 'routines', url: '/e2e/fixtures/routines.html' },
  { name: 'team-page', url: '/e2e/fixtures/team-page.html' },
  { name: 'settings-computers', url: '/e2e/fixtures/settings-page.html?group=computers', full: true, zh: true },
  { name: 'settings-computer-page', url: '/e2e/fixtures/settings-page.html?group=computers&host=mac', full: true },
  { name: 'settings-account', url: '/e2e/fixtures/settings-page.html?group=account', full: true },
  { name: 'settings-me', url: '/e2e/fixtures/settings-page.html' },
  { name: 'bot-audit', url: '/e2e/fixtures/bot-audit.html' },
];

const platformFolder = (spec: string) => join(dirname(spec), '__screenshots__', process.platform, 'visual-surfaces.spec.ts');
const FIXED_TIME = new Date('2026-11-30T09:00:00Z');

async function capture(browser: Browser, surface: Surface, size: keyof typeof sizes, theme: 'light' | 'dark', locale: 'en-US' | 'zh-CN', baseURL: string) {
  const context = await browser.newContext({ ...sizes[size], baseURL, hasTouch: size === 'phone', colorScheme: theme, locale, reducedMotion: 'reduce', timezoneId: 'UTC' });
  const page = await context.newPage();
  await page.clock.setFixedTime(FIXED_TIME);
  await page.goto(surface.url);
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(400);
  const shot = await page.screenshot({ fullPage: Boolean(surface.full), animations: 'disabled', caret: 'hide' });
  await context.close();
  return shot;
}

test.describe('visual surfaces', () => {
  test.beforeEach(({}, testInfo) => {
    testInfo.skip(testInfo.project.name !== 'chromium-desktop', 'one scene, recorded on Chromium');
    const recording = testInfo.config.updateSnapshots === 'all' || testInfo.config.updateSnapshots === 'changed';
    testInfo.skip(!recording && !existsSync(platformFolder(testInfo.file)), `no baselines recorded for ${process.platform}: record them with --update-snapshots`);
  });

  for (const surface of surfaces) {
    for (const size of Object.keys(sizes) as (keyof typeof sizes)[]) {
      for (const theme of ['light', 'dark'] as const) {
        for (const locale of surface.zh ? ['en-US', 'zh-CN'] as const : ['en-US'] as const) {
          test(`${surface.name} ${size} ${theme} ${locale === 'zh-CN' ? 'zh' : 'en'}`, async ({ browser, baseURL }) => {
            const shot = await capture(browser, surface, size, theme, locale, baseURL!);
            expect(shot).toMatchSnapshot(`${surface.name}-${size}-${theme}-${locale === 'zh-CN' ? 'zh' : 'en'}.png`);
          });
        }
      }
    }
  }
});
