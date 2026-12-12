import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { render } from '../test/setup.js';
import { LocaleContext } from '@orchardworks/agent-client-web/react';
import { TabBar } from './TabBar.js';
import { DeviceLinkContext } from '../kernel/device-link.js';

const noop = () => {};

it('shows Chats, Windows and Me, the current one marked', async () => {
  for (const [current, label] of [[{ destination: 'chats' }, 'Chats'], [{ destination: 'windows' }, 'Windows'], [{ destination: 'settings' }, 'Me']] as const) {
    const container = await render(<TabBar current={current} onGo={noop} />);
    expect([...container.querySelectorAll('.lab-tab-label')].map(item => item.textContent)).toEqual(['Chats', 'Windows', 'Me']);
    expect([...container.querySelectorAll('[aria-current="page"] .lab-tab-label')].map(item => item.textContent)).toEqual([label]);
  }
});

it('goes where a tab says, Me being Settings', async () => {
  const onGo = vi.fn();
  const container = await render(<TabBar current={{ destination: 'chats' }} onGo={onGo} />);
  const tabs = [...container.querySelectorAll<HTMLButtonElement>('.lab-tab')];
  for (const tab of tabs) await act(async () => tab.click());
  expect(onGo.mock.calls.map(call => call[0])).toEqual([{ destination: 'chats' }, { destination: 'windows' }, { destination: 'settings' }]);
});

it('puts the link dot on Me while the link needs the person', async () => {
  const notice = { state: 'sign_in' as const, signIn: { href: '/auth/login', onClick: noop }, retry: noop };
  const container = await render(<TabBar current={{ destination: 'chats' }} onGo={noop} notice={notice} />);
  expect(container.querySelector('.lab-tab:last-child .lab-link-dot')?.getAttribute('aria-label')).toBe('Signed out');
  expect(container.querySelectorAll('.lab-link-dot')).toHaveLength(1);
  // Offline, the dot is named with the connection title's own words, read from the page's one connection source.
  const offline = { ...notice, state: 'offline' as const };
  const down = { claim: () => () => {}, claimTitle: () => () => {}, connection: { state: 'connecting' as const, now: Date.now() } };
  const linkDown = await render(<DeviceLinkContext.Provider value={down}><TabBar current={{ destination: 'chats' }} onGo={noop} notice={offline} /></DeviceLinkContext.Provider>);
  expect(linkDown.querySelector('.lab-tab:last-child .lab-link-dot')?.getAttribute('aria-label')).toBe('Connecting…');
});

it('speaks Chinese when the device does', async () => {
  const container = await render(<LocaleContext.Provider value="zh"><TabBar current={{ destination: 'chats' }} onGo={noop} /></LocaleContext.Provider>);
  expect([...container.querySelectorAll('.lab-tab-label')].map(item => item.textContent)).toEqual(['聊天', '窗口', '我']);
});
