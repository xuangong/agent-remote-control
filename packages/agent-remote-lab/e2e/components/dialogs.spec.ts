// Component projects: webkit-desktop, webkit-mobile-viewport, orchard-phone-webkit
import { expect, test, type Page } from '@playwright/test';

// The dialogs of the Workbench (New assistant, make a bot from a link, bind and unbind a workbench, the removal confirmation) are one Dialog: a
// centred window on a desktop, a sheet from the bottom edge on a phone, with Cancel first (plain) and the one action last.
const dialogs = [
  { name: 'new', title: 'New assistant', actions: ['Cancel', 'Start'], primary: 'Start' },
  { name: 'make-bot', title: 'Make Fix the failing build a bot?', actions: ['Cancel', 'Make bot'], primary: 'Make bot' },
  { name: 'held', title: 'A terminal still has this session', actions: ['Cancel', 'Take over here'], primary: 'Take over here' },
  { name: 'unbind', title: 'Unbind from the bot', actions: ['Cancel', 'Unbind'], destructive: 'Unbind' },
  { name: 'bind', title: 'Bind to a bot', actions: ['Cancel'] },
  { name: 'workbench', title: 'New workbench', actions: ['Cancel'] },
  { name: 'remove', title: 'Remove “Helper”?', actions: ['Cancel', 'Remove'], destructive: 'Remove' },
];
const events = (page: Page) => page.evaluate(() => (window as unknown as { dialogEvents: string[] }).dialogEvents);

for (const dialog of dialogs) {
  test(`${dialog.name}: a centred window on a desktop, a sheet on a phone, with Cancel first and the action last`, async ({ page }, testInfo) => {
    await page.goto(`/e2e/fixtures/dialogs.html?dialog=${dialog.name}`);
    const box = page.locator('dialog.orchard-dialog[open]');
    await expect(box.getByRole('heading', { name: dialog.title })).toBeVisible();
    const viewport = page.viewportSize()!, rect = (await box.boundingBox())!;
    if (viewport.width > 760) {
      expect(Math.abs(rect.x + rect.width / 2 - viewport.width / 2)).toBeLessThan(2);
      expect(Math.abs(rect.y + rect.height / 2 - viewport.height / 2)).toBeLessThan(2);
      expect(rect.y + rect.height).toBeLessThan(viewport.height - 24);
      expect(rect.width).toBeLessThanOrEqual(560);
    } else {
      expect(rect.x).toBeLessThanOrEqual(1);
      expect(rect.width).toBeGreaterThanOrEqual(viewport.width - 2);
      expect(rect.y + rect.height).toBeGreaterThanOrEqual(viewport.height - 1);
      await expect(box.locator('.orchard-dialog-grabber')).toBeVisible();
    }
    const buttons = box.locator('footer button');
    await expect(buttons).toHaveText(dialog.actions);
    await expect(buttons.first()).toHaveAttribute('data-variant', 'plain');
    if (dialog.primary) await expect(buttons.last()).toHaveAttribute('data-variant', 'primary');
    if (dialog.destructive) await expect(buttons.last()).toHaveAttribute('data-variant', 'destructive');
    // A label stays on one line and everything stays inside the window.
    const broken = await box.evaluate(node => [...node.querySelectorAll('button')].flatMap(button => {
      const range = document.createRange(); range.selectNodeContents(button);
      const lines = new Set([...range.getClientRects()].map(item => Math.round(item.top))).size, inner = button.getBoundingClientRect(), outer = node.getBoundingClientRect();
      return lines > 1 || inner.left < outer.left - 1 || inner.right > outer.right + 1 ? [button.textContent] : [];
    }));
    expect(broken).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath(`${dialog.name}.png`) });
    await page.keyboard.press('Escape');
    await expect(box).toHaveCount(0);
    expect(await events(page)).toEqual(['close']);
  });
}

test('New assistant is a form of labelled fields with the same box, and Start sends it', async ({ page }) => {
  await page.goto('/e2e/fixtures/dialogs.html?dialog=new');
  const box = page.locator('dialog.orchard-dialog[open]');
  const host = box.getByLabel('Host'), provider = box.getByLabel('Provider'), workspace = box.getByLabel('Workspace');
  await expect(workspace).toContainText('shop-web');
  const heights = await Promise.all([host, provider, workspace].map(async field => (await field.evaluate(node => node.closest('.orchard-control')!.getBoundingClientRect().height))));
  expect(new Set(heights.map(Math.round)).size).toBe(1);
  expect(await box.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await expect(box.getByRole('button', { name: 'Browse…' })).toBeVisible();
  await provider.selectOption({ label: 'Codex' });
  await box.getByRole('button', { name: 'Start', exact: true }).click();
  expect(await events(page)).toEqual(['provider:p2', 'start']);
});

test('New assistant starts its group on Ungrouped, or on the group it was opened from, and starts in the one chosen', async ({ page }) => {
  await page.goto('/e2e/fixtures/dialogs.html?dialog=new');
  const box = page.locator('dialog.orchard-dialog[open]');
  const group = box.getByLabel('Group');
  await expect(group).toHaveValue('');
  expect(await group.locator('option').allTextContents()).toEqual(['Research', 'Notes', 'Ungrouped']);
  await expect(box.locator('.lab-sheet-note')).toHaveText('Starts a session there, in the group you choose. You can move it to another group at any time.');
  await group.selectOption({ label: 'Notes' });
  await box.getByRole('button', { name: 'Start', exact: true }).click();
  expect(await events(page)).toEqual(['group:notes', 'start']);
  await page.goto('/e2e/fixtures/dialogs.html?dialog=new&group=research');
  await expect(page.locator('dialog.orchard-dialog[open]').getByLabel('Group')).toHaveValue('research');
});

test.describe('in Chinese', () => {
  test.use({ locale: 'zh-CN' });
  test('New assistant words its group field and note in Chinese', async ({ page }) => {
    await page.goto('/e2e/fixtures/dialogs.html?dialog=new&group=research');
    const box = page.locator('dialog.orchard-dialog[open]');
    await expect(box.getByLabel('分组')).toHaveValue('research');
    expect(await box.getByLabel('分组').locator('option').allTextContents()).toEqual(['Research', 'Notes', '未分组']);
    await expect(box.locator('.lab-sheet-note')).toHaveText('会在那里开始一段会话，放进你选的分组。随时可以移到别的分组。');
  });
});

test('Make bot asks for a name, with Cancel and the action in the shared styles, and confirms from the keyboard', async ({ page }) => {
  await page.goto('/e2e/fixtures/dialogs.html?dialog=make-bot');
  const box = page.locator('dialog.orchard-dialog[open]');
  await box.getByLabel('Name').fill('Builder');
  await box.getByLabel('Name').press('Enter');
  expect(await events(page)).toEqual(['make-bot']);
});

test('the unbind confirmation runs only on its action, and a bind choice names the bot', async ({ page }) => {
  await page.goto('/e2e/fixtures/dialogs.html?dialog=unbind');
  await page.locator('dialog footer').getByRole('button', { name: 'Cancel' }).click();
  expect(await events(page)).toEqual(['close']);
  await page.goto('/e2e/fixtures/dialogs.html?dialog=bind');
  await page.getByRole('button', { name: 'Release tracker' }).click();
  expect(await events(page)).toEqual(['bind:b2']);
});
