import { act } from 'react';
import { expect, it } from 'vitest';
import { render } from '../../test/setup.js';
import { BotPauseRow } from './BotPauseRow.js';

const click = (element: Element | null | undefined) => act(async () => { (element as HTMLElement).click(); });

it("switches this bot's unattended work off and on from one settings row with one switch and one label", async () => {
  const calls: boolean[] = [];
  const container = await render(<BotPauseRow routines={{ botPaused: false, pauseBot: async paused => { calls.push(paused); } }} />);
  const row = container.querySelector('.lab-setting-row')!;
  // The name and its hint are the row's text; the switch carries the name for assistive technology and shows no second label.
  expect(row.querySelector('.lab-setting-text strong')?.textContent).toBe("Pause this bot's unattended work");
  expect(row.querySelector('.lab-setting-text small')?.textContent).toBe('Its routines and quiet reminders start nothing; the other bots go on.');
  expect(row.hasAttribute('data-switch')).toBe(true);
  expect(container.querySelectorAll('[role="switch"]')).toHaveLength(1);
  expect(container.querySelector('[role="switch"]')?.textContent).toBe("Pause this bot's unattended work");
  await click(container.querySelector('[role="switch"]'));
  expect(calls).toEqual([true]);
});

it('shows the switch as on while the bot is paused, and says when the change failed', async () => {
  const container = await render(<BotPauseRow routines={{ botPaused: true, pauseBot: async () => { throw new Error('no'); } }} />);
  expect(container.querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('true');
  await click(container.querySelector('[role="switch"]'));
  expect(container.querySelector('[role="alert"]')?.textContent).toBe('That did not work. Try again.');
});

it('shows nothing where the bot cannot be paused', async () => {
  const container = await render(<BotPauseRow routines={{}} />);
  expect(container.textContent).toBe('');
});
