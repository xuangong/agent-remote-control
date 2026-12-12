// @vitest-environment node
import { expect, it } from 'vitest';
import { appBadgeCount, browserBadge, installedApp, UnreadInTitle } from './app-badge.js';

const row = (state: 'needs_you' | 'working' | 'idle', unread = false, muted = false) => ({ assistant: { state } as never, ...(unread ? { unread: true as const } : {}), ...(muted ? { muted: true as const } : {}) });

it.each([
  ['no assistant', [], 0],
  ['every reply seen and nothing waiting', [row('idle'), row('working')], 0],
  ['an assistant needs you', [row('idle'), row('needs_you')], 1],
  ['a muted chat needs you: its need still counts', [row('needs_you', false, true)], 1],
  ['an unread reply', [row('idle', true)], 1],
  ['only a muted chat\'s unread reply', [row('idle', true, true)], 0],
  ['two unread chats and one that needs you', [row('idle', true), row('working', true), row('needs_you', true), row('idle', true, true)], 3],
] as const)('%s: the badge is %i', (_name, rows, count) => { expect(appBadgeCount(rows)).toBe(count); });

it('sets the number and clears it where the browser has a badge, and offers nothing where it has none', async () => {
  const calls: unknown[][] = [];
  const badge = browserBadge({ navigator: { setAppBadge: async (...args: unknown[]) => { calls.push(['set', ...args]); }, clearAppBadge: async () => { calls.push(['clear']); } } });
  await badge!.set(3); await badge!.clear();
  expect(calls).toEqual([['set', 3], ['clear']]);
  expect(browserBadge({ navigator: {} })).toBeUndefined();
});

const display = (modes: readonly string[], standalone?: boolean) => ({ matchMedia: (query: string) => ({ matches: modes.some(mode => query === `(display-mode: ${mode})`) }),
  ...(standalone === undefined ? {} : { navigator: { standalone } }) });
it.each([
  ['a browser tab', display(['browser']), false],
  ['the installed app in its own window', display(['standalone']), true],
  ['the installed app with its title bar given to the page', display(['window-controls-overlay']), true],
  ['the app added to an iPhone Home Screen', display([], true), true],
  ['a page that cannot say', {}, false],
] as const)('knows whether it runs as the installed app: %s', (_case, view, installed) => {
  expect(installedApp(view)).toBe(installed);
});

it('tells the title its number of unread chats when it changes, and only then', () => {
  const store = new UnreadInTitle(), heard: number[] = [];
  const stop = store.subscribe(() => heard.push(store.get()));
  store.set(2); store.set(2); store.set(0);
  stop(); store.set(5);
  expect(heard).toEqual([2, 0]);
  expect(store.get()).toBe(5);
});
