import { useId, type ReactNode } from 'react';
import { Button } from './Button.js';
import { rootClass } from './classes.js';

/**
 * A banner pinned above a column's content, in the layout flow: it takes its own 40 px and the content starts below it, so nothing is
 * covered. Its title is one ellipsised line, an optional summary sits beside it, and the Button at its end opens `children` below it,
 * which is bounded to under half the viewport and scrolls inside; on a phone the opened body is a full-height sheet with its own header
 * (the title and a close button). The owner holds `expanded`; the toggle names its state with `aria-expanded`. A banner with no
 * `onToggle` has no body and no toggle: it only says its title, summary and `actions`.
 */
export function PinnedBanner({ title, summary, expanded = false, onToggle, expandLabel, collapseLabel, actions, className, children }: {
  title: ReactNode; summary?: ReactNode; expanded?: boolean; onToggle?(next: boolean): void; expandLabel?: string; collapseLabel?: string;
  actions?: ReactNode; className?: string; children?: ReactNode;
}) {
  const region = useId();
  return <section className={rootClass('orchard-pinned-banner', className)} data-expanded={expanded ? '' : undefined}>
    <div className="orchard-pinned-banner-bar">
      <span className="orchard-pinned-banner-title">{title}</span>
      {summary ? <span className="orchard-pinned-banner-summary">{summary}</span> : null}
      {actions}
      {onToggle ? <Button variant="plain" size="small" aria-expanded={expanded} aria-controls={region} onClick={() => onToggle(!expanded)}>{expanded ? collapseLabel : expandLabel}</Button> : null}
    </div>
    {onToggle && expanded ? <div id={region} role="region" aria-label={typeof title === 'string' ? title : undefined} className="orchard-pinned-banner-body">
      <div className="orchard-pinned-banner-sheet-head"><span className="orchard-pinned-banner-sheet-title">{title}</span><Button variant="plain" size="small" onClick={() => onToggle(false)}>{collapseLabel}</Button></div>
      {children}
    </div> : null}
  </section>;
}
