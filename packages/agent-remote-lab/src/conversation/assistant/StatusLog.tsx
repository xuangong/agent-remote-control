import { useContext, useEffect, useRef, useState } from 'react';
import type { PresenceAction, PresenceRecord, PresenceTransition } from '@orchardworks/agent-remote-protocol';
import { presenceWords, type BotPresence, type PresenceState, type Translate } from '@orchardworks/agent-client';
import { Notice } from '@orchardworks/agent-client-web/primitives';
import { LocaleContext, useTranslate } from '@orchardworks/agent-client-web/react';
import { Button } from '../../ui/Button.js';
import { dateLocale, replyTime } from '../../kernel/reply-time.js';
import type { PresenceView } from '../../kernel/bot-presence-view.js';
import { connectionWords, useConnection } from '../../kernel/ConnectionTitle.js';
import { DetailsBody, DetailsRows } from './details-kit.js';

/** What the details need to show a bot's status log: where the record comes from, and what its words name. */
export interface StatusLogChoice {
  read(): Promise<PresenceRecord>;
  act(action: PresenceAction): Promise<PresenceRecord>;
  /** The names the records' codes are worded with. */
  names: { host?: string; provider?: string };
  /** Opens where the Host's incidents are, for a transition that opened one. */
  openIncident?(incidentId: string, hostId: string | undefined): void;
  /** A computer's name, for the bot's moves; its id where none is known. */
  hostName?(hostId: string): string;
  /**
   * What the Relay itself last reported of the bot (its shared state and residency): the record is the Relay's, so it is read again when this changes.
   * The page's presence can say a change first (its own conversation, its own wake: bot-presence P20), before the Relay has recorded it.
   */
  reported?: string;
}

/** A span as a person reads it: seconds, minutes, hours, days. */
export function spanWords(ms: number, t: Translate): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return t('presence.span.seconds', { count: seconds });
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return t('sessions.outbox.minutes', { count: minutes });
  const hours = Math.round(minutes / 60);
  return hours < 48 ? t('sessions.outbox.hours', { count: hours }) : t('sessions.outbox.days', { count: Math.round(hours / 24) });
}

const presenceOf = (step: { to?: PresenceState; state?: PresenceState; reason?: PresenceTransition['reason']; failure?: string }): BotPresence =>
  ({ state: (step.to ?? step.state)!, ...(step.reason ? { reason: step.reason } : {}), ...(step.failure ? { failure: step.failure } : {}), asleep: false });

/**
 * The details' "Status log": the bot's current presence with its cause, what the owner may do about it (prepare, retry, let it sleep), then its recent changes, newest first.
 * An abnormal change is marked and links to the incident it opened. It reads the record when it opens and again whenever the bot's presence changes.
 */
export function StatusLog({ log, presence }: { log: StatusLogChoice; presence?: PresenceView }) {
  const t = useTranslate();
  const locale = useContext(LocaleContext);
  // While the connection is down the current state reads as the last one known, and nothing can be asked of the bot.
  const connection = useConnection();
  const [record, setRecord] = useState<PresenceRecord>(), [failed, setFailed] = useState(false);
  const [pending, setPending] = useState<PresenceAction>(), [refused, setRefused] = useState<string>();
  // The history is kept for diagnosis and shown only when asked for: the details keep their room for what the bot is doing now.
  const [historyOpen, setHistoryOpen] = useState(false);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const key = `${presence ? `${presence.presence.state}/${presence.presence.reason ?? ''}/${presence.presence.failure ?? ''}` : ''}|${log.reported ?? ''}`;
  useEffect(() => {
    let current = true;
    log.read().then(next => { if (current) { setRecord(next); setFailed(false); } }, () => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [log, key]);
  const run = async (action: PresenceAction) => {
    if (pending) return;
    setPending(action); setRefused(undefined);
    try { const next = await log.act(action); if (live.current) setRecord(next); }
    catch (error) { if (live.current) setRefused(error instanceof Error ? error.message : t('presence.log.unavailable')); }
    finally { if (live.current) setPending(undefined); }
  };
  const time = (at: number) => replyTime(at, undefined, dateLocale(locale), t);
  const wordsOf = (step: Parameters<typeof presenceOf>[0] & { reasonWords?: string }) => {
    const words = presenceWords(presenceOf(step), t, log.names);
    return { label: words.label, detail: words.detail ?? step.reasonWords };
  };
  if (failed && !record) return <DetailsBody><Notice tone="warning">{t('presence.log.unavailable')}</Notice></DetailsBody>;
  if (!record) return <DetailsBody><p className="lab-details-empty" role="status">{t('presence.log.loading')}</p></DetailsBody>;
  const now = record.current ? wordsOf(record.current) : undefined;
  const placeWords = (place: { hostId: string; providerId: string }) => `${log.hostName?.(place.hostId) ?? place.hostId} (${place.providerId})`;
  // How long the person waits for the bot's first word: one quiet line, its count and last wait in the hint.
  const waited = record.firstReply;
  const firstReply = waited ? <p className="lab-status-first-reply" data-first-reply="" title={t('presence.firstReply.hint', { count: waited.turns, last: spanWords(waited.lastMs, t) })}>
    {t('presence.firstReply', { median: spanWords(waited.medianMs, t), p90: spanWords(waited.p90Ms, t) })}</p> : null;
  return <div className="lab-status-log" data-state={record.current?.state}>
    {!record.current && firstReply ? <DetailsBody className="lab-status-now">{firstReply}</DetailsBody> : null}
    {record.current && now ? <DetailsBody className="lab-status-now">
      <p className="lab-status-now-line" data-abnormal={record.current.abnormal ?? undefined} {...(connection ? { 'data-connection': connection.state } : {})}>
        {/* While the connection is down the card above says the last known state once; the log does not say it again. */}
        {connection ? null : <span className="lab-status-chip" data-presence={record.current.state}><strong>{now.label}</strong></span>}
        {now.detail && !connection ? <span className="lab-status-reason">{now.detail}</span> : null}
        <span className="lab-status-since">{t('presence.log.since', { time: time(record.current.since) })}</span>
      </p>
      {firstReply}
      {record.actions.length ? <div className="lab-status-actions">
        {record.actions.map(action => <Button key={action} size="small" disabled={!!pending || !!connection}
          title={connection ? connectionWords(connection.state, t) : t(`presence.action.hint.${action}`)} data-presence-action={action} onClick={() => void run(action)}>
          {pending === action ? t('presence.action.pending') : t(`presence.action.${action}`)}</Button>)}
      </div> : null}
      {refused ? <Notice tone="danger">{t('presence.action.failed', { error: refused })}</Notice> : null}
    </DetailsBody> : null}
    {record.moves?.length ? <DetailsRows label={t('move.section')} className="lab-status-moves">
      {record.moves.map(move => <li key={`${move.at}-${move.to.nativeSessionId}`} className="lab-status-step" data-move="">
        <span className="lab-status-step-line"><strong>{t('move.log.moved', { from: placeWords(move.from), to: placeWords(move.to) })}</strong><span className="lab-status-time">{time(move.at)}</span></span>
        <span className="lab-status-reason">{t(`move.log.by.${move.by}`)}</span>
      </li>)}
    </DetailsRows> : null}
    {record.history.length ? <DetailsBody className="lab-status-history-toggle"><Button size="small" variant="plain" aria-expanded={historyOpen} onClick={() => setHistoryOpen(open => !open)}>
      {historyOpen ? t('presence.log.hide') : t('presence.log.show', { count: record.history.length })}</Button></DetailsBody> : null}
    {record.history.length && historyOpen ? <DetailsRows label={t('presence.log.recent')} className="lab-status-history">
      {record.history.map((step, index) => {
        const to = wordsOf(step), from = step.from ? presenceWords(presenceOf({ state: step.from }), t).label : undefined;
        return <li key={`${step.at}-${index}`} className="lab-status-step" data-abnormal={step.abnormal ?? undefined}>
          <span className="lab-status-step-line"><strong>{from ? t('presence.log.transition', { from, to: to.label }) : t('presence.log.first', { to: to.label })}</strong><span className="lab-status-time">{time(step.at)}</span></span>
          {step.abnormal ? <span className="lab-status-abnormal">{t(`presence.abnormal.${step.abnormal}`)}{step.repeats && step.repeats > 1 ? ` · ${t('presence.log.repeats', { count: step.repeats })}` : ''}</span> : null}
          {to.detail ? <span className="lab-status-reason">{to.detail}</span> : null}
          {from && step.previousMs !== undefined ? <span className="lab-status-after">{t('presence.log.after', { span: spanWords(step.previousMs, t), from })}</span> : null}
          {step.incidentId ? <Button size="small" variant="plain" className="lab-status-incident" onClick={() => log.openIncident?.(step.incidentId!, step.hostId)}>{t('presence.log.incident')}</Button> : null}
        </li>;
      })}
    </DetailsRows> : null}
  </div>;
}
