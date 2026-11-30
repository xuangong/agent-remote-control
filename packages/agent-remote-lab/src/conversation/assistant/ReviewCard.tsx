import { useContext, useState } from 'react';
import type { ReviewLogEntry, Routine } from '@orchardworks/agent-remote-protocol';
import { costWords } from '@orchardworks/agent-client';
import { Button, Notice, Select } from '@orchardworks/agent-client-web/primitives';
import { LocaleContext, useTranslate } from '@orchardworks/agent-client-web/react';
import { dateLocale, replyTime } from '../../kernel/reply-time.js';
import { SettingsRow, SwitchRow } from '../../ui/SettingsRow.js';
import { DetailsBody, DetailsEmpty, DetailsRows } from './details-kit.js';

/** A bot's self-review as its details show it: the switch, the model, the last run, and the journal of what reviews wrote, which the person undoes. */
export interface ReviewChoice {
  /** The bot's own name, for the hint. */
  readonly bot: string;
  /** The review routine: absent while the bot's provider cannot run a review read-only. */
  readonly routine?: Routine;
  readonly entries: readonly ReviewLogEntry[];
  /** The models this bot's provider offers. */
  readonly models?: readonly { readonly value: string; readonly label: string }[];
  setPaused(paused: boolean): Promise<void>;
  /** An empty model is the cheapest available. */
  setModel(model: string): Promise<void>;
  /** Whether the entry was taken back (false: the item changed since). */
  undo(index: number): Promise<boolean>;
}

const KIND_WORDS = { memory: 'library.review.kind.memory', about: 'library.review.kind.about', skill: 'library.review.kind.skill' } as const;

export function ReviewCard({ review }: { review: ReviewChoice }) {
  const t = useTranslate(), locale = useContext(LocaleContext);
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [note, setNote] = useState<string>();
  const routine = review.routine;
  if (!routine) return <DetailsBody><p className="lab-details-empty">{t('library.review.unavailable')}</p></DetailsBody>;
  const last = routine.runs.filter(run => run.state !== 'skipped').at(-1), lastModel = [...routine.runs].reverse().find(run => run.model)?.model;
  const run = async (action: () => Promise<void>) => { if (busy) return; setBusy(true); setNote(undefined); try { await action(); } catch { setNote(t('routines.failed')); } finally { setBusy(false); } };
  // The time of a run as the app shows times elsewhere (today's time, Yesterday, the weekday, the date); today's carries the word so a bare "0:00" is never alone.
  const when = (at: number) => {
    const same = new Date(at).toDateString() === new Date().toDateString(), text = replyTime(at, Date.now(), dateLocale(locale), t);
    return same ? t('library.review.today', { time: text }) : text;
  };
  // The Relay writes a run's line as "saved 2, rejected 1"; the page says it in the reader's language, and shows any other line as it is.
  const reasonWords = (reason: string | undefined) => {
    const found = reason ? /^saved (\d+)(?:, rejected (\d+))?$/.exec(reason) : null;
    if (!reason || found && found[1] === '0' && !found[2]) return t('library.review.savedNothing');
    return !found ? reason : found[2] ? t('library.review.reason.savedRejected', { n: found[1]!, m: found[2] }) : t('library.review.reason.saved', { n: found[1]! });
  };
  const entryText = (entry: ReviewLogEntry) => entry.kind === 'skill' ? `${entry.id} ${entry.after}` : entry.after;
  return <>
    <DetailsBody><p className="lab-details-note">{t('library.review.hint', { bot: review.bot })}</p></DetailsBody>
    <SwitchRow label={t('library.review.title')} checked={!routine.paused} disabled={busy} onChange={on => void run(() => review.setPaused(!on))} />
    <SettingsRow label={t('library.review.model')}>
      <Select aria-label={t('library.review.model')} value={routine.model ?? ''} disabled={busy} onChange={event => void run(() => review.setModel(event.target.value))}>
        <option value="">{lastModel ? t('library.review.modelCheapest', { model: lastModel }) : t('library.review.modelCheapestAny')}</option>
        {routine.model && !review.models?.some(model => model.value === routine.model) ? <option value={routine.model}>{routine.model}</option> : null}
        {review.models?.map(model => <option key={model.value} value={model.value}>{model.label}</option>)}
      </Select>
    </SettingsRow>
    <SettingsRow label={t('library.review.lastTitle')} hint={last
      ? t('library.review.last', { when: when(last.startedAt ?? last.dueAt), usd: last.usd !== undefined ? costWords(last.usd, locale) : '—', what: reasonWords(last.reason) })
      : t('library.review.never')}>
      {review.entries.length ? <Button size="small" aria-expanded={open} onClick={() => setOpen(!open)}>{t(open ? 'library.review.hideDetails' : 'library.review.details')}</Button> : null}
    </SettingsRow>
    {open ? <>
      <DetailsRows label={t('library.review.details')}>{review.entries.map((entry, index) => ({ entry, index })).reverse().map(({ entry, index }) =>
        <li key={index} className="lab-review-entry" data-kind={entry.kind} data-undone={entry.undone ? '' : undefined}>
          <span className="lab-review-text"><span><strong>{entry.op === 'add' ? '+' : '~'} {t(KIND_WORDS[entry.kind])}:</strong> {entryText(entry)}</span>
            {entry.before && entry.kind !== 'skill' ? <small>{t('library.review.was', { text: entry.before })}</small> : null}
            <small>{t('library.review.ran', { when: when(entry.at) })}</small></span>
          {entry.undone ? <small>{t('library.review.undone')}</small>
            : <Button size="small" disabled={busy} onClick={() => void run(async () => { if (!await review.undo(index)) setNote(t('library.review.changedSince')); })}>{t(entry.kind === 'skill' && entry.op === 'replace' ? 'library.review.restore' : 'library.review.undo')}</Button>}
        </li>)}</DetailsRows>
    </> : null}
    {open && !review.entries.length ? <DetailsEmpty>{t('library.review.never')}</DetailsEmpty> : null}
    {note ? <DetailsBody><Notice tone="warning">{note}</Notice></DetailsBody> : null}
  </>;
}
