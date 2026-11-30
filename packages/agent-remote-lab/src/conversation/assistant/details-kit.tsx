import { useState, type ReactNode } from 'react';
import { CopyField, Field } from '@orchardworks/agent-client-web/primitives';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import { Icon } from '../../ui/Icon.js';
import { IconButton } from '../../ui/IconButton.js';
import { ListRow } from '../../ui/ListRow.js';
import { SettingsSection } from '../../ui/SettingsRow.js';

/** One titled block of the details: the title above, one card holding what the block shows, an optional line of help inside the card. */
export function DetailsSection({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return <SettingsSection title={title}>{hint ? <p className="lab-setting-note">{hint}</p> : null}{children}</SettingsSection>;
}

/** The padded body of a form or a paragraph inside a section's card; rows of a list sit on the card's edges instead. */
export function DetailsBody({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={className ? `lab-details-body ${className}` : 'lab-details-body'}>{children}</div>;
}

/** What a section shows when it has nothing, on the card's own inset. */
export function DetailsEmpty({ children }: { children: ReactNode }) {
  return <p className="lab-details-empty">{children}</p>;
}

/** The rows of a list inside a section's card, divided by hairlines. */
export function DetailsRows({ children, label, ordered = false, className }: { children: ReactNode; label?: string; ordered?: boolean; className?: string }) {
  const List = ordered ? 'ol' : 'ul';
  return <List className={className ? `lab-details-rows ${className}` : 'lab-details-rows'} {...(label ? { 'aria-label': label } : {})}>{children}</List>;
}

/**
 * One row of a list in the details: the name on one line with the metadata on the second (the name never gives way to the metadata),
 * and, when the row has more to say, a chevron that opens it under the row. The row itself opens what it names (`onOpen`); a row with
 * nothing to open opens its own detail when pressed.
 */
export function DetailRow({ title, subtitle, trailing, leading, onOpen, href, current = false, more, moreLabel, attrs }: {
  title: string; subtitle?: string | undefined; trailing?: ReactNode; leading?: ReactNode; onOpen?: (trigger: HTMLElement) => void;
  /** The address the row opens, for a row that is a link: a modified click (a new tab) follows it, a plain click runs `onOpen`. */
  href?: string; current?: boolean; more?: ReactNode; moreLabel?: string;
  /** Data attributes the row carries for the page's own lookups. */
  attrs?: Readonly<{ title?: string } & Record<`data-${string}`, string>>;
}) {
  const t = useTranslate();
  const [open, setOpen] = useState(false);
  const toggle = () => setOpen(value => !value);
  const main = href && onOpen
    ? <a className="ui-list-row orchard-row-container lab-detail-row-main" href={href} data-density={subtitle ? 'roomy' : 'compact'} aria-current={current || undefined}
      onClick={event => { if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; event.preventDefault(); onOpen(event.currentTarget); }}>
      <span className="ui-list-row-text"><span className="ui-list-row-title">{title}</span>{subtitle ? <span className="ui-list-row-subtitle">{subtitle}</span> : null}</span>
      {trailing ? <span className="ui-list-row-trailing">{trailing}</span> : null}</a>
    : onOpen || more
    ? <ListRow className="lab-detail-row-main" title={title} {...(subtitle ? { subtitle } : {})} {...(trailing || !onOpen ? { trailing: trailing ?? <Icon name="chevron-down" size={16} /> } : {})} {...(leading ? { leading } : {})}
      selected={current} onClick={event => onOpen ? onOpen(event.currentTarget) : toggle()} {...(onOpen && !more ? { chevron: true } : {})} {...(!onOpen ? { 'aria-expanded': open } : {})} />
    : <div className="lab-detail-row-main lab-detail-row-static" data-density={subtitle ? 'roomy' : 'compact'} aria-current={current || undefined}>
      {leading ? <span className="ui-list-row-leading">{leading}</span> : null}
      <span className="ui-list-row-text"><span className="ui-list-row-title">{title}</span>{subtitle ? <span className="ui-list-row-subtitle">{subtitle}</span> : null}</span>
      {trailing ? <span className="ui-list-row-trailing">{trailing}</span> : null}</div>;
  return <li className="lab-detail-row" data-open={open || undefined} {...attrs}>
    <div className="lab-detail-row-line">
      {main}
      {onOpen && more ? <IconButton className="lab-detail-row-toggle" icon="chevron-down" label={moreLabel ?? t('details.sessionMore', { title })} aria-expanded={open} onClick={toggle} /> : null}
    </div>
    {open && more ? <div className="lab-detail-row-more">{more}</div> : null}
  </li>;
}

/** A value with its Copy button, labelled above it: a working directory, a session ID. */
export function CopyRow({ label, value }: { label: string; value: string }) {
  const t = useTranslate();
  return <Field label={label}><CopyField value={value} copyLabel={t('common.copy')} copiedLabel={t('common.copied')} /></Field>;
}
