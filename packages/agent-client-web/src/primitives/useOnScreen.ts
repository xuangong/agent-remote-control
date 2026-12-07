import { useEffect, useState, type RefObject } from 'react';

type Listener = (onScreen: boolean) => void;

/** One observer for the whole page: every watched element reports whether it has a box inside the viewport. */
let shared: { observer: IntersectionObserver; listeners: Map<Element, Listener> } | undefined;

function watch(element: Element, listener: Listener): () => void {
  if (!shared) {
    const listeners = new Map<Element, Listener>();
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) listeners.get(entry.target)?.(entry.isIntersecting);
    });
    shared = { observer, listeners };
  }
  const { observer, listeners } = shared;
  listeners.set(element, listener);
  observer.observe(element);
  return () => { observer.unobserve(element); listeners.delete(element); };
}

/**
 * Whether the element has a box inside the viewport. An element in a hidden view (no box) or scrolled away is off screen.
 * Only watched while `enabled`; without IntersectionObserver (a test document) it counts as on screen.
 */
export function useOnScreen(ref: RefObject<Element | null>, enabled: boolean): boolean {
  const [onScreen, setOnScreen] = useState(true);
  useEffect(() => {
    const element = ref.current;
    if (!enabled || !element || typeof IntersectionObserver === 'undefined') return undefined;
    return watch(element, setOnScreen);
  }, [ref, enabled]);
  return onScreen;
}
