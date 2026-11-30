// Component projects: webkit-desktop, orchard-phone-webkit
import { expect, test, type Page } from '@playwright/test';

// The Chats roster at 390, 768 and 1440: every row is two lines of one height; the name is never cut by a tag (role, label, chief) or a star, which
// belong to the sentence line and give way before the sentence does; the time sits on the name's line; an empty roster offers to start an assistant.
const ROSTER = '/e2e/fixtures/assistant-conversation.html?layout=bot&mode=bot&section=notes&bot=chief&pending=none&longTags=1&assistants=6';
const widths = [390, 768, 1440];

/** The roster is the home of a phone; its conversation covers it until the reader goes back. */
async function openRoster(page: Page) {
  await page.goto(ROSTER);
  const back = page.getByRole('button', { name: 'Back to chats' });
  if (await back.isVisible()) await back.click();
}
const rows = (page: Page) => page.locator('.lab-bot-roster-list .lab-bot-chats .lab-bot-row');

for (const width of widths) {
  test(`shows no truncated name and rows of one height at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await openRoster(page);
    await expect(rows(page).first()).toBeVisible();
    const measured = await rows(page).evaluateAll(nodes => nodes.map(row => {
      const name = row.querySelector<HTMLElement>('.lab-bot-name')!, tags = row.querySelector<HTMLElement>('.lab-bot-tags'), time = row.querySelector<HTMLElement>('.lab-bot-time');
      const rect = (node: Element | null) => node?.getBoundingClientRect();
      return { name: name.textContent, cut: name.scrollWidth > name.clientWidth, height: Math.round(row.getBoundingClientRect().height),
        tagsBelowName: tags ? rect(tags)!.top >= rect(name)!.bottom - 2 : true, timeAfterName: time && time.getClientRects().length ? rect(time)!.left >= rect(name)!.right - 1 : true,
        withinRow: name.getBoundingClientRect().right <= row.getBoundingClientRect().right };
    }));
    expect(measured.length).toBeGreaterThanOrEqual(6);
    for (const row of measured) {
      expect(row.cut, `${row.name} is cut`).toBe(false);
      expect(row.tagsBelowName, `${row.name}'s tags share its line`).toBe(true);
      expect(row.timeAfterName).toBe(true);
      expect(row.withinRow).toBe(true);
    }
    // Rows with a message, a state sentence or nothing yet are one height, so the list never jumps.
    expect(new Set(measured.map(row => row.height)).size).toBe(1);
    expect(measured[0]!.height).toBeGreaterThanOrEqual(64);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  });
}

test('marks the primary assistant with a star after its name, and puts a long label on the sentence line', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await openRoster(page);
  const chief = rows(page).filter({ has: page.locator('[data-primary]') });
  await expect(chief).toHaveCount(1);
  const [name, star] = await chief.evaluate(row => [row.querySelector('.lab-bot-name')!.getBoundingClientRect(), row.querySelector('[data-primary]')!.getBoundingClientRect()].map(box => ({ left: box.left, right: box.right })));
  expect(star!.left).toBeGreaterThanOrEqual(name!.right - 1);
  const builder = rows(page).filter({ hasText: 'Builder' });
  await expect(builder.locator('.lab-bot-tags')).toContainText('Release engineering');
  await expect(builder.locator('.lab-bot-title .lab-bot-label')).toHaveCount(0);
});

test('offers to start an assistant from an empty roster', async ({ page }) => {
  await page.goto('/e2e/fixtures/assistant-conversation.html?layout=bot&mode=bot&roster=empty');
  const back = page.getByRole('button', { name: 'Back to chats' });
  if (await back.isVisible()) await back.click();
  const action = page.getByRole('button', { name: 'Start an assistant' });
  await expect(action).toBeVisible();
  await expect(page.locator('.lab-bot-roster-list .orchard-empty-title')).toBeVisible();
});

for (const width of [390, 1440]) {
  test(`an ask's words sit under its bot's name, and a role tag is never cut, at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await openRoster(page);
    const row = page.locator('.lab-bot-member', { has: page.locator('.lab-bot-ask') }).first();
    // A phone's roster slides in: measure once it rests.
    let previous = Number.NaN;
    await expect.poll(async () => { const x = (await row.boundingBox())!.x; const rested = x === previous; previous = x; return rested; }).toBe(true);
    const name = (await row.locator('.lab-bot-name').boundingBox())!;
    const words = (await row.locator('.lab-bot-ask > span').boundingBox())!;
    expect(Math.abs(words.x - name.x), 'the ask text and the name start on one edge').toBeLessThanOrEqual(1);
    // A role is cut only when it alone is wider than the line, never to make room for the message.
    for (const tag of await page.locator('.lab-bot-tags').all()) expect(await tag.evaluate(node => node.scrollWidth <= node.clientWidth + 1 || node.clientWidth >= node.parentElement!.clientWidth - 1), 'a tag shows whole').toBe(true);
  });
}
