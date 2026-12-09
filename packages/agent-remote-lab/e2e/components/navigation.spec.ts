// Component projects: orchard-phone-webkit
import { expect, test, type Page } from '@playwright/test';
import { contrastFailures } from './contrast.js';
import { coveringControls } from './covering.js';
import { englishWords } from './english-words.js';

// Navigation (I4 plan, Task 5): the desktop's icon rail and the phone's tab bar, the same destinations (Chats, Windows and Settings, which the phone calls Me), in both themes and
// both languages. Buttons are 42 px (44 px under a coarse pointer), the current destination says so, no floating control covers
// text, and a keyboard that covers the tab bar leaves the screen whole.

const phone = (page: Page) => (page.viewportSize()?.width ?? 0) <= 430;
const url = (query = '') => `/e2e/fixtures/assistant-conversation.html?layout=bot&mode=bot${query}`;
const sample = ['Chief', 'Builder', 'Reviewer', 'Notes', 'Helper', 'Tester', 'Mac', 'mini', 'chief@example.com', 'claude', 'Safari', 'App'];

for (const locale of ['en-US', 'zh-CN'] as const) {
  for (const theme of ['light', 'dark'] as const) {
    test.describe(`${locale} ${theme}`, () => {
      test.use({ locale });
      const names = locale === 'zh-CN' ? { chats: '聊天', assistants: '助手', hidden: '已隐藏', settings: '设置', me: '我', windows: '窗口' } : { chats: 'Chats', assistants: 'Assistants', hidden: 'Hidden', settings: 'Settings', me: 'Me', windows: 'Windows' };
      const destination = (page: Page, name: string) => phone(page) ? page.locator('.lab-tab-bar .lab-tab', { hasText: name === names.settings ? names.me : name })
        : page.locator('.lab-rail').getByRole('button', { name, exact: true });

      test('shows the rail or the tab bar with the current destination marked, and 44 px targets under a coarse pointer', async ({ page }, testInfo) => {
        await page.emulateMedia({ colorScheme: theme });
        await page.goto(url(`&theme=${theme}`));
        await expect(page.locator('.lab-bot-roster')).toBeVisible();
        if (phone(page)) {
          await expect(page.locator('.lab-rail')).toHaveCount(0);
          const bar = page.locator('.lab-tab-bar');
          await expect(bar).toBeVisible();
          await expect(bar.locator('.lab-tab')).toHaveCount(3);
          await expect(bar.locator('.lab-tab')).toHaveText([names.chats, names.windows, names.me]);
          const box = (await bar.boundingBox())!;
          expect(box.y + box.height).toBeLessThanOrEqual(844 + 1);
          // The three tabs share the whole bar: no empty slot where the Assistants tab was.
          const tabs = await bar.locator('.lab-tab').all();
          const boxes = await Promise.all(tabs.map(async tab => (await tab.boundingBox())!));
          expect(boxes.at(-1)!.x + boxes.at(-1)!.width, 'the last tab reaches the bar end').toBeGreaterThan(box.x + box.width - 2);
          for (const tab of tabs) {
            const target = (await tab.boundingBox())!;
            expect(target.width, 'tab width').toBeGreaterThanOrEqual(44);
            expect(target.height, 'tab height').toBeGreaterThanOrEqual(44);
          }
        } else {
          await expect(page.locator('.lab-tab-bar')).toHaveCount(0);
          const rail = page.locator('.lab-rail');
          await expect(rail).toBeVisible();
          const width = (await rail.boundingBox())!.width;
          expect(width).toBeGreaterThanOrEqual(56); expect(width).toBeLessThanOrEqual(64);
          for (const button of await rail.getByRole('button').all()) {
            const target = (await button.boundingBox())!;
            expect(target.width, 'button width').toBeGreaterThanOrEqual(42);
            expect(target.height, 'button height').toBeGreaterThanOrEqual(42);
          }
        }
        await expect(destination(page, names.chats)).toHaveAttribute('aria-current', 'page');
        await expect(page.locator('[aria-current="page"]').filter({ hasNot: page.locator('.lab-bot-row') })).toHaveCount(1);
        expect(await contrastFailures(page)).toEqual([]);
        expect(await coveringControls(page, '.lab-bot-roster-list')).toEqual([]);
        if (locale === 'zh-CN') expect(await englishWords(page, { allow: sample })).toEqual([]);
        await page.screenshot({ path: testInfo.outputPath(`navigation-${locale}-${theme}.png`) });
      });

      test('moves between Chats, its Hidden section and Settings, and each leaves the others as they were', async ({ page }, testInfo) => {
        await page.emulateMedia({ colorScheme: theme });
        await page.goto(url(`&theme=${theme}&section=notes&bot=chief`));
        // A conversation: the tab bar steps aside on the phone, the rail stays on the desktop.
        await expect(page.locator('.lab-bot-conversation')).toBeVisible();
        if (phone(page)) {
          await expect(page.locator('.lab-tab-bar')).toBeHidden();
          await page.getByRole('button', { name: 'Back to chats', exact: false }).or(page.locator('.lab-bot-back')).first().click();
          await expect(page.locator('.lab-tab-bar')).toBeVisible();
        } else {
          expect(await coveringControls(page)).toEqual([]);
        }
        // The Assistants page is gone: no destination names it, and what only it listed is the Hidden section at the foot of Chats.
        await expect(destination(page, names.assistants)).toHaveCount(0);
        await page.goto(url(`&theme=${theme}&hidden=1`));
        const hidden = page.locator('.lab-bot-hidden');
        await expect(hidden.locator('.lab-hidden-toggle')).toContainText(new RegExp(`${names.hidden}.{1,3}2`));
        await hidden.locator('.lab-hidden-toggle').click();
        await expect(hidden.locator('.lab-hidden-body .lab-bot-row')).toHaveCount(2);
        expect(await contrastFailures(page)).toEqual([]);
        expect(await coveringControls(page, '.lab-bot-roster-list')).toEqual([]);
        await page.screenshot({ path: testInfo.outputPath(`hidden-${locale}-${theme}.png`) });
        await destination(page, names.settings).click();
        await expect(destination(page, names.settings)).toHaveAttribute('aria-current', 'page');
        await expect(page.locator('.lab-settings').first()).toBeVisible();
        expect(new URL(page.url()).searchParams.get('page')).toBe('settings');
        expect(await contrastFailures(page)).toEqual([]);
        expect(await coveringControls(page, '.lab-settings-body, .lab-settings-list')).toEqual([]);
        // Back to Chats: the same conversation, as it was.
        await destination(page, names.chats).click();
        await expect(destination(page, names.chats)).toHaveAttribute('aria-current', 'page');
        expect(new URL(page.url()).searchParams.get('page')).toBeNull();
        expect(new URL(page.url()).searchParams.get('bot')).toBe('chief');
        if (!phone(page)) await expect(page.locator('.lab-bot-conversation')).toBeVisible();
      });
    });
  }
}

test('a keyboard that covers the tab bar leaves the list whole, with the tab bar off the screen', async ({ page }) => {
  test.skip(!phone(page), 'The tab bar is the phone\'s.');
  // A keyboard is what the browser reports as a shorter visual viewport. The page's own viewport hook reads it, so its later samples
  // (it samples again for 2.5 s after load and focus) keep the keyboard instead of undoing a mark written by hand.
  await page.addInitScript(() => {
    const height = Object.getOwnPropertyDescriptor(VisualViewport.prototype, 'height')!;
    Object.defineProperty(VisualViewport.prototype, 'height', { configurable: true, get(this: VisualViewport) {
      return (window as unknown as { keyboardTop?: number }).keyboardTop ?? height.get!.call(this) as number;
    } });
  });
  await page.goto(url());
  await expect(page.locator('.lab-tab-bar')).toBeVisible();
  const listBottom = async () => (await page.locator('.lab-bot-roster').boundingBox())!.y + (await page.locator('.lab-bot-roster').boundingBox())!.height;
  const barTop = (await page.locator('.lab-tab-bar').boundingBox())!.y;
  expect(await listBottom()).toBeLessThanOrEqual(barTop + 1);
  await page.evaluate(() => { (window as unknown as { keyboardTop?: number }).keyboardTop = 440; window.visualViewport!.dispatchEvent(new Event('resize')); });
  await expect(page.locator('.lab-tab-bar')).toBeHidden();
  expect(await listBottom()).toBeLessThanOrEqual(440 + 1);
});

test('the rail opens search and offers the account with the device-link dot', async ({ page }) => {
  test.skip(phone(page), 'The rail is the desktop\'s.');
  await page.goto(url());
  const rail = page.locator('.lab-rail');
  await expect(rail.getByRole('button', { name: 'Search' })).toHaveAttribute('title', /Search \((⌘K|Ctrl\+K)\)/);
  const avatar = rail.locator('.lab-rail-avatar');
  await expect(avatar.locator('.lab-link-dot')).toHaveAttribute('data-link', 'online');
  await avatar.click();
  await expect(page.locator('.lab-rail-popover')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.lab-rail-popover')).toHaveCount(0);
});

test('the tab bar stays while the Window shell is hidden, whatever its drawer state, and steps aside only when that drawer shows', async ({ page }) => {
  test.skip(!phone(page), 'The tab bar is the phone\'s.');
  await page.goto(url());
  await expect(page.locator('.lab-bot-roster')).toBeVisible();
  // The Window-mode shell stays mounted but hidden in Chats, and keeps its last drawer state.
  await page.evaluate(() => {
    const shell = document.createElement('main');
    shell.className = 'lab-shell lab-window-mode lab-supporting-open';
    shell.hidden = true;
    document.querySelector('.lab-frame')!.append(shell);
  });
  await expect(page.locator('.lab-tab-bar')).toBeVisible();
  await page.evaluate(() => { (document.querySelector('.lab-frame > .lab-shell') as HTMLElement).hidden = false; });
  await expect(page.locator('.lab-tab-bar')).toBeHidden();
});
