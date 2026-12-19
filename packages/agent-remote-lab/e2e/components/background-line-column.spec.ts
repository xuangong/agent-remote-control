// Component projects: webkit-desktop, webkit-mobile
import { expect, test, type Page } from '@playwright/test';

// The background-work line (conversation-column V22) stands in the conversation's column: its left and right edges are the message column's
// and the composer's, on a wide desktop, in a Window pane and on a phone, and its list of commands, a long one included, stays inside it.

interface Edges { left: number; right: number }
interface Column { line: Edges; list: Edges; messages: Edges; composer: Edges; titleOverflows: boolean }

/** The edges of every background line on screen, opened, beside the message column and the composer of its own conversation. */
async function columns(page: Page): Promise<Column[]> {
  const lines = page.locator('.agent-background-line:visible');
  await expect(lines.first()).toBeVisible();
  // Opening one pane's line may select that pane, and a pane may show its line once it is no longer the selected one: open each closed line until none is left.
  const closed = page.locator('.agent-background-line:visible:not([open]) > .agent-background-summary');
  for (let opened = 0; await closed.count() > 0 && opened < 4; opened += 1) await closed.first().click();
  await expect(closed).toHaveCount(0);
  for (const line of await lines.all()) await expect(line.locator('.agent-background-task')).toBeVisible();
  return lines.evaluateAll(nodes => nodes.map(node => {
    const edges = (element: Element | null | undefined) => { const box = element!.getBoundingClientRect(); return { left: Math.round(box.left), right: Math.round(box.right) }; };
    let conversation = node.parentElement;
    while (conversation && !conversation.querySelector('.lab-conversation-content')) conversation = conversation.parentElement;
    const title = node.querySelector('.agent-background-title') as HTMLElement;
    return { line: edges(node), list: edges(node.querySelector('.agent-background-list')), messages: edges(conversation?.querySelector('.lab-conversation-content')),
      composer: edges(conversation?.querySelector('.lab-composer-input-shell')), titleOverflows: title.scrollWidth > title.clientWidth + 1 };
  }));
}

function expectInColumn(found: Column[]) {
  expect(found.length).toBeGreaterThan(0);
  for (const column of found) {
    expect(column.line).toEqual(column.messages);
    expect(column.composer).toEqual(column.messages);
    expect(column.list.left).toBeGreaterThanOrEqual(column.messages.left);
    expect(column.list.right).toBeLessThanOrEqual(column.messages.right);
    expect(column.titleOverflows).toBe(false);
  }
}

test('in a bot\'s conversation the background line and its commands use the message column, wide desktop and phone', async ({ page, isMobile }) => {
  // Wide enough that the conversation's pane is wider than its column.
  if (!isMobile) await page.setViewportSize({ width: 1920, height: 1000 });
  await page.goto('/e2e/fixtures/assistant-conversation.html?layout=bot&mode=bot&section=notes&bot=chief&pending=none&background=1');
  await expect(page.locator('.lab-bot-conversation')).toBeVisible();
  expectInColumn(await columns(page));
});

test('in a Window pane the background line and its commands use the pane\'s message column', async ({ page, isMobile }) => {
  // The phone's Window shows only its selected pane, which this fixture's recorded transport leaves Syncing, so its line waits (V28); desktop measures the other pane.
  test.skip(isMobile, 'The phone is covered by the bot conversation above.');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/e2e/fixtures/window-tiles.html?tiles=2&background=1');
  expectInColumn(await columns(page));
});

test('an idle parent keeps its two live working children visible apart from waiting and saved children', async ({ page }) => {
  await page.goto('/e2e/fixtures/assistant-conversation.html?layout=bot&mode=bot&section=notes&bot=chief&empty=1&children=many');
  const line = page.locator('.agent-background-line:visible');
  await line.locator('summary').click();
  await expect(line.locator('[data-native-child]')).toHaveCount(2);
  await expect(line.locator('[data-native-child="child-0"]')).toBeVisible();
  await expect(line.locator('[data-native-child="child-1"]')).toBeVisible();
});

test('the last failed command keeps its result and elapsed seconds without a running indicator', async ({ page }) => {
  await page.goto('/e2e/fixtures/assistant-conversation.html?layout=bot&mode=bot&section=notes&bot=chief&empty=1&background=failed');
  const result = page.locator('.agent-background-results:visible');
  await expect(result.locator('summary')).toHaveText('Background work · Failed');
  await result.locator('summary').click();
  const row = result.locator('[data-status="failed"]');
  await expect(row).toContainText('sleep 7; exit 7');
  await expect(row).toContainText('7 s');
  await expect(page.locator('.agent-background-line:visible')).toHaveCount(0);
});
