import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';

/**
 * Keeps a list where it is while a change rearranges it. Some engines clamp a scroll position the moment a row leaves the end of
 * the list, before the row arrives elsewhere in the same commit, and the list then sits a row higher than the reader left it.
 * `hold(task)` notes the position, puts it back after every commit until the task has settled and one more frame has passed, and
 * lets go at once when the reader scrolls (a wheel or a finger on the list).
 */
export function useScrollHold(scroller: RefObject<HTMLElement | null>) {
  const held = useRef<number>();
  useLayoutEffect(() => {
    const element = scroller.current;
    if (held.current !== undefined && element && Math.abs(element.scrollTop - held.current) > 0.5) element.scrollTop = held.current;
  });
  return useCallback(async function hold<T>(task: () => Promise<T>): Promise<T> {
    const element = scroller.current;
    if (!element) return task();
    const release = () => { held.current = undefined; element.removeEventListener('wheel', release); element.removeEventListener('touchstart', release); };
    held.current = element.scrollTop;
    element.addEventListener('wheel', release, { passive: true }); element.addEventListener('touchstart', release, { passive: true });
    try { return await task(); }
    finally { requestAnimationFrame(() => requestAnimationFrame(release)); }
  }, [scroller]);
}
