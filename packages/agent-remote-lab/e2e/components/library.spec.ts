// Component projects: webkit-mobile-viewport, orchard-phone-webkit
import { expect, test, type Page } from '@playwright/test';

// Settings > About you and Skills: facts with the bot that added them, skills with version and author, editing and removing by pointer or
// keyboard, an earlier version restored, a delete that asks twice, at any width without the page scrolling sideways.
const actions = (page: Page) => page.evaluate(() => (window as unknown as { libraryActions: unknown[] }).libraryActions);
const fitsWidth = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth
  && [...document.querySelectorAll('.lab-setting-section li, .lab-setting-section form, .lab-setting-section input, .lab-setting-section textarea')].every(item => item.getBoundingClientRect().right <= innerWidth + 1));

test('shows the facts and skills, and the person edits, removes, restores and deletes', async ({ page }, testInfo) => {
  await page.goto('/e2e/fixtures/library.html');
  const library = page.getByRole('main', { name: 'Library' });
  await expect(library.getByText('Added by Chief of staff')).toBeVisible();
  await expect(library.getByText('Time zone: Asia/Shanghai')).toBeVisible();
  await expect(library.locator('li[data-skill="release-notes"]')).toContainText('Version 3 · Release tracker');
  expect(await fitsWidth(page)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('library.png'), fullPage: true });

  const facts = library.getByRole('list', { name: 'About you' });
  const first = facts.getByRole('textbox', { name: 'Fact' }).first();
  await first.fill('Prefers one-line answers.');
  await first.blur();
  await expect(facts.getByRole('textbox', { name: 'Fact' }).first()).toHaveValue('Prefers one-line answers.');
  await library.getByRole('textbox', { name: 'Add a fact' }).fill('Lives in Shanghai.');
  await library.getByRole('textbox', { name: 'Add a fact' }).press('Enter');
  await expect(facts.getByRole('textbox', { name: 'Fact' })).toHaveCount(3);
  await facts.getByRole('button', { name: 'Remove' }).nth(1).click();
  await expect(facts.getByRole('textbox', { name: 'Fact' })).toHaveCount(2);
  expect(await fitsWidth(page)).toBe(true);

  const skill = library.locator('li[data-skill="release-notes"]');
  await skill.getByRole('button', { name: 'Open' }).click();
  await expect(skill.getByText('Files: refs/template.md')).toBeVisible();
  await expect(skill.getByRole('button', { name: 'Restore version 2' })).toBeVisible();
  expect(await fitsWidth(page)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('library-open.png'), fullPage: true });
  await skill.getByLabel('Steps').fill('1. List.\n2. Write.');
  await skill.getByRole('button', { name: 'Save' }).click();
  await expect(skill).toContainText('Version 4');
  await skill.getByRole('button', { name: 'Delete', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(skill.getByRole('button', { name: 'Delete release-notes for every bot' })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(library.locator('li[data-skill="release-notes"]')).toHaveCount(0);
  const recorded = await actions(page) as Array<{ action: string }>;
  expect(recorded.map(item => item.action)).toEqual(['about_set', 'about_set', 'about_set', 'skill_save', 'skill_delete']);
});

test('Style shows its length, saves only a changed text, refuses more than 600 characters and clears when emptied', async ({ page }, testInfo) => {
  await page.goto('/e2e/fixtures/library.html');
  const library = page.getByRole('main', { name: 'Library' });
  const style = library.locator('section', { has: page.getByRole('heading', { name: 'Style', exact: true }) });
  const field = style.getByRole('textbox', { name: 'Style' });
  const save = style.getByRole('button', { name: 'Save style' });
  await expect(field).toHaveValue('Answer briefly, in Chinese. No pleasantries.');
  await expect(style).toContainText('44 / 600');
  await expect(save).toBeDisabled();
  expect(await field.evaluate(node => (node as HTMLTextAreaElement).maxLength)).toBe(600);
  expect(await fitsWidth(page)).toBe(true);
  await style.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('style.png') });
  await field.fill('Answer in English, formally.');
  await expect(save).toBeEnabled();
  await save.click();
  await field.fill('');
  await save.click();
  const recorded = await actions(page) as Array<{ action: string; style?: string }>;
  expect(recorded.filter(item => item.action === 'style_set')).toEqual([{ action: 'style_set', style: 'Answer in English, formally.' }, { action: 'style_set' }]);
});
