// Component projects: webkit-desktop, orchard-phone-webkit
import { expect, test, type Locator, type Page } from '@playwright/test';

// The conversation column: bookkeeping events fold into one Activity line on the bubbles' left edge, the goal and the team page are banners in
// the column's flow that never cover a message (at the top, the middle and the foot of the conversation), "Back to latest" is a row of its own
// that no message passes under, delegated answers are bubbles, and the send button is the one accent when there is something to send.
const PAGE = '/e2e/fixtures/assistant-conversation.html?layout=bot&mode=bot&section=notes&bot=chief&pending=none&events=1&pages=1&goal=active';

const scroller = (page: Page) => page.locator('[data-workbench-mode="bot"] .lab-timeline-scroll:visible');
const box = async (locator: Locator) => (await locator.boundingBox())!;
/** Scrolls the conversation to a fraction of its history: 0 is the foot (the latest message), 1 the top. */
const scrollTo = (page: Page, fraction: number) => scroller(page).evaluate((node, fractionOfHistory) => {
  node.dispatchEvent(new WheelEvent('wheel', { deltaY: -1, bubbles: true, cancelable: true }));
  node.scrollTop = -fractionOfHistory * (node.scrollHeight - node.clientHeight);
  node.dispatchEvent(new Event('scroll'));
}, fraction);

test('folds the events before the first message into one Activity line on the bubbles\' left edge', async ({ page }) => {
  await page.goto(PAGE);
  await expect(scroller(page).locator('[data-entry-key]').first()).toBeAttached();
  await scrollTo(page, 1);
  const groups = scroller(page).locator('.orchard-activity-group');
  await expect(groups).toHaveCount(1);
  const toggle = groups.locator('.orchard-disclosure-button');
  await expect(toggle).toHaveText('4 background events');
  // Nothing before the first message is another line.
  const beforeFirstMessage = await scroller(page).evaluate(node => {
    // The earlier sessions of the chain come first in the scroll; this conversation starts after them.
    const entries = [...node.querySelectorAll<HTMLElement>('.agent-timeline-entry')].filter(entry => !entry.dataset.entryKey?.startsWith('earlier-'));
    const first = entries.findIndex(entry => entry.querySelector('.agent-message'));
    return entries.slice(0, first).filter(entry => entry.querySelector('.orchard-activity-group, [data-standing-version], [data-routine], [data-item-change], [data-message-ids]')).length;
  });
  expect(beforeFirstMessage).toBe(1);
  const events = scroller(page).locator('[data-standing-version], [data-routine], [data-item-change], [data-message-ids]');
  await expect(events).toHaveCount(0);
  // The line, the work line and the answer bubbles start on one left edge (the avatar column and its gap).
  const bubble = scroller(page).locator('.orchard-bubble-row[data-from="theirs"] .orchard-bubble').first();
  await bubble.scrollIntoViewIfNeeded();
  const edge = (await box(bubble)).x;
  expect(Math.abs((await box(toggle)).x - edge)).toBeLessThanOrEqual(2);
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(events.locator('summary')).toHaveText(['Standing instructions updated', 'Routine "Morning briefing" is due', 'Item "Track main" changed', 'Message from Reviewer']);
  await toggle.click();
  await expect(events).toHaveCount(0);
});

test('shows a delegated answer as a bubble with the bot\'s avatar and the question quoted', async ({ page }) => {
  await page.goto(PAGE);
  const answer = scroller(page).locator('.agent-answer');
  await answer.scrollIntoViewIfNeeded();
  await expect(answer.locator('.orchard-bubble-avatar svg')).toBeVisible();
  await expect(answer.locator('.agent-answer-head')).toHaveText('Reviewer answered');
  await expect(answer.locator('.agent-ask-quote')).toContainText('Is the third fix safe to ship on Friday?');
  const [bubble, column] = [await box(answer.locator('.orchard-bubble')), await box(scroller(page))];
  expect(bubble.x + bubble.width).toBeLessThanOrEqual(column.x + column.width);
});

for (const [name, fraction] of [['top', 1], ['middle', 0.5], ['foot', 0]] as const) {
  test(`keeps the goal and team page banners above the messages, never over one, at the ${name} of the conversation`, async ({ page }) => {
    await page.goto(PAGE);
    await expect(scroller(page).locator('[data-entry-key]').first()).toBeAttached();
    await scrollTo(page, fraction);
    const pins = page.locator('[data-pinned-lines]');
    await expect(pins).toBeVisible();
    const [pinBox, scrollBox] = [await box(pins), await box(scroller(page))];
    // In the column's flow: the banners end where the scrolling timeline begins.
    expect(pinBox.y + pinBox.height).toBeLessThanOrEqual(scrollBox.y + 1);
    // Whatever is under the banners' own area is the banners: no message is drawn there.
    const covered = await page.evaluate(() => {
      const pin = document.querySelector('[data-pinned-lines]')!, area = pin.getBoundingClientRect();
      let other = 0;
      for (let x = area.left + 4; x < area.right - 4; x += 24) for (let y = area.top + 2; y < area.bottom - 2; y += 8) if (document.elementFromPoint(x, y)?.closest('.agent-timeline-entry, .agent-remote-surface')) other++;
      return other;
    });
    expect(covered).toBe(0);
    // The goal then the page, one 40 px row each (44 on a touch screen), each in one line.
    const heights = await pins.locator('.orchard-pinned-banner-bar').evaluateAll(bars => bars.map(bar => Math.round(bar.getBoundingClientRect().height)));
    expect(heights).toHaveLength(2);
    for (const height of heights) expect([40, 44]).toContain(height);
  });
}

test('keeps a long goal to one line inside the column, with its actions in reach', async ({ page }) => {
  await page.goto(PAGE.replace('goal=active', 'goal=long'));
  const goal = page.locator('[data-goal-line]');
  await expect(goal).toBeVisible();
  const [goalBox, scrollBox] = [await box(goal), await box(scroller(page))];
  expect(goalBox.width).toBeLessThanOrEqual(scrollBox.width + 1);
  for (const button of await goal.getByRole('button').all()) {
    const rect = await box(button);
    expect(rect.x).toBeGreaterThanOrEqual(goalBox.x);
    expect(rect.x + rect.width).toBeLessThanOrEqual(goalBox.x + goalBox.width + 1);
  }
  await expect(goal.getByRole('button', { name: 'Pause' })).toBeVisible();
  const objective = goal.locator('.orchard-pinned-banner-title');
  expect(await objective.evaluate(node => node.scrollWidth > node.clientWidth)).toBe(true);
});

test('opens the team page in a bounded panel on a desktop and a sheet on a phone, and leaves the conversation where it was', async ({ page, isMobile }) => {
  await page.goto(PAGE);
  await expect(scroller(page).locator('[data-entry-key]').first()).toBeAttached();
  const lastBefore = await scroller(page).evaluate(node => (node.querySelector('.agent-timeline-entries')!.lastElementChild as HTMLElement).getBoundingClientRect().bottom - node.getBoundingClientRect().bottom);
  await page.getByRole('button', { name: 'Show page' }).click();
  const body = page.locator('.orchard-pinned-banner-body');
  await expect(body.locator('table')).toBeVisible();
  const viewport = page.viewportSize()!;
  const bodyBox = await box(body);
  if (isMobile || viewport.width <= 600) {
    expect(bodyBox.height).toBeGreaterThanOrEqual(viewport.height - 1);
    await expect(page.locator('.orchard-pinned-banner-sheet-head')).toBeVisible();
    await page.locator('.orchard-pinned-banner-sheet-head').getByRole('button', { name: 'Hide page' }).click();
  } else {
    expect(bodyBox.height).toBeLessThanOrEqual(viewport.height * 0.5);
    // The page's own first heading is not repeated under the banner that says its title.
    await expect(body.locator('h1')).toHaveCount(0);
    expect((await box(scroller(page))).height).toBeGreaterThan(200);
    const lastNow = await scroller(page).evaluate(node => (node.querySelector('.agent-timeline-entries')!.lastElementChild as HTMLElement).getBoundingClientRect().bottom - node.getBoundingClientRect().bottom);
    expect(lastNow).toBe(lastBefore);
    await page.getByRole('button', { name: 'Hide page' }).click();
  }
  await expect(body).toHaveCount(0);
});

test('shows Back to latest as a centred pill just above the composer, and moves no line when it appears', async ({ page }) => {
  await page.goto(PAGE);
  await expect(page.getByRole('button', { name: 'Back to latest' })).toHaveCount(0);
  await scrollTo(page, 0.5);
  const button = page.getByRole('button', { name: 'Back to latest' });
  await expect(button).toBeVisible();
  const [buttonBox, scrollBox] = [await box(button), await box(scroller(page))];
  // Inside the foot of the timeline, 8 px above the composer, which it does not touch.
  expect(buttonBox.y + buttonBox.height).toBeLessThanOrEqual(scrollBox.y + scrollBox.height + 1);
  expect(buttonBox.y + buttonBox.height).toBeGreaterThan(scrollBox.y + scrollBox.height - 20);
  const composer = await box(page.getByTestId('prompt-input'));
  expect(buttonBox.y + buttonBox.height).toBeLessThanOrEqual(composer.y + 1);
  expect(Math.abs(buttonBox.x + buttonBox.width / 2 - (scrollBox.x + scrollBox.width / 2))).toBeLessThanOrEqual(2);
  expect(Math.round(scrollBox.height)).toBe(Math.round((await box(scroller(page))).height));
  await button.click();
  await expect(button).toHaveCount(0);
});

test('draws the send button in the one accent when there is a message to send, and quiet when there is none', async ({ page }) => {
  await page.goto(PAGE);
  const send = page.getByTestId('prompt-submit');
  const brand = await page.evaluate(() => { const probe = document.createElement('span'); probe.style.color = 'var(--orchard-brand)'; document.body.append(probe); const color = getComputedStyle(probe).color; probe.remove(); return color; });
  await expect(send).toBeDisabled();
  expect(await send.evaluate(node => getComputedStyle(node).backgroundColor)).not.toBe(brand);
  const input = page.getByTestId('prompt-input');
  await input.click();
  await input.pressSequentially('Ship it');
  await expect(send).toBeEnabled();
  await expect.poll(() => send.evaluate(node => getComputedStyle(node).backgroundColor)).toBe(brand);
});

test('the tab that hides the composer is not a chevron at rest and never touches the composer\'s border', async ({ page, isMobile }) => {
  await page.goto(PAGE);
  const toggle = page.locator('[data-workbench-mode="bot"] .lab-composer-toggle');
  const capsule = page.locator('[data-workbench-mode="bot"] .agent-composer-capsule');
  await expect(capsule).toBeVisible();
  // At rest (the conversation is at its end, nobody is in the composer) it is not drawn.
  await expect(toggle).toHaveCSS('opacity', '0');
  await page.locator('[data-workbench-mode="bot"] .agent-composer-capsule textarea, [data-workbench-mode="bot"] .agent-composer-capsule [contenteditable]').first().focus();
  await expect(toggle).toHaveCSS('opacity', '1');
  const [tab, frame] = [await box(toggle), await box(capsule)];
  expect(tab.y + tab.height, isMobile ? 'on a phone' : 'on a desktop').toBeLessThanOrEqual(frame.y);
});

test('a focus ring shows for the keyboard only: a control the page focuses itself shows none, and Tab brings it back', async ({ page }) => {
  await page.goto(PAGE);
  await expect(page.locator('html')).toHaveAttribute('data-input-modality', 'pointer');
  const send = page.locator('[data-workbench-mode="bot"] .lab-bot-back, [data-workbench-mode="bot"] button').first();
  await send.focus();
  expect(await send.evaluate(node => getComputedStyle(node).outlineStyle)).toBe('none');
  await page.keyboard.press('Tab');
  await expect(page.locator('html')).toHaveAttribute('data-input-modality', 'keyboard');
  const ringed = await page.evaluate(() => { const active = document.activeElement!; return getComputedStyle(active).outlineStyle !== 'none' || active.matches('input, textarea, [contenteditable]'); });
  expect(ringed).toBe(true);
});
