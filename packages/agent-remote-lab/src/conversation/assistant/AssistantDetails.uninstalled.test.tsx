import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { LocaleContext } from '@orchardworks/agent-client-web/react';
import { render } from '../../test/setup.js';
import { HostUninstallationsContext } from '../../kernel/host-uninstallations.js';
import { AssistantDetails, type AssistantRef } from './AssistantDetails.js';

const DAY = Date.UTC(2026, 10, 28, 12, 0, 0);
const where = { host: 'Old Mac', provider: 'Codex', earlier: [] as string[] };
const show = (assistant: Partial<AssistantRef>, locale: 'en' | 'zh' = 'en', openComputers?: () => void) => render(
  <LocaleContext.Provider value={locale}><HostUninstallationsContext.Provider value={{ uninstalledAt: () => undefined, ...(openComputers ? { openComputers } : {}) }}>
    <AssistantDetails assistant={{ id: 'a', name: 'Atlas', ...assistant }} surface="panel" onClose={() => {}} /></HostUninstallationsContext.Provider></LocaleContext.Provider>);
const buttons = (root: ParentNode) => [...root.querySelectorAll('button')].map(item => item.textContent);

it('says on the Now tab that the Controller was uninstalled, with only Remove and Open Computers as actions', async () => {
  const remove = vi.fn(), openComputers = vi.fn();
  const container = await show({ where: { ...where, online: false, uninstalledAt: DAY }, uninstalled: { host: 'Old Mac', at: DAY, remove } }, 'en', openComputers);
  const notice = container.querySelector('.lab-details-panel .lab-uninstalled-notice')!;
  expect(notice.textContent).toContain("Old Mac's Controller was uninstalled on Nov 28, 2026");
  expect(notice.textContent).not.toMatch(/offline/i);
  expect(buttons(notice)).toEqual(['Remove assistant…', 'Open Computers']);
  await act(async () => [...notice.querySelectorAll('button')][0]!.click());
  await act(async () => [...notice.querySelectorAll('button')][1]!.click());
  expect(remove).toHaveBeenCalledOnce(); expect(openComputers).toHaveBeenCalledOnce();
  expect(container.textContent).not.toMatch(/\bmove\b/i);
});

it('says it in Chinese, and where it works shows Controller uninstalled instead of offline', async () => {
  const container = await show({ where: { ...where, online: false, uninstalledAt: DAY }, uninstalled: { host: 'Old Mac', at: DAY } }, 'zh');
  expect(container.querySelector('.lab-uninstalled-notice')?.textContent).toContain('2026年11月28日');
  expect(container.querySelector('.lab-uninstalled-notice')?.textContent).toContain('已卸载');
});

it('shows no notice for an offline machine, which keeps its offline hint', async () => {
  const container = await show({ where: { ...where, online: false } });
  expect(container.querySelector('.lab-uninstalled-notice')).toBeNull();
  const setup = [...container.querySelectorAll('button')].find(item => item.textContent === 'Setup');
  if (setup) await act(async () => setup.click());
  expect(container.textContent).toContain('offline');
});
