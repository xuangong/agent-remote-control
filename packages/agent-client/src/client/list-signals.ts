import type { ChangeSignalList } from '@orchardworks/agent-remote-protocol';
import { pageHidden, watchPageVisibility } from '../page-lifecycle.js';
import { watchPagePolling } from './page-polling.js';
import { watchFeedRefresh } from './feed-reopen.js';

/**
 * The feed's change signals (`lists_changed`): a Relay that offers them tells the page which lists changed, so a list loader reads its list
 * again only then, and polls only as a slow fallback. Once a Relay offered them they stay relied on while the feed is lost and reopens,
 * so a page never reads faster during an outage; a ready frame without the offer (an older Relay) returns the page to polling.
 */
export const LIST_FALLBACK_MS = 300_000;
let live = false;
const changeListeners = new Map<ChangeSignalList, Set<() => void>>();
const liveListeners = new Set<() => void>();

/** Called by the channel pool when the feed is ready: whether its Relay sends change signals. */
export function noteListSignals(offered: boolean): void {
  if (live === offered) return;
  live = offered;
  for (const listener of [...liveListeners]) listener();
}
/** Whether the page relies on change signals now. */
export function listSignalsLive(): boolean { return live; }
/** Calls `listener` each time whether the page relies on change signals changes (for `useSyncExternalStore`). */
export function watchListSignalsLive(listener: () => void): () => void { liveListeners.add(listener); return () => { liveListeners.delete(listener); }; }
/** Called by the channel pool for each `lists_changed` frame. */
export function notifyListsChanged(lists: readonly ChangeSignalList[]): void {
  for (const list of new Set(lists)) for (const listener of [...changeListeners.get(list) ?? []]) listener();
}

/**
 * Reads a list when the feed says it changed: at once in a visible page, once the page is shown again in a hidden one. When signals go
 * live, the list is read once, since what the page read before may have changed before the Relay knew the page listened.
 */
export function watchListChanges(list: ChangeSignalList, refresh: () => unknown, readWhenLive = true): () => void {
  let due = false;
  const changed = () => { if (pageHidden()) due = true; else void refresh(); };
  const set = changeListeners.get(list) ?? new Set(); set.add(changed); changeListeners.set(list, set);
  const turned = () => { if (live && readWhenLive) changed(); };
  liveListeners.add(turned);
  const unwatch = watchPageVisibility(() => { if (due && !pageHidden()) { due = false; void refresh(); } });
  return () => { set.delete(changed); liveListeners.delete(turned); unwatch(); };
}

/**
 * A list loader's schedule with change signals: once now, then on each signal of its list and every `LIST_FALLBACK_MS` while visible; while
 * the Relay sends no signals, every `intervalMs` as before.
 */
export function watchSignalledList(list: ChangeSignalList, refresh: () => unknown, intervalMs: number): () => void {
  const interval = () => live ? LIST_FALLBACK_MS : intervalMs;
  let stopPolling = watchPagePolling(refresh, interval());
  const restart = () => { stopPolling(); stopPolling = watchPagePolling(refresh, interval()); };
  // Restarting the poll reads the list once, which is the read signals going live call for.
  liveListeners.add(restart);
  const stopSignals = watchListChanges(list, refresh, false), stopFeed = watchFeedRefresh(refresh, 'list');
  return () => { stopPolling(); liveListeners.delete(restart); stopSignals(); stopFeed(); };
}

/** Test seam: the page forgets what its Relay offered. */
export function resetListSignals(): void { live = false; changeListeners.clear(); liveListeners.clear(); }
