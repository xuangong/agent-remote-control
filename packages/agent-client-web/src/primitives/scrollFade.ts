import { useEffect, type DependencyList, type RefObject } from 'react';

/**
 * Marks a sideways-scrolling box with `data-fade-start` and `data-fade-end` while there is more to scroll to on that side, so a stylesheet can fade the
 * edge. It follows scrolling and the box's own size.
 */
export function useScrollFade(ref: RefObject<HTMLElement>, active: boolean, deps: DependencyList = []) {
  useEffect(() => {
    const node = ref.current;
    if (!node || !active) return;
    const update = () => {
      node.toggleAttribute('data-fade-end', node.scrollLeft + node.clientWidth < node.scrollWidth - 1);
      node.toggleAttribute('data-fade-start', node.scrollLeft > 0);
    };
    update();
    node.addEventListener('scroll', update, { passive: true });
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(update);
    observer?.observe(node);
    return () => { node.removeEventListener('scroll', update); observer?.disconnect(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ref, active, ...deps]);
}
