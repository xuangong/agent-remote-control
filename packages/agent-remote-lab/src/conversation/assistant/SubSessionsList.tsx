import { useContext, useState } from 'react';
import { errorWords } from '@orchardworks/agent-client';
import type { TaskView } from '@orchardworks/agent-remote-protocol';
import { LocaleContext, useTaskDirectory, useTranslate } from '@orchardworks/agent-client-web/react';
import { dateLocale, replyTime } from '../../kernel/reply-time.js';
import { Button, Notice } from '@orchardworks/agent-client-web/primitives';
import { readableTitle } from '../../kernel/readable-title.js';
import { CopyRow, DetailRow, DetailsBody, DetailsRows } from './details-kit.js';

type Translate = ReturnType<typeof useTranslate>;
const ENDED_SHOWN = 10;

/**
 * The sub-sessions a bot started: those needing the person, those working, those idle (still holding their context) and the latest
 * ended ones. A row opens its session; Stop ends it. There is no Keep: a sub-session is never a bot.
 */
export function SubSessionsList({ subSessions }: { subSessions: readonly TaskView[] }) {
  const t = useTranslate();
  const locale = useContext(LocaleContext);
  const directory = useTaskDirectory();
  const [pending, setPending] = useState(false), [error, setError] = useState<string>();
  async function stop(taskId: string) {
    if (!directory || pending) return;
    setPending(true); setError(undefined);
    try { await directory.act(taskId, 'stop_sub_session'); } catch (reason) { setError(errorWords(reason, t, 'details.subSessionActionFailed')); } finally { setPending(false); }
  }
  const groups: Array<[string, TaskView[]]> = [
    [t('state.needsYou'), subSessions.filter(item => item.state === 'needs_input')],
    [t('state.working'), subSessions.filter(item => item.state === 'working' || item.state === 'queued')],
    [t('details.subSessionsIdle'), subSessions.filter(item => item.state === 'idle')],
    [t('details.subSessionsEnded'), subSessions.filter(item => item.state === 'ended').slice(0, ENDED_SHOWN)],
  ];
  return <div className="lab-details-list lab-assistant-tasks">{groups.filter(([, items]) => items.length).map(([title, items]) => <section key={title} aria-label={title}>
    <h4 className="lab-details-subtitle">{title}</h4>
    <DetailsRows>{items.map(item => {
      const name = readableTitle(item.title, t('details.untitledSession'));
      return <DetailRow key={item.taskId} title={name} moreLabel={t('details.subSessionMore', { title: name })}
        subtitle={[stateWords(item, t), replyTime(item.updatedAt, undefined, dateLocale(locale), t)].filter(Boolean).join(' · ')}
        {...(directory?.canOpen(item.taskId) ? { onOpen: () => directory.open(item.taskId) } : {})}
        more={<div className="lab-details-more">
          {item.waiting ? <p>{item.waiting.text}</p> : null}
          {item.currentStep ? <p data-current-step="">{t('details.subSessionStep', { text: item.currentStep })}</p> : null}
          {!item.currentStep && item.lastWork ? <p data-last-work="">{t('details.subSessionLastWork', { text: item.lastWork.title })}</p> : null}
          {item.result ? <p>{item.result.text}</p> : null}
          {directory && item.state !== 'ended' ? <div className="lab-details-actions"><Button size="small" disabled={pending} onClick={() => void stop(item.taskId)}>{t('details.subSessionStop')}</Button></div> : null}
          {item.worker.nativeSessionId ? <CopyRow label={t('details.sessionId')} value={item.worker.nativeSessionId} /> : null}
        </div>} />;
    })}</DetailsRows>
  </section>)}{error ? <DetailsBody><Notice tone="danger">{error}</Notice></DetailsBody> : null}</div>;
}

function stateWords(item: TaskView, t: Translate): string | undefined {
  if (item.state === 'idle') return t('details.subSessionIdle', { time: idleFor(Date.now() - item.updatedAt) });
  return item.result?.outcome === 'failed' ? t('state.failed') : item.result?.outcome === 'interrupted' ? t('details.subSessionInterrupted') : undefined;
}
/** How long a sub-session has been idle, in the unit that reads best. */
function idleFor(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  return minutes < 60 ? `${minutes} min` : minutes < 24 * 60 ? `${Math.round(minutes / 60)} h` : `${Math.round(minutes / (24 * 60))} d`;
}
