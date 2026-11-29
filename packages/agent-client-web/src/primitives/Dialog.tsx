import { useId, type ReactNode } from 'react';
import { useTranslate } from '../react/locale.js';
import { Pill } from './Pill.js';
import { useModalDialog } from './modal.js';

/**
 * One dialog for both widths, on a modal `<dialog>`: centred in the window on a desktop, a sheet rising from the bottom edge on a phone,
 * with the same header (title and Close), body, footer, focus and dismissal. The footer holds the actions: a plain Cancel first and the one
 * primary last; on a phone they share the width. The body scrolls; the header and footer stay.
 */
export function Dialog({ open, title, onClose, footer, size = 'medium', children }: {
  open: boolean; title: string; onClose(): void; footer?: ReactNode; size?: 'small' | 'medium'; children: ReactNode;
}) {
  const t = useTranslate();
  const heading = useId();
  const modal = useModalDialog(open, onClose);
  return <dialog {...modal.props} ref={modal.ref} className="orchard-dialog" data-size={size} aria-labelledby={heading}>
    <div className="orchard-dialog-grabber" aria-hidden="true" />
    <header className="orchard-dialog-header"><h2 id={heading}>{title}</h2><Pill className="orchard-sheet-close" aria-label={t('common.close')} onClick={() => onClose()}>
      <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false"><path d="M4 4l8 8M12 4l-8 8" /></svg>
    </Pill></header>
    <div className="orchard-dialog-body">{children}</div>
    {footer ? <footer className="orchard-dialog-footer">{footer}</footer> : null}
  </dialog>;
}
