// Component projects: webkit-desktop, webkit-mobile
import { expect, test } from '@playwright/test';

// A session whose computer is offline says one thing about a message sent now, from what that computer supports (IM audit N28): it waits
// on the Relay and goes out when the computer is back, or it can be sent once the computer is back. Never both, never "update the Controller".
const words = (locale: string) => locale.startsWith('zh')
  ? { queued: '旧 Mac 离线了。现在发的消息会先存着，它回来就送出。', later: '旧 Mac 离线了，等它回来才能发消息。' }
  : { queued: 'Old Mac is offline. Messages you send now wait and go out when it is back.', later: 'Old Mac is offline. You can send messages once it is back.' };

for (const locale of ['en-US', 'zh-CN']) {
  test.describe(locale, () => {
    test.use({ locale });
    const w = words(locale);
    for (const view of ['session', 'bot-conversation']) {
      test(`${view}: a computer that keeps messages says they wait for it, once`, async ({ page }) => {
        await page.goto(`/e2e/fixtures/uninstalled-host.html?view=${view}&host=offline&outbox=1`);
        const context = page.locator('.lab-composer-context');
        await expect(context.locator('.lab-composer-host-notice')).toHaveText(w.queued);
        await expect(context).toHaveText(w.queued);
      });

      test(`${view}: a computer that does not keep messages says they can be sent once it is back, and nothing else`, async ({ page }) => {
        await page.goto(`/e2e/fixtures/uninstalled-host.html?view=${view}&host=offline&outbox=0`);
        const context = page.locator('.lab-composer-context');
        await expect(context.locator('.lab-composer-host-notice')).toHaveText(w.later);
        await expect(context).toHaveText(w.later);
        await expect(page.getByRole('textbox').first()).toBeEnabled();
      });
    }
  });
}
