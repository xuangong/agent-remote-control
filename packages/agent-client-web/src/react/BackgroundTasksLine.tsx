import { backgroundTaskLine } from '@orchardworks/agent-client';
import type { AgentBackgroundTask } from '@orchardworks/agent-remote-protocol';
import { useEffect, useState } from 'react';
import { useTranslate } from './locale.js';

/** How often the durations of an opened list are read again. */
const TICK_MS = 30_000;

/**
 * The conversation's background work (`conversation-column.md` V15): one quiet line above the composer while its CLI runs work beside its
 * turns, "后台 2 个任务运行中", which opens to each task with its command or description, how long it has run and whether it ended. Absent while
 * nothing runs. The same in every conversation, on every layout.
 */
export function BackgroundTasksLine({ tasks, now: fixedNow }: { tasks: readonly AgentBackgroundTask[] | undefined; now?: number }) {
  const t = useTranslate();
  const [open, setOpen] = useState(false);
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => {
    if (!open || fixedNow !== undefined) return;
    setClock(Date.now());
    const timer = setInterval(() => setClock(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, [open, fixedNow]);
  const line = backgroundTaskLine(tasks, fixedNow ?? (open ? clock : Date.now()));
  if (!line) return null;
  return <details className="agent-background-line" data-background-running={line.running} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="agent-background-summary">{t('timeline.background.line', { count: line.running })}</summary>
    <ul className="agent-background-list" aria-label={t('timeline.background.list')}>
      {line.rows.map(row => <li key={row.id} className="agent-background-task" data-background-task={row.id} data-status={row.status}>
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
