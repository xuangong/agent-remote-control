import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { botGroup, botTarget, mountBotApp, seedGroup, until } from './test/bot-mode-fixtures.js';
import { unreadInTitle } from './kernel/app-badge.js';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); sessionStorage.clear(); history.replaceState(null, '', '/'); });

const host = { hostId: 'local', online: true, confirmedAgeMs: 0 };
const state = (id: string, extra: { replyAt?: number; preview?: string } = {}) => {
  const { title: _title, ...session } = botTarget(id);
  return { ...session, state: 'idle' as const, ageMs: 0, ...extra };
};
const rightClick = (target: Element) => target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }));

// Conversation-column V23: Mark read, Mark unread and Mark all read move the shared read positions, so the rows, the tab's title and
// the app badge follow at once.
it('marks one chat read or unread from its menu and every chat read from the list\'s, and the rows, the title and the badge follow', async () => {
  const scope = 'http://localhost/u/bot-mark-read/';
  seedGroup(scope, botGroup('A')); history.replaceState(null, '', '/?window=A');
  const badge: Array<number | 'clear'> = [];
  Object.assign(navigator, { setAppBadge: async (count: number) => { badge.push(count); }, clearAppBadge: async () => { badge.push('clear'); } });
  const app = await mountBotApp(scope, { hosted: true });
  const row = (name: string) => [...app.container.querySelectorAll<HTMLElement>('[aria-label="Chats"] .lab-bot-row')]
    .find(item => item.querySelector('.lab-bot-name')?.textContent === name)!;
  const items = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  const choose = async (label: string) => { const item = items().find(entry => entry.textContent === label); expect(item, label).toBeDefined(); await act(async () => item!.click()); };
  try {
    await until(() => expect(app.workspace().window?.id).toBe('A'));
    await app.switchMode('bot');
    const at = Date.now();
    await act(async () => {
      app.emitReads({ snapshot: true, since: at - 60_000, reads: [] });
      app.emitStates({ snapshot: true, hosts: [host], states: [state('A1', { replyAt: at - 2_000, preview: 'Notes are ready.' }), state('A2', { replyAt: at - 1_000, preview: 'Build is green.' })] });
    });
    await until(() => expect([row('A1').dataset.unread, row('A2').dataset.unread]).toEqual(['true', 'true']));
    await until(() => expect(badge.at(-1)).toBe(2));
    expect(unreadInTitle.get()).toBe(2);

    // An unread chat's menu starts with Mark as read: its position moves to its latest reply on every device.
    await act(async () => { rightClick(row('A1')); });
    expect(items()[0]!.textContent).toBe('Mark as read');
    await choose('Mark as read');
    expect(app.markedReads).toEqual([{ nativeSessionId: 'A1', readAt: at - 2_000 }]);
    await until(() => expect(row('A1').dataset.unread).toBeUndefined());
    await until(() => expect(badge.at(-1)).toBe(1));
    expect(unreadInTitle.get()).toBe(1);

    // A read chat's menu starts with Mark as unread: it keeps its position and counts as unread until it is read again.
    await act(async () => { rightClick(row('A1')); });
    expect(items()[0]!.textContent).toBe('Mark as unread');
    await choose('Mark as unread');
    expect(app.markedReads.at(-1)).toEqual({ nativeSessionId: 'A1', readAt: at - 2_000, unread: true });
    await until(() => expect(row('A1').dataset.unread).toBe('true'));
    await until(() => expect(badge.at(-1)).toBe(2));

    // The list's own menu marks every chat read at once: no dot, no count in the title, the badge cleared.
    const list = app.container.querySelector<HTMLElement>('.lab-bot-roster-scroll')!;
    await act(async () => { rightClick(list); });
    expect(items().map(item => item.textContent)).toEqual(['Mark all as read']);
    await choose('Mark all as read');
    expect(app.markedReads.slice(2)).toEqual(expect.arrayContaining([{ nativeSessionId: 'A1', readAt: at - 2_000 }, { nativeSessionId: 'A2', readAt: at - 1_000 }]));
    await until(() => expect([row('A1').dataset.unread, row('A2').dataset.unread]).toEqual([undefined, undefined]));
    await until(() => expect(badge.at(-1)).toBe('clear'));
    expect(unreadInTitle.get()).toBe(0);
    // With nothing unread, the list keeps the browser's own menu.
    expect(rightClick(list)).toBe(true);
    expect(items()).toEqual([]);

    // Another device marks A2 unread: this page shows it at once.
    await act(async () => app.emitReads({ reads: [{ hostId: 'local', providerId: 'recorded', nativeSessionId: 'A2', readAt: at - 1_000, markedUnread: true }] }));
    await until(() => expect(row('A2').dataset.unread).toBe('true'));
    await until(() => expect(badge.at(-1)).toBe(1));
    // Opening it reads it again and clears the mark, though nothing new arrived.
    await act(async () => row('A2').click());
    await until(() => expect(app.markedReads.at(-1)).toEqual({ nativeSessionId: 'A2', readAt: at - 1_000 }));
    await until(() => expect(row('A2').dataset.unread).toBeUndefined());
    // The chat open beside the list offers neither: it is read as it shows.
    await act(async () => { rightClick(row('A2')); });
    expect(items().map(item => item.textContent)).not.toContain('Mark as unread');
    expect(items().map(item => item.textContent)).not.toContain('Mark as read');
  } finally { await app.close(); delete (navigator as { setAppBadge?: unknown }).setAppBadge; delete (navigator as { clearAppBadge?: unknown }).clearAppBadge; }
});

it('marks one group\'s chats read from its menu and leaves the other groups unread', async () => {
  const scope = 'http://localhost/u/bot-mark-group-read/';
  seedGroup(scope, botGroup('A')); seedGroup(scope, botGroup('B')); history.replaceState(null, '', '/?window=A');
  const app = await mountBotApp(scope, { hosted: true });
  const row = (name: string) => [...app.container.querySelectorAll<HTMLElement>('[aria-label="Chats"] .lab-bot-row')]
    .find(item => item.querySelector('.lab-bot-name')?.textContent === name)!;
  const unread = () => ['A1', 'A2', 'B1', 'B2'].filter(name => row(name)?.dataset.unread === 'true');
  const menu = async (group: string) => {
    const button = [...app.container.querySelectorAll<HTMLButtonElement>('button')].find(item => item.getAttribute('aria-label') === `Group actions: ${group}`);
    expect(button, group).toBeDefined();
    await act(async () => button!.click());
    return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  };
  try {
    await until(() => expect(app.workspace().window?.id).toBe('A'));
    await app.switchMode('bot');
    const at = Date.now();
    await act(async () => {
      app.emitReads({ snapshot: true, since: at - 60_000, reads: [] });
      app.emitStates({ snapshot: true, hosts: [host], states: ['A1', 'A2', 'B1', 'B2'].map((id, index) => state(id, { replyAt: at - 1_000 * (index + 1), preview: `From ${id}.` })) });
    });
    await until(() => expect(unread()).toEqual(['A1', 'A2', 'B1', 'B2']));
    // B's menu starts with Mark as read: B's chats move to their latest replies; A's stay unread.
    const items = await menu('B');
    expect(items[0]!.textContent).toBe('Mark as read');
    await act(async () => items[0]!.click());
    expect(app.markedReads).toEqual(expect.arrayContaining([{ nativeSessionId: 'B1', readAt: at - 3_000 }, { nativeSessionId: 'B2', readAt: at - 4_000 }]));
    expect(app.markedReads).toHaveLength(2);
    await until(() => expect(unread()).toEqual(['A1', 'A2']));
    // With nothing unread in it, B's menu no longer offers it.
    expect((await menu('B')).map(item => item.textContent)).not.toContain('Mark as read');
  } finally { await app.close(); }
});

it('offers Mark all as read from the ⋯ at the top of a desktop chat list, disabled while nothing is unread', async () => {
  const scope = 'http://localhost/u/bot-mark-all-button/';
  seedGroup(scope, botGroup('A')); history.replaceState(null, '', '/?window=A');
  const app = await mountBotApp(scope, { hosted: true });
  const row = (name: string) => [...app.container.querySelectorAll<HTMLElement>('[aria-label="Chats"] .lab-bot-row')]
    .find(item => item.querySelector('.lab-bot-name')?.textContent === name)!;
  const markAll = async () => {
    const button = app.container.querySelector<HTMLButtonElement>('.lab-bot-roster [aria-label="Chat list menu"]');
    expect(button).not.toBeNull();
    await act(async () => button!.click());
    const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    expect(items.map(item => item.textContent)).toEqual(['Mark all as read']);
    return items[0]!;
  };
  try {
    await until(() => expect(app.workspace().window?.id).toBe('A'));
    await app.switchMode('bot');
    const at = Date.now();
    await act(async () => {
      app.emitReads({ snapshot: true, since: at - 60_000, reads: [] });
      app.emitStates({ snapshot: true, hosts: [host], states: [state('A1', { replyAt: at - 2_000, preview: 'Notes are ready.' }), state('A2', { replyAt: at - 1_000, preview: 'Build is green.' })] });
    });
    await until(() => expect([row('A1').dataset.unread, row('A2').dataset.unread]).toEqual(['true', 'true']));
    const item = await markAll();
    expect(item.getAttribute('aria-disabled')).not.toBe('true');
    await act(async () => item.click());
    expect(app.markedReads).toEqual(expect.arrayContaining([{ nativeSessionId: 'A1', readAt: at - 2_000 }, { nativeSessionId: 'A2', readAt: at - 1_000 }]));
    await until(() => expect([row('A1').dataset.unread, row('A2').dataset.unread]).toEqual([undefined, undefined]));
    expect((await markAll()).getAttribute('aria-disabled')).toBe('true');
  } finally { await app.close(); }
});
