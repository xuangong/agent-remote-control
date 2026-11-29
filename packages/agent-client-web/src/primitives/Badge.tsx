import type { ReactNode } from 'react';
import { rootClass } from './classes.js';

export type BadgeTone = 'neutral' | 'brand' | 'success' | 'warning' | 'danger';

/**
 * A small label beside a name: "Primary", "Idle", "Goal done". It never takes space from the name: it is at most 40% of its row,
 * shrinks to an ellipsis before the name beside it does, and with `collapse` it leaves only its icon (or a dot) once its row is narrower
 * than 360 px. `label` is the text and the accessible name; `iconOnly` shows only the `icon` (or a dot without one).
 */
export function Badge({ tone = 'neutral', label, icon, iconOnly = false, collapse = false, className }: {
  tone?: BadgeTone; label: string; icon?: ReactNode; iconOnly?: boolean; collapse?: boolean; className?: string;
}) {
  return <span className={rootClass('orchard-badge', className)} data-tone={tone} data-collapse={collapse ? '' : undefined} data-icon-only={iconOnly ? '' : undefined} title={label}>
    {icon ? <span className="orchard-badge-icon" aria-hidden="true">{icon}</span> : <span className="orchard-badge-dot" aria-hidden="true" />}
    <span className="orchard-badge-label">{label}</span>
  </span>;
}
