import { useContext, useState } from 'react';
import type { BackgroundModelChoices, ReviewLogEntry, Routine } from '@orchardworks/agent-remote-protocol';
import { backgroundOptionLabel, costWords, flagWords, modelWords, noPricedWords } from '@orchardworks/agent-client';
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
  /** The models this bot's provider offers, as the bot's own session lists them. */
  readonly models?: readonly { readonly value: string; readonly label: string }[];
  /** The model for background work (component `background-model`): the bot's override, what the Hosts list for its provider, and the provider's name. */
  readonly background?: { readonly provider: string; readonly override?: string; readonly choices?: BackgroundModelChoices; /** The model the bot itself uses, when known. */ readonly ownModel?: string };
  setPaused(paused: boolean): Promise<void>;
  /** The bot's model for background work; an empty model is the account's setting. */
  setModel(model: string): Promise<void>;
  clearReviewModel?(): Promise<void>;
  /** Whether the entry was taken back (false: the item changed since). */
  undo(index: number): Promise<boolean>;
}

const KIND_WORDS = { memory: 'library.review.kind.memory', about: 'library.review.kind.about', skill: 'library.review.kind.skill' } as const;

export function ReviewCard({ review }: { review: ReviewChoice }) {
  const t = useTranslate(), locale = useContext(LocaleContext);
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [note, setNote] = useState<string>();
  const routine = review.routine;
  const last = routine?.runs.filter(run => run.state !== 'skipped').at(-1), background = review.background, choices = background?.choices, override = background?.override;
  const options = review.models?.length ? review.models.map(model => ({ ...model, usd: choices?.models.find(option => option.value === model.value)?.usd })) : (choices?.models ?? []).map(option => ({ value: option.value, label: option.value, usd: option.usd }));
  const gone = override !== undefined && !options.some(option => option.value === override) && options.length > 0;
  // With no choice of the bot's own the account's setting decides; where that finds nothing priced, the bot's own model does, and the card says so.
  const accountModel = choices?.resolved.model, nothingPriced = (!override || gone) && choices?.resolved.source === 'fallback' && choices.flag === 'no priced model';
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
    {routine ? <>
    <DetailsBody><p className="lab-details-note">{t('library.review.hint', { bot: review.bot })}</p></DetailsBody>
    <SwitchRow label={t('library.review.title')} checked={!routine.paused} disabled={busy} onChange={on => void run(() => review.setPaused(!on))} />
    </> : <DetailsBody><p className="lab-details-empty">{t('library.review.unavailable')}</p></DetailsBody>}
    <SettingsRow label={t('library.review.model')}>
      <Select aria-label={t('library.review.model')} value={override ?? ''} disabled={busy} onChange={event => void run(() => review.setModel(event.target.value))}>
        <option value="">{accountModel ? t('routines.background.accountIs', { model: accountModel }) : t('routines.background.account')}</option>
        {override && !options.some(option => option.value === override) ? <option value={override}>{override}</option> : null}
        {options.map(option => <option key={option.value} value={option.value}>{option.usd !== undefined || choices ? backgroundOptionLabel({ value: option.value, ...(option.usd !== undefined ? { usd: option.usd } : {}) }, locale, t, option.label) : option.label}</option>)}
      </Select>
    </SettingsRow>
    <DetailsBody><p className="lab-details-note">{t('routines.background.bot', { bot: review.bot })}</p></DetailsBody>
    {gone ? <DetailsBody><Notice tone="warning">{t('routines.background.gone', { model: override!, provider: background?.provider ?? '' })}</Notice></DetailsBody> : null}
    {nothingPriced ? <DetailsBody><Notice tone="warning">{noPricedWords(background?.provider ?? '', background?.ownModel, t)}</Notice></DetailsBody> : null}
    {routine?.model && review.clearReviewModel ? <SettingsRow label={t('routines.background.reviewOverride', { model: routine.model })}>
      <Button size="small" disabled={busy} onClick={() => void run(review.clearReviewModel!)}>{t('routines.background.clearReview')}</Button>
    </SettingsRow> : null}
    {routine ? <SettingsRow label={t('library.review.lastTitle')} hint={last
      ? [t('library.review.last', { when: when(last.startedAt ?? last.dueAt), usd: last.usd !== undefined ? costWords(last.usd, locale) : '—', what: reasonWords(last.reason) }), modelWords(last, t), ...(last.flags ?? []).map(flag => flagWords(flag, t))].filter(Boolean).join(' · ')
      : t('library.review.never')}>
      {review.entries.length ? <Button size="small" aria-expanded={open} onClick={() => setOpen(!open)}>{t(open ? 'library.review.hideDetails' : 'library.review.details')}</Button> : null}
    </SettingsRow> : null}
    {open ? <>
      <DetailsRows label={t('library.review.details')}>{review.entries.map((entry, index) => ({ entry, index })).reverse().map(({ entry, index }) =>
        <li key={index} className="lab-review-entry" data-kind={entry.kind} data-undone={entry.undone ? '' : undefined}>
          <span className="lab-review-text"><span><strong>{entry.op === 'add' ? '+' : '~'} {t(KIND_WORDS[entry.kind])}:</strong> {entryText(entry)}</span>
            {entry.before && entry.kind !== 'skill' ? <small>{t('library.review.was', { text: entry.before })}</small> : null}
            <small>{t('library.review.ran', { when: when(entry.at) })}</small></span>
          {entry.undone ? <small>{t('library.review.undone')}</small>
            : entry.kind === 'about' && !entry.id?.startsWith('p') ? <small>{t('library.about.legacy')}</small>
            : <Button size="small" disabled={busy} onClick={() => void run(async () => { if (!await review.undo(index)) setNote(t('library.review.changedSince')); })}>{t(entry.kind === 'skill' && entry.op === 'replace' ? 'library.review.restore' : 'library.review.undo')}</Button>}
        </li>)}</DetailsRows>
    </> : null}
    {open && !review.entries.length ? <DetailsEmpty>{t('library.review.never')}</DetailsEmpty> : null}
    {note ? <DetailsBody><Notice tone="warning">{note}</Notice></DetailsBody> : null}
  </>;
}
