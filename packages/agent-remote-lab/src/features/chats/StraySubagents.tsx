import { useId, useMemo, useState } from 'react';
import type { WindowGroup, WindowGroupOperation } from '@orchardworks/agent-remote-protocol';
import { Dialog } from '@orchardworks/agent-client-web/primitives';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import { cleanupOperations, straySubagents, type StraySubagent } from '../../kernel/subagent-cleanup.js';
import { readableTitle } from '../../kernel/readable-title.js';
import { Button } from '../../ui/Button.js';
import { Icon } from '../../ui/Icon.js';

/**
 * Chats' cleanup of subagents and work sessions (a bot's sub-sessions) an earlier build saved as assistants: it lists each by name with the assistant it belongs to, and only
 * after the person confirms turns each back into a subagent of that assistant (or removes it when the assistant is gone). It sits
 * under Hidden, the place for what Chats leaves out, and is absent while there is nothing to clean up.
 */
export function StraySubagents({ groups, nameOf, apply }: { groups: readonly WindowGroup[]; nameOf(groupId: string, viewId: string): string;
  apply(steps: Array<{ groupId: string; operation: WindowGroupOperation }>): Promise<void> }) {
  const t = useTranslate();
  const body = useId();
  const [confirming, setConfirming] = useState(false), [busy, setBusy] = useState(false), [failed, setFailed] = useState(false);
  const items = useMemo(() => straySubagents(groups, nameOf), [groups]);
  if (!items.length) return null;
  const label = (item: StraySubagent) => readableTitle(item.title) || item.binding.nativeSessionId;
  const run = async () => {
    setBusy(true); setFailed(false);
    try { await apply(cleanupOperations(items)); setConfirming(false); }
    catch { setFailed(true); }
    finally { setBusy(false); }
  };
  return <section className="lab-bot-hidden lab-stray-subagents" aria-labelledby={`${body}-title`}>
    <div className="lab-hidden-head"><h2 id={`${body}-title`} className="lab-hidden-title"><span>{t('assistants.subagentCleanup.title', { count: items.length })}</span></h2></div>
    <p className="lab-stray-note">{t('assistants.subagentCleanup.note')}</p>
    <ul className="lab-stray-list" aria-label={t('assistants.subagentCleanup.title', { count: items.length })}>
      {items.map(item => <li key={`${item.groupId}/${item.viewId}`} className="lab-stray-item" data-stray-subagent={item.viewId}>
        <Icon name="sessions" size={14} />
        <span className="lab-stray-name">{label(item)}</span>
        <span className="lab-stray-parent">{item.parent ? t(item.kind === 'work' ? 'assistants.workSessionCleanup.parent' : 'assistants.subagentCleanup.parent', { name: item.parent.name }) : t('assistants.subagentCleanup.noParent')}</span>
      </li>)}
    </ul>
    <div className="lab-stray-actions"><Button size="small" onClick={() => { setFailed(false); setConfirming(true); }}>{t('assistants.subagentCleanup.action')}</Button></div>
    <Dialog open={confirming} size="small" title={t('assistants.subagentCleanup.confirmTitle', { count: items.length })} onClose={() => { if (!busy) setConfirming(false); }} footer={<>
      <Button variant="plain" disabled={busy} onClick={() => setConfirming(false)}>{t('assistants.subagentCleanup.cancel')}</Button>
      <Button variant="primary" disabled={busy} aria-busy={busy || undefined} onClick={() => void run()}>{t('assistants.subagentCleanup.confirm')}</Button>
    </>}>
      <p className="lab-sheet-message">{t('assistants.subagentCleanup.note')}</p>
      <ul className="lab-stray-list">
        {items.map(item => <li key={`${item.groupId}/${item.viewId}`} className="lab-stray-item"><span className="lab-stray-name">{label(item)}</span>
          <span className="lab-stray-parent">{item.parent ? t(item.kind === 'work' ? 'assistants.workSessionCleanup.parent' : 'assistants.subagentCleanup.parent', { name: item.parent.name }) : t('assistants.subagentCleanup.noParent')}</span></li>)}
      </ul>
      {failed ? <p role="alert" className="lab-sheet-message">{t('assistants.subagentCleanup.failed')}</p> : null}
    </Dialog>
  </section>;
}
