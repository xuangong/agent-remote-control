import { BACKGROUND_ENDED_SHOWN_MS, backgroundTaskLine } from '@orchardworks/agent-client';
import { runningNativeChildren, type AgentChildSession, type AgentBackgroundTask } from '@orchardworks/agent-remote-protocol';
import { useEffect, useState } from 'react';
import { useTranslate } from './locale.js';

/** How often the durations of an opened list are read again. */
const TICK_MS = 1000;

/**
 * The conversation's background work (`conversation-column.md` V22): one quiet line above the composer while its CLI runs work beside its
 * turns, "后台 2 个任务运行中", which opens to each task with its command or description, how long it has run and whether it ended. The workbench also keeps recent results. The same in every conversation, on every layout.
 */
export function BackgroundTasksLine({ tasks, childrenInFlight, now: fixedNow, showResults = false }: { showResults?: boolean; childrenInFlight?: readonly AgentChildSession[]; tasks: readonly AgentBackgroundTask[] | undefined; now?: number }) {
  const t = useTranslate();
  const [open, setOpen] = useState(false);
  const [clock, setClock] = useState(() => Date.now());
  const children = runningNativeChildren(childrenInFlight);
  const line = backgroundTaskLine(tasks, fixedNow ?? Date.now(), showResults);
  const count = (line?.running ?? 0) + children.length;
  const results = !count && !!line;
  const expiry = results ? Math.min(...(tasks ?? []).flatMap(task => {
    const end = task.endedAt && Date.parse(task.endedAt) + BACKGROUND_ENDED_SHOWN_MS;
    return end && end > (fixedNow ?? Date.now()) ? [end] : [];
  })) : undefined;
  useEffect(() => {
    if (!count && !results) { setOpen(false); return; }
    if (fixedNow !== undefined) return;
    if (expiry !== undefined && Number.isFinite(expiry)) {
      const timeout = setTimeout(() => setClock(Date.now()), Math.max(1, expiry - Date.now()));
      return () => clearTimeout(timeout);
    }
    if (!open) return;
    setClock(Date.now());
    const timer = setInterval(() => setClock(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, [open, fixedNow, count, results, expiry]);
  if (!count && !results) return null;
  const now = fixedNow ?? clock;
  return <details className={results ? 'agent-background-results' : 'agent-background-line'} data-background-running={count} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="agent-background-summary"><span aria-live="polite">{results
      ? <>{t('timeline.background.list')}{' · '}{t(`timeline.background.${line!.rows[0]!.status}`)}</>
      : t('timeline.background.line', { count })}</span></summary>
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
          {row.seconds === undefined ? t('timeline.background.minutes', { count: row.minutes }) : t('timeline.background.seconds', { count: row.seconds })}{' · '}
          <span className="agent-background-status">{t(`timeline.background.${row.status}`)}</span>
        </span>
      </li>)}
    </ul>
  </details>;
}
