// Component projects: webkit-desktop
import { expect, test } from '@playwright/test';

// The tiles of a bot's workbench are called by the bot and by the sub-session, not by the generated nickname of their place in the Window.
test.skip(({ isMobile }) => isMobile, 'Tiles stand side by side on a desktop width.');

test("the main tile says the bot's name and a kept sub-session says its own", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/e2e/fixtures/window-tiles.html?tiles=3&workbench=1');
  const tiles = page.locator('.lab-window-workbench .lab-primary-group');
  await expect(tiles).toHaveCount(3);
  await expect(tiles.nth(0).locator('.lab-session-heading')).toContainText('Reviewer');
  await expect(tiles.nth(1).locator('.lab-session-heading')).toContainText('Fix the tests');
  const nicknames = ['Dango', 'Gummies', 'Nest', 'Pebbles', 'Hatch', 'Mochi', 'Bean', 'Puff', 'Sprout', 'Pudding', 'Acorn', 'Bun', 'Peach', 'Plum', 'Button', 'Marble', 'Muffin', 'Nori', 'Tofu', 'Biscuit', 'Berry', 'Cocoa', 'Taro', 'Cloud', 'Pinecone'];
  const headings = (await tiles.locator('.lab-session-heading').allInnerTexts()).slice(0, 2).join(' ');
  for (const nickname of nicknames) expect(headings).not.toContain(nickname);
});
