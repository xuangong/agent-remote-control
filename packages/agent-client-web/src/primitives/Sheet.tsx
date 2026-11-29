import { useId, type ReactNode } from 'react';
import { useTranslate } from '../react/locale.js';
import { Pill } from './Pill.js';
import { useModalDialog } from './modal.js';

/**
 * A bottom sheet on a modal dialog, clearing the home indicator by the bottom safe-area inset, content-sized (`content`), half (`medium`) or nearly full (`large`) height; its body
 * scrolls. The owner's `open` drives it. Escape, a press on the backdrop and Close ask the owner to close it through `onClose`, which also hears about a
 * close the browser makes on its own; keep `onClose` idempotent.
 */
export function Sheet({ open, title, onClose, detent = 'medium', children }: {
  open: boolean; title: string; onClose(): void; detent?: 'content' | 'medium' | 'large'; children: ReactNode;
}) {
  const t = useTranslate();
  const heading = useId();
  const modal = useModalDialog(open, onClose);
  return <dialog {...modal.props} ref={modal.ref} className="orchard-sheet" data-detent={detent} aria-labelledby={heading}>
    <div className="orchard-sheet-grabber" aria-hidden="true" />
    <header className="orchard-sheet-header"><h2 id={heading}>{title}</h2><Pill className="orchard-sheet-close" aria-label={t('common.close')} onClick={() => onClose()}>
      <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false"><path d="M4 4l8 8M12 4l-8 8" /></svg>
    </Pill></header>
    <div className="orchard-sheet-body">{children}</div>
  </dialog>;
}
