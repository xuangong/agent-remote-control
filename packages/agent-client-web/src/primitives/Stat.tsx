import type { ReactNode } from 'react';
import { rootClass } from './classes.js';

/** One figure and its caption: the number 20 px semibold in tabular figures, the caption 12 px under it. */
export function Stat({ label, value, hint }: { label: ReactNode; value: ReactNode; hint?: ReactNode }) {
  return <div className="orchard-stat">
    <dt className="orchard-stat-label">{label}</dt>
    <dd className="orchard-stat-value">{value}</dd>
    {hint ? <dd className="orchard-stat-hint">{hint}</dd> : null}
  </div>;
}

/** Stats side by side, wrapping onto the next line as the width falls: each keeps at least 120 px. */
export function StatStrip({ label, className, children }: { label?: string; className?: string; children: ReactNode }) {
  return <dl className={rootClass('orchard-stat-strip', className)} aria-label={label}>{children}</dl>;
}
