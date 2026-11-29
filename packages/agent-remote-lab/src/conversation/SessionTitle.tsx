import { readableTitle } from '../kernel/readable-title.js';
import type { AgentStatus } from '@orchardworks/agent-remote-protocol';
import { useTranslate } from '@orchardworks/agent-client-web/react';

/** The shell decides which session title exposes its native rename action. */
export function SessionTitle({ title: shown, status, className = '', current, as: Element = 'strong', onRename }: {
  title: string; status?: AgentStatus; className?: string; current?: boolean; as?: 'strong' | 'span'; onRename?(): void;
}) {
  const t = useTranslate();
  const title = readableTitle(shown);
  return <Element className={`agent-session-title ${className}`} data-session-status={status} aria-current={current ? 'page' : undefined}
    role={onRename ? 'button' : undefined} tabIndex={onRename ? 0 : undefined}
    title={onRename ? t('sessions.title.renameHint', { title }) : title} aria-keyshortcuts={onRename ? 'F2' : undefined}
    onDoubleClick={onRename ? event => { event.stopPropagation(); onRename(); } : undefined}
    onKeyDown={onRename ? event => {
      if (!['F2', 'Enter', ' '].includes(event.key) || event.altKey || event.ctrlKey || event.metaKey) return;
      event.preventDefault(); event.stopPropagation(); onRename();
    } : undefined}>{title}</Element>;
}
