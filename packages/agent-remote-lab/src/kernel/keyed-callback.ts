/**
 * Callbacks whose identity says when what they return changed.
 *
 * The Workbench builds its callbacks on every render. A callback handed to a memoized view renders that view again
 * whenever its identity changes, so a callback rebuilt on every render renders every view on every change.
 *
 * - useKeyedCallback(fn, keys): a callback read while rendering (a getter such as viewNavigation). Its identity changes
 *   when one of `keys` changes, so `keys` are the values the result depends on: state values, and the revision of a
 *   mutable runtime it reads (for example the succession's `revision`). Each call runs the newest `fn`, so a call
 *   computes from the current values; only the identity follows `keys`.
 * - useLatestCallback(fn): an event handler, called when something happens and never while rendering. Its identity
 *   never changes and each call runs the newest `fn`.
 */
import { useMemo, useRef } from 'react';

export function useKeyedCallback<A extends unknown[], R>(fn: (...args: A) => R, keys: readonly unknown[]): (...args: A) => R {
  const latest = useRef(fn); latest.current = fn;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the identity follows the declared keys by design
  return useMemo(() => (...args: A) => latest.current(...args), keys);
}

export function useLatestCallback<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  return useKeyedCallback(fn, []);
}
