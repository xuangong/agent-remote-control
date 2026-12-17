import { backgroundTaskLine } from '@orchardworks/agent-client';
import { runningNativeChildren, type AgentChildSession, type AgentBackgroundTask } from '@orchardworks/agent-remote-protocol';
import { useEffect, useState } from 'react';
import { useTranslate } from './locale.js';

/** How often the durations of an opened list are read again. */
const TICK_MS = 30_000;

/**
 * The conversation's background work (`conversation-column.md` V22): one quiet line above the composer while its CLI runs work beside its
 * turns, "后台 2 个任务运行中", which opens to each task with its command or description, how long it has run and whether it ended. Absent while
 * nothing runs. The same in every conversation, on every layout.
 */
export function BackgroundTasksLine({ tasks, childrenInFlight, now: fixedNow }: { childrenInFlight?: readonly AgentChildSession[]; tasks: readonly AgentBackgroundTask[] | undefined; now?: number }) {
  const t = useTranslate();
  const [open, setOpen] = useState(false);
  const [clock, setClock] = useState(() => Date.now());
  const children = runningNativeChildren(childrenInFlight);
  const line = backgroundTaskLine(tasks, fixedNow ?? (open ? clock : Date.now()));
  const count = (line?.running ?? 0) + children.length;
  useEffect(() => {
    if (!count) { setOpen(false); return; }
    if (!open || fixedNow !== undefined) return;
    setClock(Date.now());
    const timer = setInterval(() => setClock(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, [open, fixedNow, count]);
  if (!count) return null;
  const now = fixedNow ?? clock;
  return <details className="agent-background-line" data-background-running={count} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="agent-background-summary">{t('timeline.background.line', { count })}</summary>
    <ul className="agent-background-list" aria-label={t('timeline.background.list')}>
      {children.map(child => <li key={child.nativeSessionId} className="agent-background-task" data-native-child={child.nativeSessionId} data-status="running">
        <span className="agent-background-title">{child.title || child.role || t('timeline.nativeAgent')}</span>
        <span className="agent-background-facts">{t('timeline.nativeAgent')}{' · '}
          {t('timeline.background.minutes', { count: Math.max(0, Math.floor((now - (Date.parse(child.activeRun?.startedAt ?? child.createdAt) || now)) / 60_000)) })}{' · '}
          <span className="agent-background-status">{t('timeline.background.running')}</span>
        </span>
      </li>)}
      {line?.rows.map(row => <li key={row.id} className="agent-background-task" data-background-task={row.id} data-status={row.status}>
        <span className="agent-background-title">{row.title || t(`timeline.background.kind.${row.kind}`)}</span>
        <span className="agent-background-facts">
          {row.title ? <>{t(`timeline.background.kind.${row.kind}`)}{' · '}</> : null}
          {t('timeline.background.minutes', { count: row.minutes })}{' · '}
          <span className="agent-background-status">{t(`timeline.background.${row.status}`)}</span>
        </span>
      </li>)}
    </ul>
  </details>;
}
