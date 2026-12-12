/**
 * The app badge (I5c; a number since IM R5 of 2026-12-12): the number of unread chats on the app's icon, as an IM app shows it. A chat
 * counts while its assistant needs the person, or has a reply they have not seen; a muted chat's unread reply does not count, its need
 * does, as its dot in Chats. The rule is `unreadChatCount`, which the Relay's reminders count by too. The page sets it from the shared
 * state whenever it runs; the service worker sets it with each push, to the number the push carries, when no page may run.
 */
import { useSyncExternalStore } from 'react';
import { unreadChatCount } from '@orchardworks/agent-remote-protocol';
import type { BotRow } from './bot-roster.js';

export function appBadgeCount(rows: ReadonlyArray<Pick<BotRow, 'unread' | 'muted' | 'assistant'>>): number {
  return unreadChatCount(rows.map(row => ({ needsYou: row.assistant.state === 'needs_you', unread: !!row.unread, muted: !!row.muted })));
}

/** The browser's app badge, where it has one (the Badging API): a number, or none. */
export interface AppBadge { set(count: number): Promise<void>; clear(): Promise<void> }
export function browserBadge(view: { navigator?: { setAppBadge?(count?: number): Promise<void>; clearAppBadge?(): Promise<void> } } = globalThis as never): AppBadge | undefined {
  const navigator = view.navigator;
  if (typeof navigator?.setAppBadge !== 'function' || typeof navigator.clearAppBadge !== 'function') return undefined;
  return { set: count => navigator.setAppBadge!(count), clear: () => navigator.clearAppBadge!() };
}

type DisplayView = { matchMedia?(query: string): { matches: boolean }; navigator?: { standalone?: boolean } };
/** Whether the page runs as the installed app (its own window, an icon with a badge) rather than in a browser tab. */
export function installedApp(view: DisplayView = globalThis as never): boolean {
  return view.navigator?.standalone === true || ['standalone', 'window-controls-overlay', 'fullscreen'].some(mode => view.matchMedia?.(`(display-mode: ${mode})`).matches === true);
}

/**
 * The number of unread chats the tab's title starts with: the badge's number in a browser tab, none in the installed app, whose icon
 * carries it (B3). The roster sets it; the frame that sets the title reads it.
 */
export class UnreadInTitle {
  #count = 0;
  readonly #listeners = new Set<() => void>();
  readonly get = (): number => this.#count;
  readonly subscribe = (listener: () => void): (() => void) => { this.#listeners.add(listener); return () => { this.#listeners.delete(listener); }; };
  set(count: number): void {
    if (count === this.#count) return;
    this.#count = count;
    for (const listener of [...this.#listeners]) listener();
  }
}
export const unreadInTitle = new UnreadInTitle();
export function useUnreadInTitle(store: UnreadInTitle = unreadInTitle): number {
  return useSyncExternalStore(store.subscribe, store.get);
}
