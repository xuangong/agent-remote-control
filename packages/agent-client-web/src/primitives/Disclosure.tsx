import { useId, useState, type ReactNode } from 'react';
import { rootClass } from './classes.js';

/**
 * A line that opens to say more: a quiet button with a chevron, and the content below it when open. Controlled by `open` and `onToggle`, or
 * uncontrolled from `defaultOpen`.
 */
export function Disclosure({ summary, open, defaultOpen = false, onToggle, className, children }: {
  summary: ReactNode; open?: boolean; defaultOpen?: boolean; onToggle?: (open: boolean) => void; className?: string; children: ReactNode;
}) {
  const [own, setOwn] = useState(defaultOpen);
  const shown = open ?? own;
  const region = useId();
  return <div className={rootClass('orchard-disclosure', className)} data-open={shown ? 'true' : 'false'}>
    <button type="button" className="orchard-disclosure-button" aria-expanded={shown} aria-controls={region}
      onClick={() => { setOwn(!shown); onToggle?.(!shown); }}>
      <svg className="orchard-disclosure-chevron" viewBox="0 0 12 12" width="10" height="10" aria-hidden="true" focusable="false"><path d="M4 2l4 4-4 4" /></svg>
      <span className="orchard-disclosure-summary">{summary}</span>
    </button>
    {shown ? <div id={region} className="orchard-disclosure-body">{children}</div> : null}
  </div>;
}

/**
 * A fold of bookkeeping lines in a conversation: "4 updates", closed by default, on the same left edge as the bubbles. The caller words
 * the summary and passes the lines it folds; `count` shows beside it.
 */
export function ActivityGroup({ summary, count, open, defaultOpen = false, onToggle, children }: {
  summary: string; count?: number; open?: boolean; defaultOpen?: boolean; onToggle?: (open: boolean) => void; children: ReactNode;
}) {
  return <Disclosure className="orchard-activity-group" open={open as boolean} defaultOpen={defaultOpen} {...(onToggle ? { onToggle } : {})}
    summary={<><span className="orchard-activity-summary">{summary}</span>{count === undefined ? null : <span className="orchard-activity-count" aria-hidden="true">{count}</span>}</>}>
    <ul className="orchard-activity-lines">{children}</ul>
  </Disclosure>;
}
