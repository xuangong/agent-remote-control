// Component projects: webkit-mobile-viewport, orchard-phone-webkit
import { expect, test, type Page } from '@playwright/test';

// A bot's routines in its details and the unattended work settings (routines design 10): the rows read as schedule, next run, who set it and
// the last run; the person tests, pauses and deletes by pointer or keyboard, makes a routine from the form, and sets the budget, at any width
// without the page scrolling sideways.
const actions = (page: Page) => page.evaluate(() => (window as unknown as { routineActions: unknown[] }).routineActions);
const fitsWidth = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth
  && [...document.querySelectorAll('.lab-routines-list li, .lab-setting-section form, .orchard-table-wrap')].every(row => row.getBoundingClientRect().right <= innerWidth + 1));

test('reads each routine as a card (name, status, schedule and next run, last run), and acts on it from one button and a menu', async ({ page }, testInfo) => {
  await page.goto('/e2e/fixtures/routines.html');
  const routines = page.getByRole('main', { name: 'Routines' });
  const row = (name: string) => routines.locator(`li[data-routine="${name}"]`);
  const menu = async (name: string, item: string) => { await row(name).getByRole('button', { name: /^More actions/ }).click(); await page.getByRole('menuitem', { name: item, exact: true }).click(); };
  await expect(row('Morning check')).toContainText('Weekdays at 08:30');
  await expect(row('Morning check')).toContainText('Over budget until the period ends');
  await expect(row('Morning check').locator('.orchard-badge')).toHaveText('Active');
  await expect(row('Morning check')).toContainText('2 missed runs included');
  await expect(row('Weekly summary').locator('.orchard-badge')).toHaveText('Paused');
  await expect(row('Deploy failed')).toContainText('2 events waiting');
  await expect(row('Deploy failed')).toContainText('Anyone with its address can start this');
  await expect(routines.locator('li[data-routine^="Look at the failing build"]')).toContainText('skipped: over budget');
  // One visible action and the menu; the automatic routine offers neither Edit nor Delete.
  await expect(row('Morning check').getByRole('button')).toHaveText(['Run test', '']);
  await row('work').getByRole('button', { name: /^More actions/ }).click();
  await expect(page.getByRole('menuitem')).toHaveText(['Pause', 'History']);
  await page.keyboard.press('Escape');
  await expect(row('work')).toContainText('Looks every 40 min while nothing changes');
  await expect(row('work').locator('[data-work-cost]')).toHaveText(/^Cost: today ≈ \$0\.019 · this month ≈ \$0\.019$/);
  await expect(row('work').locator('.lab-routine-last')).toContainText('skipped: nothing to look at');
  expect(await fitsWidth(page)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('routines.png'), fullPage: true });

  await routines.getByRole('switch', { name: "Pause this bot's unattended work" }).click();
  await row('Morning check').getByRole('button', { name: 'Run test', exact: true }).click();
  await menu('Morning check', 'History');
  await expect(row('Morning check').getByRole('region', { name: 'History' })).toContainText('Set by the bot');
  await expect(row('Morning check').locator('ol li')).toHaveCount(3);
  await row('Weekly summary').getByRole('button', { name: /^More actions/ }).focus();
  await page.keyboard.press('Enter');
  await page.getByRole('menuitem', { name: 'Resume', exact: true }).click();
  await expect(row('Weekly summary').locator('.orchard-badge')).toHaveText('Active');
  // Delete is last in the menu and asks first. The keyboard picks it: a pointer scroll would close a menu opened at the foot of the page.
  const deleteFrom = async () => {
    await row('Quarter check').scrollIntoViewIfNeeded();
    await row('Quarter check').getByRole('button', { name: /^More actions/ }).click();
    await expect(page.getByRole('menuitem').last()).toHaveText('Delete');
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
  };
  await deleteFrom();
  await expect(page.getByRole('heading', { name: 'Delete “Quarter check”?' })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(row('Quarter check')).toHaveCount(1);
  await deleteFrom();
  await page.locator('dialog footer').getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(row('Quarter check')).toHaveCount(0);
  expect(await actions(page)).toEqual([{ pauseBot: true }, { test: 'Morning check' }, { pause: ['Weekly summary', false] }, { remove: 'Quarter check' }]);
  expect(await fitsWidth(page)).toBe(true);
});

test('makes a routine from the form with native fields, from the keyboard, and says when there are none', async ({ page }) => {
  await page.goto('/e2e/fixtures/routines.html?empty');
  const routines = page.getByRole('main', { name: 'Routines' });
  await expect(routines.getByText('No routines yet')).toBeVisible();
  await routines.getByRole('button', { name: 'New routine', exact: true }).click();
  const form = routines.getByRole('form', { name: 'New routine' });
  await form.getByLabel('Name').fill('Standup');
  await form.getByLabel('When').selectOption('daily');
  await form.getByLabel('Time').fill('09:15');
  await expect(form.getByLabel('Model').locator('option')).toHaveText(["Bot's own model", 'Default', 'Sonnet', 'Haiku']);
  await form.getByLabel('Model').selectOption('haiku');
  await form.getByLabel('What to do').fill('Summarise yesterday.');
  expect(await fitsWidth(page)).toBe(true);
  await form.getByLabel('Name').press('Enter');
  await expect(routines.locator('li[data-routine="Standup"]')).toContainText('Every day at 09:15');
  expect(await actions(page)).toEqual([{ save: { name: 'Standup', schedule: { kind: 'daily', time: '09:15' }, prompt: 'Summarise yesterday.', model: 'haiku' } }]);
});

test('makes a webhook routine with a warning, shows its address once with Copy, and replaces it from the row', async ({ page }, testInfo) => {
  await page.goto('/e2e/fixtures/routines.html?empty');
  const routines = page.getByRole('main', { name: 'Routines' });
  await routines.getByRole('button', { name: 'New routine', exact: true }).click();
  const form = routines.getByRole('form', { name: 'New routine' });
  await expect(form.getByLabel('When').locator('option')).toHaveText(['Every few minutes', 'Every day', 'On days', 'Once', 'After quiet', 'When a webhook is called']);
  await form.getByLabel('Name').fill('Deploy failed');
  await form.getByLabel('When').selectOption('event');
  await expect(form.getByRole('status')).toContainText('full permissions');
  expect(await fitsWidth(page)).toBe(true);
  await form.getByLabel('What to do').fill('Triage it.');
  await form.getByRole('button', { name: 'Save', exact: true }).click();
  const row = routines.locator('li[data-routine="Deploy failed"]');
  await expect(row).toContainText('When its webhook is called');
  await expect(row).toContainText('read-only');
  await expect(row.getByRole('group', { name: 'Webhook address' }).getByRole('textbox')).toHaveValue('https://relay.example/hooks/ns/abc123abc123.' + 'y'.repeat(43));
  expect(await fitsWidth(page)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('webhook.png'), fullPage: true });
  await row.getByRole('button', { name: /^More actions/ }).click();
  await page.getByRole('menuitem', { name: 'New address', exact: true }).click();
  await expect(row.getByRole('group', { name: 'Webhook address' }).getByRole('textbox')).toHaveValue(new RegExp('x'.repeat(43)));
  expect((await actions(page)).length).toBe(2);
});

test('shows the budget, what was used, the cap reached and the provider window, and saves the caps', async ({ page }, testInfo) => {
  await page.goto('/e2e/fixtures/routines.html?settings');
  const settings = page.getByRole('main', { name: 'Unattended work' });
  await expect(settings.getByRole('table', { name: 'Today' }).getByRole('cell', { name: '≈ $5.40' })).toBeVisible();
  await expect(settings.getByText('Limit reached: all bots, today')).toBeVisible();
  await expect(settings.getByText('No price for: my-local-model')).toBeVisible();
  await expect(settings.getByText('claude: resumes')).toBeVisible();
  expect(await fitsWidth(page)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('unattended.png'), fullPage: true });
  const budget = settings.getByRole('form', { name: 'Budget' });
  await expect(budget.getByLabel('Per day')).toHaveValue('5');
  await budget.getByLabel('Per month').fill('80');
  await budget.getByLabel('Per month').press('Enter');
  await settings.getByRole('button', { name: 'Allow $5 more today' }).click();
  await expect.poll(() => actions(page)).toEqual([{ action: 'set_unattended', patch: { budget: { perDay: 5, perMonth: 80 } } }, { action: 'set_unattended', patch: { allowMoreToday: 5 } }]);
});

test('shows the work routine\'s runs with their outcomes and cost in History, without sideways scroll', async ({ page }, testInfo) => {
  await page.goto('/e2e/fixtures/routines.html');
  const row = page.getByRole('main', { name: 'Routines' }).locator('li[data-routine="work"]');
  await row.getByRole('button', { name: /^More actions/ }).click();
  await page.getByRole('menuitem', { name: 'History', exact: true }).click();
  const lines = row.getByRole('region', { name: 'History' }).locator('ol li');
  await expect(lines).toHaveCount(4);
  await expect(lines.nth(0)).toContainText('skipped: nothing to look at');
  await expect(lines.nth(1)).toContainText('woke the bot · ≈ $0.017');
  await expect(lines.nth(2)).toContainText('checked, nothing needed · ≈ $0.002');
  expect(await fitsWidth(page)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('work-history.png'), fullPage: true });
});

test.describe('in Chinese', () => {
  test.use({ locale: 'zh-CN' });
  test('shows the work routine\'s interval, cost and outcomes in Chinese', async ({ page }, testInfo) => {
    await page.goto('/e2e/fixtures/routines.html');
    const row = page.getByRole('main').locator('li[data-routine="work"]');
    await expect(row).toContainText('无变化时每 40 分钟查看一次');
    await expect(row.locator('[data-work-cost]')).toContainText('费用：今天 ≈ $0.019 · 本月 ≈ $0.019');
    await expect(row.locator('.lab-routine-last')).toContainText('没有需要查看的变化');
    await row.getByRole('button', { name: /./ }).last().click();
    await page.getByRole('menuitem').nth(1).click();
    await expect(row.locator('.lab-routine-history')).toContainText('已唤醒机器人');
    expect(await fitsWidth(page)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath('work-zh.png'), fullPage: true });
  });
});

test('a missing receipt stays visible after an overlap and can be paused without replay', async ({ page }, testInfo) => {
  await page.goto('/e2e/fixtures/routines.html?missing&panel=320');
  const row = page.locator('li[data-routine="Inspection"]');
  await expect(row.locator('.orchard-badge')).toHaveText('Needs review');
  await expect(row.getByRole('status')).toContainText('c_0123456789abcdef');
  await expect(row.getByRole('status')).toContainText('team-status');
  await expect(row.getByRole('button', { name: 'Run test' })).toBeDisabled();
  await expect(row.locator('.lab-routine-last')).toContainText('Run 2');
  expect(await fitsWidth(page)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('missing.png'), fullPage: true });
  await row.getByRole('button', { name: /^More actions/ }).click();
  await page.getByRole('menuitem', { name: 'Pause', exact: true }).click();
  await expect(row.locator('.orchard-badge')).toHaveText('Paused');
  await expect(row.getByRole('status')).toContainText('c_0123456789abcdef');
  expect(await actions(page)).toEqual([{ pause: ['Inspection', true] }]);
});
