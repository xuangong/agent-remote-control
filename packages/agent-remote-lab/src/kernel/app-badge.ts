/**
 * The app badge (I5c; a number since IM R5 of 2026-12-12): the number of unread chats on the app's icon, as an IM app shows it. A chat
 * counts while its assistant needs the person, or has a reply they have not seen; a muted chat's unread reply does not count, its need
 * does, as its dot in Chats. The rule is `unreadChatCount`, which the Relay's reminders count by too. The page sets it from the shared
 * state whenever it runs; the service worker sets it with each push, to the number the push carries, when no page may run.
 */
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
