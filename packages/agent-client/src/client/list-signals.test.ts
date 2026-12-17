// @vitest-environment node
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { LIST_FALLBACK_MS, noteListSignals, notifyListsChanged, resetListSignals, watchSignalledList } from './list-signals.js';
import { stubBrowserPage } from '../testing/page.js';
const page = stubBrowserPage();
beforeEach(() => { page.reset(); resetListSignals(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it('polls at its own interval until the Relay offers change signals, then reads on each signal and polls only every five minutes (item 128)', async () => {
  vi.useFakeTimers();
  const refresh = vi.fn(async () => undefined);
  const stop = watchSignalledList('teams', refresh, 4_000);
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(refresh).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(refresh).toHaveBeenCalledTimes(2);
    // The feed is ready and offers signals: the list is read once, since it may have changed before the Relay knew the page listened.
    noteListSignals(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(refresh).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(LIST_FALLBACK_MS - 1);
    expect(refresh).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(refresh).toHaveBeenCalledTimes(4);
    // A signal for its list reads it; one for another list does not.
    notifyListsChanged(['hosts']);
    expect(refresh).toHaveBeenCalledTimes(4);
    notifyListsChanged(['teams', 'teams']);
    expect(refresh).toHaveBeenCalledTimes(5);
    // An older Relay's ready frame (no offer) returns the page to its own interval.
    noteListSignals(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(refresh).toHaveBeenCalledTimes(6);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(refresh).toHaveBeenCalledTimes(7);
  } finally { stop(); }
});

it('reads a list signalled while the page is hidden once the page is shown again, and never polls a hidden page (item 128)', async () => {
  vi.useFakeTimers();
  let visibility: DocumentVisibilityState = 'visible';
  vi.spyOn(page.document, 'visibilityState', 'get').mockImplementation(() => visibility);
  noteListSignals(true);
  const refresh = vi.fn(async () => undefined);
  const stop = watchSignalledList('chains', refresh, 10_000);
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(refresh).toHaveBeenCalledTimes(1);
    visibility = 'hidden'; page.document.dispatchEvent(new Event('visibilitychange'));
    notifyListsChanged(['chains']);
    await vi.advanceTimersByTimeAsync(LIST_FALLBACK_MS * 2);
    expect(refresh).toHaveBeenCalledTimes(1);
    visibility = 'visible'; page.document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);
    expect(refresh).toHaveBeenCalledTimes(2);
  } finally { stop(); }
});
