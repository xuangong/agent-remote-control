import { rootClass } from './classes.js';

/** The shape of what is loading: `lines` of text, or one block of the given height. Shown for what is unknown; it moves only when the device allows motion, and it is hidden from assistive technology (the owner marks the region busy). */
export function Skeleton({ lines = 0, height, className }: { lines?: number; height?: number; className?: string }) {
  if (lines > 0) {
    return <span className={rootClass('orchard-skeleton-lines', className)} aria-hidden="true">
      {Array.from({ length: lines }, (_unused, index) => <span key={index} className="orchard-skeleton" data-last={index === lines - 1 && lines > 1 ? '' : undefined} />)}
    </span>;
  }
  return <span className={rootClass('orchard-skeleton', className)} data-block="" aria-hidden="true" style={height ? { height } : undefined} />;
}
