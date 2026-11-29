import { forwardRef, useId } from 'react';
import type { ButtonHTMLAttributes, ReactNode } from 'react';

/**
 * A sidebar or list row: optional picture, a title with an optional subtitle, and an optional trailing accessory.
 * The accessible name is the title; the subtitle and trailing accessory are its description.
 * `leading` and `trailing` must not contain interactive elements: the whole row is one button,
 * so put row actions next to the row, never inside it.
 * The title is one ellipsised line and keeps at least 60% of the row: `trailing` (a Badge, a time, a count) is capped at 40% and shrinks first.
 * A row is 48 px high, 64 px with a subtitle (`data-density`); `chevron` marks a row that opens something.
 */
export const ListRow = forwardRef<HTMLButtonElement, Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'title' | 'children'> & {
  leading?: ReactNode; title: ReactNode; subtitle?: ReactNode; trailing?: ReactNode; selected?: boolean; chevron?: boolean;
  /** A hover tooltip for the whole row (the row's `title` is its name). */
  tooltip?: string;
}>(function ListRow({ leading, title, subtitle, trailing, selected, chevron = false, tooltip, className, type = 'button', ...props }, ref) {
  const id = useId();
  const describedBy = [subtitle ? `${id}-subtitle` : null, trailing ? `${id}-trailing` : null].filter(Boolean).join(' ');
  return <button aria-labelledby={`${id}-title`} aria-describedby={describedBy || undefined} {...props} ref={ref} type={type} title={tooltip}
    className={className ? `ui-list-row orchard-row-container ${className}` : 'ui-list-row orchard-row-container'} aria-current={selected || undefined}
    data-density={subtitle ? 'roomy' : 'compact'}>
    {leading ? <span className="ui-list-row-leading">{leading}</span> : null}
    <span className="ui-list-row-text">
      <span id={`${id}-title`} className="ui-list-row-title">{title}</span>
      {subtitle ? <span id={`${id}-subtitle`} className="ui-list-row-subtitle">{subtitle}</span> : null}
    </span>
    {trailing ? <span id={`${id}-trailing`} className="ui-list-row-trailing">{trailing}</span> : null}
    {chevron ? <svg className="ui-list-row-chevron" viewBox="0 0 12 12" width="10" height="10" aria-hidden="true" focusable="false"><path d="M4 2l4 4-4 4" /></svg> : null}
  </button>;
});
