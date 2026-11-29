import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { render } from '../test/setup.js';
import { SettingsLayout, SettingsRow, SettingsSection, SwitchRow } from './SettingsRow.js';

it('lays sections out in one column and puts every row of a card on the card inset', async () => {
  const container = await render(<SettingsLayout><SettingsSection title="Notifications"><SettingsRow label="Sound" hint="On a new message"><button type="button">Test</button></SettingsRow><SettingsRow label="Quiet hours" /></SettingsSection></SettingsLayout>);
  const section = container.querySelector('section')!;
  expect(section.getAttribute('aria-label')).toBe('Notifications');
  expect(section.querySelector('h3')?.textContent).toBe('Notifications');
  expect([...section.querySelectorAll('.lab-setting-row')].map(row => (row as HTMLElement).dataset.inset)).toEqual(['card', 'card']);
  expect(section.querySelectorAll('.lab-setting-control')).toHaveLength(1);
});

it('turns a switch row on and off by its name, and never stacks it', async () => {
  const onChange = vi.fn();
  const container = await render(<SwitchRow label="Pause all unattended work" hint="Routines start nothing." checked={false} onChange={onChange} />);
  const row = container.querySelector<HTMLElement>('.lab-setting-row')!;
  expect(row.hasAttribute('data-switch')).toBe(true);
  const toggle = container.querySelector('[role="switch"]')!;
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  expect(toggle.textContent).toBe('Pause all unattended work');
  await act(async () => (toggle as HTMLElement).click());
  expect(onChange).toHaveBeenCalledWith(true);
});
