import { useEffect, useState } from 'react';

/** Whether the column a sticky header scrolls in has moved off its top: the header then shows its hairline. */
export function useScrolled(node: { current: HTMLElement | null }): boolean {
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    let scroller: HTMLElement | null = node.current?.parentElement ?? null;
    while (scroller && !/auto|scroll/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
    if (!scroller) return;
    const target = scroller, read = () => setScrolled(target.scrollTop > 0);
    read();
    target.addEventListener('scroll', read, { passive: true });
    return () => target.removeEventListener('scroll', read);
  }, [node]);
  return scrolled;
}
