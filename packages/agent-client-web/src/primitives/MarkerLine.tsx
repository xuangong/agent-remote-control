import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { rootClass } from './classes.js';

/**
 * A quiet centred line in a conversation that stands for something kept elsewhere (an exchange with another bot) and opens it. Footnote type
 * in the secondary grey, a chevron at its end; a pressed or hovered line sits on a fill capsule (the secondary grey stays AA on it), and `current` keeps an outlined capsule while what
 * it opens is on screen. `tone="warning"` draws it in the caution colour. Its hit area reaches 44 px on a coarse pointer.
 */
export function MarkerLine({ children, current = false, unread = false, tone, className, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & {
  children: ReactNode; current?: boolean; unread?: boolean; tone?: 'warning';
}) {
  return <button {...props} type="button" className={rootClass('orchard-marker-line', className)} data-current={current ? '' : undefined} data-unread={unread ? '' : undefined} data-tone={tone}>
    <span className="orchard-marker-line-text">{children}</span>
    {unread ? <span className="orchard-marker-line-dot" aria-hidden="true" /> : null}
    <svg className="orchard-marker-line-chevron" viewBox="0 0 8 12" width="6" height="9" aria-hidden="true" focusable="false"><path d="M2 2l4 4-4 4" /></svg>
  </button>;
}
