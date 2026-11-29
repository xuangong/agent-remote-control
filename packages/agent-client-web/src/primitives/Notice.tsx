import type { ReactNode } from 'react';
import { rootClass } from './classes.js';

export type NoticeTone = 'info' | 'warning' | 'danger';

/** A sentence that stands apart from the rows around it: info is a plain fill, warning and danger take their own fill and ink. Danger is announced at once; the others politely. */
export function Notice({ tone = 'info', title, action, className, children }: {
  tone?: NoticeTone; title?: ReactNode; action?: ReactNode; className?: string; children: ReactNode;
}) {
  return <div className={rootClass('orchard-notice', className)} data-tone={tone} role={tone === 'danger' ? 'alert' : 'status'}>
    <div className="orchard-notice-text">
      {title ? <p className="orchard-notice-title">{title}</p> : null}
      <p className="orchard-notice-body">{children}</p>
    </div>
    {action ? <div className="orchard-notice-action">{action}</div> : null}
  </div>;
}
