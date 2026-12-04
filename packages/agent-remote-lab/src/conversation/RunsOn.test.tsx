import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { LocaleContext } from '@orchardworks/agent-client-web/react';
import { HostUninstallationsContext, NO_UNINSTALLATIONS, type HostUninstallations } from '../kernel/host-uninstallations.js';
import { render } from '../test/setup.js';
import { RunsOn } from './RunsOn.js';

const places: HostUninstallations = { ...NO_UNINSTALLATIONS,
  hostPlace: id => id === 'mac' ? { label: 'Mac mini', system: 'macOS 26', online: true } : undefined, openComputer: vi.fn() };
const show = (hostId: string, locale: 'en' | 'zh' = 'en', value = places) => render(
  <LocaleContext.Provider value={locale}><HostUninstallationsContext.Provider value={value}><RunsOn hostId={hostId} /></HostUninstallationsContext.Provider></LocaleContext.Provider>);

it('says which computer a conversation runs on, with its system, and the name opens that computer\'s page', async () => {
  const container = await show('mac');
  expect(container.querySelector('[data-runs-on]')?.textContent).toBe('Runs on: Mac mini · macOS 26');
  await act(async () => container.querySelector<HTMLButtonElement>('[data-runs-on] button')!.click());
  expect(places.openComputer).toHaveBeenCalledWith('mac');
});

it('is worded in Chinese', async () => {
  expect((await show('mac', 'zh')).querySelector('[data-runs-on]')?.textContent).toBe('运行在： Mac mini · macOS 26');
});

it('shows a computer the account does not have by its shortened id, without a link', async () => {
  const container = await show('0123456789abcdef-aaaa-bbbb-cccc-dddd1234');
  expect(container.querySelector('[data-runs-on]')?.textContent).toBe('Runs on: 01234567…1234');
  expect(container.querySelector('[data-runs-on] button')).toBeNull();
});

it('is a plain line where the page has no computer page to open', async () => {
  const { openComputer: _unused, ...closed } = places;
  expect((await show('mac', 'en', closed)).querySelector('[data-runs-on] button')).toBeNull();
});
