import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { LocaleContext } from '@orchardworks/agent-client-web/react';
import { render } from '../../test/setup.js';
import { SubagentDetails } from './SubagentDetails.js';

const show = (props: Partial<Parameters<typeof SubagentDetails>[0]> = {}, locale: 'en' | 'zh' = 'en') => render(
  <LocaleContext.Provider value={locale}><SubagentDetails title="Audit the logs" state="working" surface="panel" onClose={() => {}} {...props} /></LocaleContext.Provider>);

it('says what a subagent is, whose it is and what it is doing, and offers no bot parts', async () => {
  const open = vi.fn();
  const container = await show({ parent: { name: 'Chief', open }, files: [{ path: '/work/notes.md', source: 'change', change: 'modified', entryKey: 'e1' }] });
  expect(container.querySelector('.lab-assistant-card-name')?.textContent).toBe('Audit the logs');
  expect(container.querySelector('.lab-subagent-tag')?.textContent).toBe('Subagent');
  expect(container.querySelector('[data-subagent-parent]')?.textContent).toContain('Chief');
  expect(container.querySelector('[data-subagent-state]')?.textContent).toBe('Working');
  expect(container.textContent).toContain('notes.md');
  const button = [...container.querySelectorAll('button')].find(item => item.textContent === 'Open parent conversation')!;
  await act(async () => button.click());
  expect(open).toHaveBeenCalledOnce();
  expect(container.textContent).not.toMatch(/Your assistant|Setup|Mission|Routines|Pause|Sessions/);
  expect(container.querySelector('[role="tablist"], .lab-details-tabs')).toBeNull();
});

it('words its state and its actions in Chinese, and has no parent action when no bot shows the parent', async () => {
  const container = await show({ state: 'needs_you' }, 'zh');
  expect(container.querySelector('.lab-subagent-tag')?.textContent).toBe('子代理');
  expect(container.querySelector('[data-subagent-state]')?.textContent).toBe('等你处理');
  expect(container.querySelector('[data-subagent-parent]')).toBeNull();
});

it('says a work session is one, with its bot, state, goal and files, and no bot parts, in both languages', async () => {
  const open = vi.fn();
  const container = await show({ kind: 'work', parent: { name: 'Puff', open }, goal: 'Ship the board', files: [{ path: '/work/board.md', source: 'change', change: 'modified', entryKey: 'e1' }] });
  expect(container.querySelector('.lab-subagent-tag')?.textContent).toBe('Work session');
  expect(container.querySelector('[data-work-session-goal]')?.textContent).toBe('Ship the board');
  expect(container.querySelector('[data-subagent-parent]')?.textContent).toContain('Puff');
  expect(container.textContent).toContain('board.md');
  await act(async () => [...container.querySelectorAll('button')].find(item => item.textContent === 'Open parent conversation')!.click());
  expect(open).toHaveBeenCalledOnce();
  expect(container.textContent).not.toMatch(/Your assistant|Setup|Mission|Routines|Pause|Sessions/);
  const zh = await show({ kind: 'work', state: 'working', goal: '交付看板' }, 'zh');
  expect(zh.querySelector('.lab-subagent-tag')?.textContent).toBe('工作会话');
  expect(zh.querySelector('[data-work-session-goal]')?.textContent).toBe('交付看板');
  expect(zh.querySelector('[data-subagent-state]')?.textContent).toBe('工作中');
});

it('shows no goal section when the bot set none', async () => {
  expect((await show({ kind: 'work' })).querySelector('[data-work-session-goal]')).toBeNull();
});

it('says which computer a subagent or work session runs on, linking to that computer\'s page', async () => {
  const { HostUninstallationsContext, NO_UNINSTALLATIONS } = await import('../../kernel/host-uninstallations.js');
  const openComputer = vi.fn();
  const container = await render(<LocaleContext.Provider value="en"><HostUninstallationsContext.Provider value={{ ...NO_UNINSTALLATIONS, openComputer,
    hostPlace: () => ({ label: 'Mac mini', system: 'macOS 26', online: true }) }}>
    <SubagentDetails kind="work" title="Audit" hostId="mac" surface="panel" onClose={() => {}} /></HostUninstallationsContext.Provider></LocaleContext.Provider>);
  expect(container.querySelector('[data-runs-on]')?.textContent).toBe('Mac mini · macOS 26');
  expect(container.textContent).toContain('Runs on');
  await act(async () => container.querySelector<HTMLButtonElement>('[data-runs-on] button')!.click());
  expect(openComputer).toHaveBeenCalledWith('mac');
});
