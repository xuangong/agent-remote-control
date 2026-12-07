import { useContext, useState, useSyncExternalStore } from 'react';
import { unopenableSessions } from '../../kernel/ended-work-sessions.js';
import { errorWords } from '@orchardworks/agent-client';
import type { TaskView } from '@orchardworks/agent-remote-protocol';
import { EarlierChildren, LocaleContext, useTaskDirectory, useTranslate } from '@orchardworks/agent-client-web/react';
import { splitChildList } from '@orchardworks/agent-client';
import { dateLocale, replyTime } from '../../kernel/reply-time.js';
import { Button, Notice } from '@orchardworks/agent-client-web/primitives';
import { readableTitle } from '../../kernel/readable-title.js';
import { CopyRow, DetailRow, DetailsBody, DetailsRows } from './details-kit.js';

type Translate = ReturnType<typeof useTranslate>;

/**
 * The sub-sessions a bot started: those needing the person, those working, and those idle (still holding their context) or ended
 * within the last half hour, each group the most recent first; the older ones wait behind "Earlier N", searchable by title. A row
 * opens its session; Stop ends it. There is no Keep: a sub-session is never a bot.
 */
export function SubSessionsList({ subSessions, now = Date.now() }: { subSessions: readonly TaskView[]; now?: number }) {
  const t = useTranslate();
  const locale = useContext(LocaleContext);
  const directory = useTaskDirectory();
  const [pending, setPending] = useState(false), [error, setError] = useState<string>();
  async function stop(taskId: string) {
    if (!directory || pending) return;
    setPending(true); setError(undefined);
    try { await directory.act(taskId, 'stop_sub_session'); } catch (reason) { setError(errorWords(reason, t, 'details.subSessionActionFailed')); } finally { setPending(false); }
  }
  const { shown, earlier } = splitChildList(subSessions, item => ({ title: readableTitle(item.title, t('details.untitledSession')), activityAt: item.updatedAt,
    state: item.state === 'needs_input' ? 'needs_you' : item.state === 'working' || item.state === 'queued' ? 'working' : item.state === 'idle' ? 'idle' : 'ended' }), now);
  const groups: Array<[string, TaskView[]]> = [
    [t('state.needsYou'), shown.filter(item => item.state === 'needs_input')],
    [t('state.working'), shown.filter(item => item.state === 'working' || item.state === 'queued')],
    [t('details.subSessionsIdle'), shown.filter(item => item.state === 'idle')],
    [t('details.subSessionsEnded'), shown.filter(item => item.state === 'ended')],
  ];
  // Read through a subscription: an ended sub-session found to have no history says it cannot be opened.
  useSyncExternalStore(unopenableSessions.subscribe, unopenableSessions.version);
  const rows = (items: readonly TaskView[]) => <DetailsRows>{items.map(item => {
      const name = readableTitle(item.title, t('details.untitledSession'));
      const lost = item.state === 'ended' && !!item.worker.nativeSessionId && unopenableSessions.has({ hostId: item.worker.hostId, providerId: item.worker.providerId, nativeSessionId: item.worker.nativeSessionId });
      return <DetailRow key={item.taskId} title={name} moreLabel={t('details.subSessionMore', { title: name })}
        subtitle={[lost ? t('assistants.subagentState.unopenable') : stateWords(item, t), replyTime(item.updatedAt, undefined, dateLocale(locale), t)].filter(Boolean).join(' · ')}
        {...(directory?.canOpen(item.taskId) && !lost ? { onOpen: () => directory.open(item.taskId) } : {})}
        more={<div className="lab-details-more">
          {item.waiting ? <p>{item.waiting.text}</p> : null}
          {item.currentStep ? <p data-current-step="">{t('details.subSessionStep', { text: item.currentStep })}</p> : null}
          {!item.currentStep && item.lastWork ? <p data-last-work="">{t('details.subSessionLastWork', { text: item.lastWork.title })}</p> : null}
          {item.result ? <p>{item.result.text}</p> : null}
          {directory && item.state !== 'ended' ? <div className="lab-details-actions"><Button size="small" disabled={pending} onClick={() => void stop(item.taskId)}>{t('details.subSessionStop')}</Button></div> : null}
          {item.worker.nativeSessionId ? <CopyRow label={t('details.sessionId')} value={item.worker.nativeSessionId} /> : null}
        </div>} />;
    })}</DetailsRows>;
  return <div className="lab-details-list lab-assistant-tasks">{groups.filter(([, items]) => items.length).map(([title, items]) => <section key={title} aria-label={title}>
    <h4 className="lab-details-subtitle">{title}</h4>
    {rows(items)}
  </section>)}
    <EarlierChildren className="lab-details-earlier" items={earlier} title={item => readableTitle(item.title, t('details.untitledSession'))} render={rows} />
    {error ? <DetailsBody><Notice tone="danger">{error}</Notice></DetailsBody> : null}</div>;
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
