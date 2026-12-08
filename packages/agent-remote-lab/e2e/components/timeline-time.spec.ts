import { expect, test, type Locator, type Page } from '@playwright/test';

test.use({ locale: 'en-GB', timezoneId: 'Asia/Shanghai' });

test('edits a user prompt from the swipe timestamp on mobile and inline action on desktop', async ({ page, isMobile }, testInfo) => {
  await page.goto('/e2e/fixtures/timeline-time.html?edit=1');
  const user = page.locator('[data-entry-key="codex:1:user"]');
  const height = (await user.boundingBox())!.height;
  if (isMobile) {
    await drag(page, user.locator('.agent-message'), -120);
    await expect.poll(() => user.evaluate(element => {
      const content = element.querySelector('.agent-entry-content')!.getBoundingClientRect();
      const time = element.querySelector('.agent-entry-time')!.getBoundingClientRect();
      return content.right <= time.left;
    })).toBe(true);
  }
  else await user.hover();
  const button = user.getByRole('button', { name: 'Edit from this message' }).filter({ visible: true });
  await expect(button).toBeVisible();
  if (!isMobile) {
    const inspect = user.getByRole('button', { name: 'Inspect event in Trace' });
    const editBox = (await button.boundingBox())!;
    const inspectBox = (await inspect.boundingBox())!;
    expect(editBox.x + editBox.width).toBeLessThanOrEqual(inspectBox.x - 4);
    await inspect.click();
    await expect(page.getByTestId('inspections')).toHaveText('1');
    await expect(page.getByTestId('edits')).toHaveText('0');
  }
  expect(Math.abs((await user.boundingBox())!.height - height)).toBeLessThan(0.1);
  await page.screenshot({ path: testInfo.outputPath('prompt-edit-action.png') });
  if (isMobile) await button.tap(); else await button.click();
  await expect(page.getByTestId('edits')).toHaveText('1');
  await expect(page.locator('[data-entry-key="codex:2:assistant"] button[data-prompt-edit-action]')).toHaveCount(0);
});

async function drag(page: Page, target: Locator, dx: number, dy = 0, release = true) {
  const box = await target.boundingBox();
  if (!box) throw new Error('Swipe target is not visible');
  const x = box.x + box.width / 2;
  const y = box.y + Math.min(32, box.height / 2);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  for (let step = 1; step <= 8; step++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + dx * step / 8, y: y + dy * step / 8 }] });
  }
  if (release) await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  return cdp;
}

test('reveals local timestamps in the sender direction without changing row height', async ({ page, isMobile }, testInfo) => {
  test.skip(!isMobile, 'Touch gesture');
  await page.goto('/e2e/fixtures/timeline-time.html');
  const user = page.locator('[data-entry-key="codex:1:user"]');
  const assistant = page.locator('[data-entry-key="codex:2:assistant"]');
  const rowHeight = (await assistant.boundingBox())!.height;
  for (const [row, dx] of [[user, -120], [assistant, 120]] as const) {
    await expect(row.locator('.agent-entry-content')).toHaveCSS('transform', 'none');
    await drag(page, row.locator('.agent-message'), dx);
    const time = row.locator('.agent-entry-time');
    await expect(time).toBeVisible();
    await expect(time).toContainText('18/09/2026');
    await expect(time).toContainText('10:11:17');
    await expect(time.locator('time')).toHaveAttribute('datetime', '2026-09-18T02:11:17.158Z');
    expect(Math.abs((await assistant.boundingBox())!.height - rowHeight)).toBeLessThan(0.1);
    await page.screenshot({ path: testInfo.outputPath(dx < 0 ? 'user-time.png' : 'assistant-time.png') });
    // A reveal that carries actions (Copy, and Edit on an editable prompt) stays five seconds, so a finger can reach them.
    await expect(time).toBeHidden({ timeout: 6000 });
    await expect(row.locator('.agent-entry-content')).toHaveCSS('transform', 'none');
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('keeps vertical scrolling, opposite swipes, links and code scrolling available', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'Touch gesture');
  const errors: string[] = [];
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.goto('/e2e/fixtures/timeline-time.html');
  const user = page.locator('[data-entry-key="codex:1:user"]');
  const assistant = page.locator('[data-entry-key="codex:2:assistant"]');
  await drag(page, user, 100);
  await expect(user.locator('.agent-entry-time')).toBeHidden();
  await drag(page, assistant, -100);
  await expect(assistant.locator('.agent-entry-time')).toBeHidden();
  const code = assistant.locator('pre');
  await drag(page, code, -120);
  await expect.poll(() => code.evaluate(element => element.scrollLeft)).toBeGreaterThan(0);
  await expect(assistant.locator('.agent-entry-time')).toBeHidden();
  // The swipe leaves the code block flinging; a tap during a fling only stops it and is not a click.
  let last = -1;
  await expect.poll(async () => { const now = await code.evaluate(element => element.scrollLeft); const still = now === last; last = now; return still; }, { intervals: [100] }).toBe(true);
  await assistant.getByRole('link', { name: 'Open details' }).tap();
  await expect(page).toHaveURL(/#details$/);
  const scroll = page.getByTestId('scroll');
  await drag(page, assistant, 5, -100);
  await expect.poll(() => scroll.evaluate(element => element.scrollTop)).toBeGreaterThan(30);
  await expect(assistant.locator('.agent-entry-time')).toBeHidden();
  expect(errors).toEqual([]);
});

test('cancels interrupted gestures and does not swipe desktop entries', async ({ page, isMobile }) => {
  await page.goto('/e2e/fixtures/timeline-time.html');
  const assistant = page.locator('[data-entry-key="codex:2:assistant"]');
  if (isMobile) {
    const cdp = await drag(page, assistant, 100, 0, false);
    await expect(assistant.locator('.agent-entry-time')).toBeVisible();
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
    await expect(assistant.locator('.agent-entry-time')).toBeHidden();
  } else {
    const box = (await assistant.boundingBox())!;
    await page.mouse.move(box.x + 60, box.y + 30);
    await page.mouse.down();
    await page.mouse.move(box.x + 180, box.y + 30);
    await page.mouse.up();
    await expect(assistant.locator('.agent-entry-time')).toBeHidden();
  }
  await expect(page.getByText('Runtime notice', { exact: true })).toHaveCount(1);
  await expect(page.getByText('Wait up to 15 seconds (requested)', { exact: true }).first()).toBeVisible();
  await expect(page.locator('[data-entry-key="codex:4:invalid"] time')).toHaveCount(0);
});

test('reveals tool time without activating its disclosure', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'Touch gesture');
  await page.goto('/e2e/fixtures/timeline-time.html');
  const row = page.locator('[data-entry-key="codex:3:sleep"]');
  const toggle = row.locator('.agent-tool-toggle');
  await drag(page, toggle, 120);
  await expect(row.locator('.agent-entry-time')).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
});

test.describe('local calendar date', () => {
  test.use({ timezoneId: 'America/Los_Angeles' });
  test('uses the device timezone across a date boundary', async ({ page, isMobile }) => {
    await page.goto('/e2e/fixtures/timeline-time.html');
    const row = page.locator('[data-entry-key="codex:1:user"]');
    if (isMobile) {
      await drag(page, row, -120);
      const time = row.locator('.agent-entry-time');
      await expect(time).toBeVisible();
      await expect(time).toContainText('17/09/2026');
      await expect(time).toContainText('19:11:17');
    } else {
      // A bubble says its time on hover; the date is in its label and on the day line.
      await row.hover();
      const time = row.locator('.agent-bubble-time');
      await expect(time).toHaveText('19:11:17');
      await expect(time).toHaveAttribute('aria-label', '17/09/2026 19:11:17 (local time)');
      await expect(page.locator('.agent-day-separator').first()).toHaveAttribute('aria-label', /17 Sept|Sep 17|17 Sep/);
    }
  });
});


test('desktop step titles show local time, bubbles show it on hover, and a double click toggles every time together', async ({ page, isMobile }, testInfo) => {
  test.skip(isMobile, 'Desktop titles');
  await page.goto('/e2e/fixtures/timeline-time.html');
  const user = page.locator('[data-entry-key="codex:1:user"]');
  const narration = page.locator('[data-entry-key="codex:2:assistant"]');
  const reasoning = page.locator('[data-entry-key$=":reasoning"]');
  const userTime = user.locator('.agent-bubble-time');
  await expect(reasoning.locator('.agent-title-time')).toHaveText('18/09/2026 10:11:17');
  await expect(userTime).toHaveText('10:11:17');
  await expect(userTime).toHaveAttribute('aria-label', '18/09/2026 10:11:17 (local time)');
  await expect(userTime).toHaveCSS('opacity', '0');
  await user.hover();
  await expect(userTime).toHaveCSS('opacity', '1');
  const title = reasoning.locator('.agent-time-title-label').filter({ visible: true });
  await title.dblclick({ delay: 120 });
  await expect(page.locator('.agent-title-time:visible')).toHaveCount(0);
  await expect(userTime).toBeHidden();
  await expect(narration.locator('.agent-bubble-time')).toBeHidden();
  // Another timeline follows the same choice.
  await page.getByRole('button', { name: 'Open Side conversation' }).click();
  const side = page.locator('[data-entry-key="codex:1:side"]');
  await expect(side).toBeVisible();
  await expect(side.locator('.agent-bubble-time')).toBeHidden();
  await title.dblclick({ delay: 120 });
  await expect(side.locator('.agent-bubble-time')).toBeVisible();
  await expect(userTime).toBeVisible();
  await expect(reasoning.locator('.agent-title-time')).toBeVisible();
  // Alt+T from inside a message toggles every time; a streaming update keeps the choice.
  await narration.getByRole('link', { name: 'Open details' }).focus();
  await page.keyboard.press('Alt+t');
  await expect(userTime).toBeHidden();
  await expect(reasoning.locator('.agent-title-time')).toBeHidden();
  await page.getByRole('button', { name: 'Update message' }).click();
  await expect(narration).toContainText('Streaming update');
  await expect(narration.locator('.agent-bubble-time')).toBeHidden();
  await title.dblclick({ delay: 120 });
  await expect(narration.locator('.agent-bubble-time')).toBeVisible();
  await expect(userTime).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('desktop-local-time.png') });
});

test('double clicking a tool title changes time without changing disclosure', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Desktop titles');
  await page.goto('/e2e/fixtures/timeline-time.html');
  for (const id of ['sleep', 'wait', 'reasoning', 'error']) {
    const row = page.locator(`[data-entry-key$=":${id}"]`);
    const toggle = row.locator('button[aria-expanded]').first();
    const title = row.locator('.agent-time-title-label');
    await expect(row.locator('.agent-title-time')).toBeVisible();
    await title.dblclick({ delay: 120 });
    await expect(row.locator('.agent-title-time')).toBeHidden();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    // A real single click still opens details after double-click arbitration.
    await title.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await title.dblclick({ delay: 120 });
    await expect(row.locator('.agent-title-time')).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await toggle.focus();
    await page.keyboard.press('Alt+t');
    await expect(row.locator('.agent-title-time')).toBeHidden();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Enter');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await page.keyboard.press('Alt+t');
    await expect(row.locator('.agent-title-time')).toBeVisible();
  }
  await page.getByRole('link', { name: '/root/research', exact: true }).click();
  await expect(page).toHaveURL(/#research$/);
});

test('timestamps follow the desktop breakpoint without affecting mobile titles', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Desktop viewport resizing');
  await page.goto('/e2e/fixtures/timeline-time.html');
  const row = page.locator('[data-entry-key$=":reasoning"]');
  const bubble = page.locator('[data-entry-key="codex:1:user"]');
  for (const width of [1440, 1181, 1180, 844, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    if (width > 1180) {
      await expect(row.locator('.agent-title-time')).toBeVisible();
      await expect(bubble.locator('.agent-bubble-time')).toBeVisible();
    } else {
      await expect(row.locator('.agent-title-time')).toBeHidden();
      await expect(bubble.locator('.agent-bubble-time')).toBeHidden();
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
});

test('uses one native swipe listener per timeline as history grows', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'Touch gesture');
  await page.addInitScript(() => {
    const add = EventTarget.prototype.addEventListener;
    (window as any).swipeListeners = 0;
    EventTarget.prototype.addEventListener = function (type: string, ...args: any[]) {
      if (type === 'touchmove' && this instanceof Element && this.matches('.agent-timeline-entry, .agent-timeline-entries')) (window as any).swipeListeners++;
      return (add as any).call(this, type, ...args);
    };
  });
  await page.goto('/e2e/fixtures/timeline-time.html');
  await expect(page.locator('.agent-timeline-entry')).toHaveCount(17);
  expect(await page.evaluate(() => (window as any).swipeListeners)).toBe(1);
  await page.getByRole('button', { name: 'Open Side conversation' }).click();
  await expect(page.locator('[data-entry-key="codex:1:side"]')).toBeVisible();
  expect(await page.evaluate(() => (window as any).swipeListeners)).toBe(2);
});

test('keeps Edit from this message beside the message for a mouse on a narrow desktop window', async ({ page, isMobile }) => {
  test.skip(isMobile, 'A touch screen edits from the swipe.');
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto('/e2e/fixtures/timeline-time.html?edit=1');
  const user = page.locator('[data-entry-key="codex:1:user"]');
  await user.hover();
  const button = user.getByRole('button', { name: 'Edit from this message' }).filter({ visible: true });
  await expect(button).toBeVisible();
  await button.click();
  await expect(page.getByTestId('edits')).toHaveText('1');
});
