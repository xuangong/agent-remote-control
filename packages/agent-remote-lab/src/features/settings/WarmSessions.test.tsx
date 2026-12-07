import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { LocaleContext } from '@orchardworks/agent-client-web/react';
import { render } from '../../test/setup.js';
import { DirectoryError } from '../../kernel/directory-client.js';
import type { RemoteHost } from '../../kernel/remote-host.js';
import { WarmSessions, type WarmSessionsService } from './WarmSessions.js';

const host: RemoteHost = { id: 'mini', name: 'Mac mini', online: true, access: 'owner' };
const service = (limit = 8, set = vi.fn(async (_hostId: string, next: number) => ({ limit: next }))): WarmSessionsService & { set: typeof set } =>
  ({ warmLimit: async () => ({ limit, default: 8, max: 64 }), setWarmLimit: set, set });
const show = (svc: WarmSessionsService, locale: 'en' | 'zh' = 'en') => render(<LocaleContext.Provider value={locale}><WarmSessions host={host} service={svc} /></LocaleContext.Provider>);
const button = (container: HTMLElement, name: string) => [...container.querySelectorAll('button')].find(item => (item.getAttribute('aria-label') ?? item.textContent) === name)!;
const flush = () => act(async () => { await Promise.resolve(); });

describe('the number of sessions a computer keeps ready', () => {
  it('shows the limit and turns warming off and on, remembering the number it had', async () => {
    const svc = service(6);
    const container = await show(svc);
    await flush();
    expect(container.textContent).toContain('Keep sessions ready');
    expect(container.querySelector('[data-warm-limit]')?.textContent).toBe('6');
    await act(async () => button(container, 'Keep sessions ready').click());
    expect(svc.set).toHaveBeenLastCalledWith('mini', 0);
    expect(container.querySelector('[data-warm-limit]')).toBeNull();
    await act(async () => button(container, 'Keep sessions ready').click());
    expect(svc.set).toHaveBeenLastCalledWith('mini', 6);
  });
  it('changes the limit one at a time within 1 and 64', async () => {
    const svc = service(8);
    const container = await show(svc);
    await flush();
    await act(async () => button(container, 'Fewer').click());
    expect(svc.set).toHaveBeenLastCalledWith('mini', 7);
    await act(async () => button(container, 'More').click());
    await act(async () => button(container, 'More').click());
    expect(svc.set).toHaveBeenLastCalledWith('mini', 9);
    expect(container.querySelector('[data-warm-limit]')?.textContent).toBe('9');
  });
  it('says in Chinese too, and says why when the Relay refuses', async () => {
    const refusing = service(8, vi.fn(async () => { throw new DirectoryError('forbidden', 'forbidden', 403); }));
    const container = await show(refusing, 'zh');
    await flush();
    expect(container.textContent).toContain('提前准备会话');
    await act(async () => button(container, '更多').click());
    expect(container.querySelector('[role="alert"], .lab-notice')?.textContent).toContain('只有这台电脑的所有者');
    expect(container.querySelector('[data-warm-limit]')?.textContent).toBe('8');
  });
});

describe('the number of sessions a computer keeps resident', () => {
  const capped = (residentCap: number | null) => {
    const setCap = vi.fn(async (_hostId: string, next: number | null) => ({ residentCap: next }));
    return { warmLimit: async () => ({ limit: 8, default: 8, max: 64, residentCap }), setWarmLimit: async (_hostId: string, limit: number) => ({ limit }), setResidentCap: setCap, setCap };
  };
  it('is automatic until the owner sets a figure, which then moves one at a time, and goes back to automatic', async () => {
    const svc = capped(null);
    const container = await show(svc);
    await flush();
    expect(container.querySelector('[data-resident-cap]')).toBeNull();
    await act(async () => button(container, 'Resident sessions: automatic').click());
    expect(svc.setCap).toHaveBeenLastCalledWith('mini', 5);
    expect(container.querySelector('[data-resident-cap]')?.textContent).toBe('5');
    await act(async () => button(container, 'Fewer resident sessions').click());
    expect(svc.setCap).toHaveBeenLastCalledWith('mini', 4);
    await act(async () => button(container, 'Resident sessions: automatic').click());
    expect(svc.setCap).toHaveBeenLastCalledWith('mini', null);
    expect(container.querySelector('[data-resident-cap]')).toBeNull();
  });
  it('shows the owner\'s figure in Chinese, and nothing of it for a Relay that keeps none', async () => {
    const container = await show(capped(3), 'zh');
    await flush();
    expect(container.textContent).toContain('最多常驻会话');
    expect(container.querySelector('[data-resident-cap]')?.textContent).toBe('3');
    const older = await show(service(8));
    await flush();
    expect(older.textContent).not.toContain('Resident sessions');
  });
});
