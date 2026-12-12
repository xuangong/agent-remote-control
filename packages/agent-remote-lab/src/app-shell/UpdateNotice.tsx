/**
 * After an update the Relay demanded (new-version.ts), one quiet line says the page moved to the new version and its drafts are kept.
 * A quiet update says nothing: the page looks as it did. The line leaves on its own after `UPDATE_NOTICE_MS`.
 */
import { useEffect, useState } from 'react';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import type { RestartReason } from './new-version.js';
import './update-notice.css';

export const UPDATE_NOTICE_MS = 5_000;

export function UpdateNotice({ reason }: { reason: RestartReason | undefined }) {
  const t = useTranslate();
  const [shown, setShown] = useState(reason === 'demanded');
  useEffect(() => {
    if (!shown) return;
    const timer = setTimeout(() => setShown(false), UPDATE_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [shown]);
  return shown ? <p className="lab-update-notice" role="status">{t('common.updatedDraftsKept')}</p> : null;
}
