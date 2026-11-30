import { useContext, type ReactNode } from 'react';
import { sessionNoticeWords, type SessionNotice } from '@orchardworks/agent-client';
import { Notice } from '@orchardworks/agent-client-web/primitives';
import { LocaleContext, useTranslate } from '@orchardworks/agent-client-web/react';
import { Button } from '../ui/Button.js';
import { HostUninstallationsContext } from '../kernel/host-uninstallations.js';

/**
 * Said in the conversation of a session on a computer whose Controller was uninstalled (and for an assistant there): what happened, that
 * its sessions cannot run, and the one place to act, Settings > Computers. Offline is a different state with other words.
 */
export function UninstalledHostNotice({ notice, extra }: { notice: Extract<SessionNotice, { kind: 'host_uninstalled' }>; extra?: ReactNode }) {
  const t = useTranslate();
  const locale = useContext(LocaleContext);
  const { openComputers } = useContext(HostUninstallationsContext);
  return <Notice tone="warning" className="lab-uninstalled-notice"
    action={openComputers || extra ? <span className="lab-notice-actions">{extra}{openComputers ? <Button size="small" onClick={openComputers}>{t('client.notice.openComputers')}</Button> : null}</span> : undefined}>
    {sessionNoticeWords(notice, t, locale)}</Notice>;
}
