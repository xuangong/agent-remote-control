import { useContext, useState, type FormEvent } from 'react';
import { MISSING_MAIN_REPORT, isCommunicationReport, defaultRoutineModel, dayKey, routineDailyCap, routineSpent, workUsageTotals, ROUTINE_PROMPT_LIMIT, ROUTINE_MAX_EVERY_MINUTES, ROUTINE_MIN_EVERY_MINUTES, ROUTINE_MAX_QUIET_MINUTES, localTime, runCost, zonedInstant, type Routine, type RoutineSchedule } from '@orchardworks/agent-remote-protocol';
import { costWords, flagWords, nextRunWords, runWords, scheduleWords, weekdayName, workWords } from '@orchardworks/agent-client';
import { LocaleContext, useTranslate } from '@orchardworks/agent-client-web/react';
import { Badge, Button, CopyField, EmptyState, Field, NumberInput, Notice, Select, TextArea, TextInput, Toggle } from '@orchardworks/agent-client-web/primitives';
import { Icon } from '../../ui/Icon.js';
import { OverflowMenu, type OverflowAction } from '../../ui/OverflowMenu.js';

/** What the person saves of a routine: the fields `routine_set` takes. */
export interface RoutineSpec { name: string; schedule: RoutineSchedule; prompt?: string; model?: string; maxRunsPerDay?: number; maxUsdPerDay?: number; untilMinutes?: number; workspace?: 'same' }
/** A bot's routines as its details show and change them (routines design 10). */
export interface RoutinesChoice {
  readonly providerId?: string;
  readonly routines: readonly Routine[];
  /** The person's time zone, where times are read and shown. */
  readonly zone: string;
  /** The ≈$ a day this bot's unattended work may cost (its own cap, else the account's); absent: no cap is set. */
  readonly dayCap?: number;
  /** Why no unattended start happens now (paused, budget, provider limit, absence), for the next-run line. */
  readonly hold?: string;
  /** The models this bot's provider offers; a routine's model is one of them. Absent: the provider lists none, and the field is free text. */
  readonly models?: readonly { readonly value: string; readonly label: string }[];
  /** Shown on the rows of the routines that use the model for background work, when nothing priced can be chosen for this bot's provider (component `background-model`). */
  readonly backgroundWarning?: string;
  /** This bot's own unattended pause, and the person's switch for it. */
  readonly botPaused?: boolean;
  pauseBot?(paused: boolean): Promise<void>;
  /** The public address of a webhook for its token, where the Relay has one; without it the form offers no webhook. */
  hookUrl?(token: string): string | undefined;
  /** Saves a routine; a new webhook routine answers with its secret token, which is shown once. */
  save(spec: RoutineSpec): Promise<{ token: string; signing?: string } | undefined>;
  /** Replaces a webhook routine's secret and answers with the new token. */
  rotateHook?(name: string): Promise<{ token: string; signing?: string } | undefined>;
  pause(name: string, paused: boolean): Promise<void>;
  /** Sets the work routine's own daily ≈$ cap; undefined goes back to the default. */
  setWorkCap?(usd: number | undefined): Promise<void>;
  remove(name: string): Promise<void>;
  test(name: string): Promise<void>;
}
const KINDS = ['every', 'daily', 'weekdays', 'once', 'quiet', 'event'] as const;
type Kind = typeof KINDS[number];
const DAYS = [1, 2, 3, 4, 5, 6, 7] as const;
const pad = (value: number) => String(value).padStart(2, '0');

/** The form's state, read back from a routine so editing starts where it was. */
function draftOf(routine: Routine | undefined, zone: string) {
  const schedule = routine?.schedule, local = schedule?.kind === 'once' ? localTime(schedule.at, zone) : undefined;
  return { name: routine?.name ?? '', kind: (schedule?.kind ?? 'every') as Kind, writable: routine?.workspace === 'same',
    minutes: schedule && (schedule.kind === 'every' || schedule.kind === 'quiet') ? String(schedule.minutes) : '60',
    time: schedule && (schedule.kind === 'daily' || schedule.kind === 'weekdays') ? schedule.time : '09:00',
    days: schedule?.kind === 'weekdays' ? [...schedule.days] : [1, 2, 3, 4, 5],
    at: local ? `${local.year}-${pad(local.month)}-${pad(local.day)}T${pad(local.hour)}:${pad(local.minute)}` : '',
    prompt: routine?.prompt ?? '', model: routine?.model ?? '', maxRuns: routine?.maxRunsPerDay === undefined ? '' : String(routine.maxRunsPerDay), maxUsd: routine?.maxUsdPerDay === undefined ? '' : String(routine.maxUsdPerDay),
    // Where an event comes from (coordination gaps design 6): any sender, a signed sender, or GitHub, with its events and filters.
    source: (schedule?.kind === 'event' ? schedule.source === 'github' ? 'github' : schedule.signed ? 'signed' : 'webhook' : 'webhook') as 'webhook' | 'signed' | 'github',
    on: (schedule?.kind === 'event' && schedule.on?.length === 1 ? schedule.on[0] : 'both') as 'both' | 'push' | 'workflow_run',
    branches: schedule?.kind === 'event' ? (schedule.branches ?? []).join(', ') : '', workflows: schedule?.kind === 'event' ? (schedule.workflows ?? []).join(', ') : '' };
}
const listOf = (text: string) => text.split(',').map(item => item.trim()).filter(Boolean).slice(0, 10);
/** An event routine's schedule from the form: its source, and for GitHub the events and filters named. */
function eventSchedule(draft: Pick<ReturnType<typeof draftOf>, 'source' | 'on' | 'branches' | 'workflows'>): RoutineSchedule {
  if (draft.source === 'signed') return { kind: 'event', signed: true };
  if (draft.source !== 'github') return { kind: 'event' };
  const branches = listOf(draft.branches), workflows = listOf(draft.workflows);
  return { kind: 'event', source: 'github', ...(draft.on !== 'both' ? { on: [draft.on] } : {}), ...(branches.length ? { branches } : {}), ...(workflows.length ? { workflows } : {}) };
}
type Draft = ReturnType<typeof draftOf>;
/** The routine the form describes, or undefined while it is not complete. */
export function specOf(draft: Draft, zone: string): RoutineSpec | undefined {
  const name = draft.name.trim(), minutes = Number.parseInt(draft.minutes, 10);
  let schedule: RoutineSchedule | undefined;
  if (draft.kind === 'every' && minutes >= ROUTINE_MIN_EVERY_MINUTES && minutes <= ROUTINE_MAX_EVERY_MINUTES) schedule = { kind: 'every', minutes };
  else if (draft.kind === 'quiet' && minutes >= 1 && minutes <= ROUTINE_MAX_QUIET_MINUTES) schedule = { kind: 'quiet', minutes };
  else if (draft.kind === 'daily' && draft.time) schedule = { kind: 'daily', time: draft.time };
  else if (draft.kind === 'weekdays' && draft.time && draft.days.length) schedule = { kind: 'weekdays', days: [...draft.days].sort((a, b) => a - b), time: draft.time };
  else if (draft.kind === 'once' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(draft.at)) {
    const [date, clock] = draft.at.split('T') as [string, string], [year, month, day] = date.split('-').map(Number) as [number, number, number], [hour, minute] = clock.split(':').map(Number) as [number, number];
    schedule = { kind: 'once', at: zonedInstant(year, month, day, hour, minute, zone) };
  }
  else if (draft.kind === 'event') schedule = eventSchedule(draft);
  if (!name || !schedule) return undefined;
  const maxRuns = Number.parseInt(draft.maxRuns, 10), maxUsd = Number.parseFloat(draft.maxUsd), prompt = draft.prompt.trim(), model = draft.model.trim();
  return { name, schedule, ...(prompt ? { prompt } : {}), ...(model ? { model } : {}), ...(maxRuns >= 1 ? { maxRunsPerDay: maxRuns } : {}), ...(maxUsd >= 0.01 ? { maxUsdPerDay: maxUsd } : {}), ...(draft.kind === 'event' && draft.writable ? { workspace: 'same' as const } : {}) };
}

/** The dot before a run's line: how that run ended. */
const runTone = (run: Routine['runs'][number]) => run.state === 'failed' ? 'danger' : run.state === 'skipped' ? 'warning' : run.state === 'done' ? 'success' : 'neutral';

export function RoutinesList({ choice }: { choice: RoutinesChoice }) {
  const t = useTranslate(), locale = useContext(LocaleContext);
  const [editing, setEditing] = useState<{ name?: string } | undefined>(), [open, setOpen] = useState<string>(), [failed, setFailed] = useState<string>(), [busy, setBusy] = useState(false);
  /** The addresses shown once, by routine: after a webhook routine is made, or its secret replaced. */
  const [addresses, setAddresses] = useState<Record<string, { url: string; signing?: string }>>({});
  const remember = (name: string, made: { token: string; signing?: string } | undefined) => { const url = made && choice.hookUrl?.(made.token); if (url) setAddresses(current => ({ ...current, [name]: { url, ...(made.signing ? { signing: made.signing } : {}) } })); };
  const run = async (action: () => Promise<void>, message = 'routines.failed' as const) => {
    if (busy) return;
    setBusy(true); setFailed(undefined);
    try { await action(); } catch { setFailed(t(message)); } finally { setBusy(false); }
  };
  const form = (routine?: Routine) => <RoutineForm {...(routine ? { routine } : {})} zone={choice.zone} providerId={choice.providerId} models={choice.models} hooks={!!choice.hookUrl} busy={busy} cancel={() => setEditing(undefined)}
    save={spec => run(async () => { remember(spec.name, await choice.save(spec)); setEditing(undefined); })} />;
  const actionsOf = (routine: Routine): OverflowAction[] => [
    { label: t(routine.paused ? 'routines.resume' : 'routines.pause'), disabled: busy, onSelect: () => void run(() => choice.pause(routine.name, !routine.paused)) },
    { label: t('routines.history'), onSelect: () => setOpen(open === routine.name ? undefined : routine.name) },
    ...(routine.work ? [] : [{ label: t('routines.edit'), onSelect: () => setEditing({ name: routine.name }) }]),
    ...(routine.schedule.kind === 'event' && choice.rotateHook ? [{ label: t('routines.hook.rotate'), disabled: busy, onSelect: () => void run(async () => remember(routine.name, await choice.rotateHook!(routine.name))) }] : []),
    ...(routine.work || isCommunicationReport(routine) ? [] : [{ label: t('routines.delete'), destructive: true, disabled: busy, confirm: { title: t('routines.delete.title', { name: routine.name }), message: t('routines.delete.message'), actionLabel: t('routines.delete') },
      onSelect: () => void run(() => choice.remove(routine.name)) }]),
  ];
  const now = Date.now();
  const when = (routine: Routine) => routine.work && routine.schedule.kind === 'quiet' ? workWords(routine.schedule.minutes, t) : scheduleWords(routine.schedule, choice.zone, locale, t);
  return <div className="lab-assistant-process lab-routines">
    {choice.routines.some(routine => !routine.review) ? <ul className="lab-routines-list">{choice.routines.filter(routine => !routine.review).map(routine => {
      const last = routine.runs.at(-1), average = routine.runs.flatMap(item => runCost(item).own?.usd ?? []).slice(-5), cost = average.length ? average.reduce((sum, usd) => sum + usd, 0) / average.length : undefined;
      const blocked = routine.runs.filter(run => run.state === 'running' && run.reason === MISSING_MAIN_REPORT);
      const address = addresses[routine.name];
      return <li key={routine.id} data-routine={routine.name} data-paused={routine.paused ? '' : undefined}>
        {editing?.name === routine.name ? form(routine) : <>
          <div className="lab-routine-head"><strong className="lab-routine-name" title={routine.name}>{routine.name}</strong>
            <Badge tone={blocked.length ? 'warning' : routine.paused ? 'neutral' : 'success'}
              label={t(routine.paused ? 'routines.next.paused' : blocked.length ? 'routines.status.review' : 'routines.status.active')} /></div>
          <p className="lab-routine-when">{routine.paused ? when(routine) : `${when(routine)} · ${nextRunWords(routine, now, choice.zone, locale, t, choice.hold)}`}</p>
          <RoutineCap routine={routine} zone={choice.zone} busy={busy} {...(routine.work && choice.setWorkCap ? { change: (usd: number | undefined) => void run(() => choice.setWorkCap!(usd)) } : {})} />
          {routine.work ? <WorkCost routine={routine} zone={choice.zone} {...(choice.dayCap !== undefined ? { cap: choice.dayCap } : {})} /> : null}
          {isCommunicationReport(routine) && routine.carry ? <p>{routine.carry.summary}</p> : null}
          {choice.backgroundWarning && (routine.work || routine.schedule.kind === 'event' && !routine.model) ? <p className="lab-routine-warning" role="status" data-background-warning>{choice.backgroundWarning}</p> : null}
          {blocked.map(run => <p key={run.n} className="lab-routine-warning" role="status">{runWords(run, choice.zone, locale, t)}</p>)}
          {last && !blocked.includes(last) ? <p className="lab-routine-last"><span className="lab-routine-dot" data-tone={runTone(last)} aria-hidden="true" />{runWords(last, choice.zone, locale, t)}</p> : null}
          {routine.schedule.kind === 'event' ? <p className="lab-routine-warning">{t('routines.hook.warning', { where: t(routine.workspace === 'same' ? 'routines.hook.writes' : 'routines.hook.readonly') })}{routine.events?.length ? ` · ${t('routines.hook.waiting', { count: routine.events.length })}` : ''}</p> : null}
          {address ? <div className="lab-routine-address" role="group" aria-label={t('routines.hook.url')}>
            <Field label={t('routines.hook.url')} hint={t('routines.hook.once')}><CopyField value={address.url} copyLabel={t('routines.hook.copy')} copiedLabel={t('routines.hook.copied')} /></Field>
            {address.signing ? <Field label={t('routines.hook.signing')} hint={t(routine.schedule.kind === 'event' && routine.schedule.source === 'github' ? 'routines.hook.signingGithub' : 'routines.hook.signingHeader')}>
              <CopyField value={address.signing} copyLabel={t('routines.hook.copy')} copiedLabel={t('routines.hook.copied')} /></Field> : null}</div> : null}
          <div className="lab-routine-foot">
            <Button size="small" disabled={busy || !!blocked.length} onClick={() => void run(() => choice.test(routine.name), 'routines.test.failed' as never)}>{t('routines.test')}</Button>
            <OverflowMenu label={t('routines.more', { name: routine.name })} cancelLabel={t('common.cancel')} actions={actionsOf(routine)} />
          </div>
          {open === routine.name ? <div className="lab-routine-history" role="region" aria-label={t('routines.history')}>
            <p>{[t(`routines.by.${routine.by}` as const), ...(routine.model ? [t('routines.model.is', { model: routine.model })] : []), ...(cost !== undefined ? [t('routines.cost.each', { cost: costWords(cost, locale) })] : [])].join(' · ')}</p>
            {routine.runs.length ? <ol aria-label={t('routines.history')}>{[...routine.runs].reverse().map(item => <li key={item.n}><span className="lab-routine-dot" data-tone={runTone(item)} aria-hidden="true" />
              <span>{runWords(item, choice.zone, locale, t)}{item.flags?.length ? <small> · {item.flags.map(flag => flagWords(flag, t)).join(', ')}</small> : null}</span></li>)}</ol>
              : <p>{t('routines.historyEmpty')}</p>}</div> : null}
        </>}
      </li>;
    })}</ul> : editing ? null : <EmptyState title={t('routines.empty.title')} description={t('routines.empty')} />}
    {editing && editing.name === undefined ? form() :
      editing ? null : <Button className="lab-routines-new" onClick={() => setEditing({})}><Icon name="plus" size={16} />{t('routines.new')}</Button>}
    {failed ? <Notice tone="danger">{failed}</Notice> : null}
  </div>;
}

/** The share of a day's cap past which the cap line warns. */
const CAP_WARNING_SHARE = 0.8;
/** What a routine spent today against its own daily ≈$ cap; the work routine's cap can be changed in place. */
function RoutineCap({ routine, zone, busy, change }: { routine: Routine; zone: string; busy: boolean; change?: (usd: number | undefined) => void }) {
  const t = useTranslate(), locale = useContext(LocaleContext), cap = routineDailyCap(routine), spent = routineSpent(routine, dayKey(Date.now(), zone));
  const [editing, setEditing] = useState<string>();
  if (editing !== undefined) {
    const usd = Number.parseFloat(editing);
    return <form className="lab-routine-cap-form" onSubmit={event => { event.preventDefault(); change!(usd >= 0.01 ? usd : undefined); setEditing(undefined); }}>
      <Field label={t('routines.maxUsd')} hint={t('routines.maxUsd.hint', { cap: costWords(routineDailyCap({}), locale) })}><NumberInput value={editing} onChange={event => setEditing(event.target.value)} /></Field>
      <div className="lab-routine-actions"><Button variant="plain" onClick={() => setEditing(undefined)}>{t('routines.cancel')}</Button><Button type="submit" variant="primary" disabled={busy}>{t('routines.save')}</Button></div>
    </form>;
  }
  return <p className="lab-routine-cap" data-routine-cap data-tone={spent >= cap * CAP_WARNING_SHARE ? 'warning' : 'neutral'}>
    {t('routines.cap.today', { spent: costWords(spent, locale), cap: costWords(cap, locale) })}
    {change ? <> <Button size="small" variant="plain" onClick={() => setEditing(routine.maxUsdPerDay === undefined ? '' : String(routine.maxUsdPerDay))}>{t('routines.cap.change')}</Button></> : null}
  </p>;
}
/**
 * What the work routine says of itself and its cost: how it decides, what its runs cost today and this month, from recorded usage, and the daily cap
 * that stops it, warning near the cap or when there is none.
 */
function WorkCost({ routine, zone, cap }: { routine: Routine; zone: string; cap?: number }) {
  const t = useTranslate(), locale = useContext(LocaleContext), totals = workUsageTotals(routine.usage, dayKey(Date.now(), zone));
  const tone = cap === undefined || totals.today.usd >= cap * CAP_WARNING_SHARE ? 'warning' : 'neutral';
  return <>
    <p className="lab-routine-cost" data-work-cost>{t('routines.work.cost', { today: costWords(totals.today.usd, locale), month: costWords(totals.month.usd, locale) })}</p>
    <p className="lab-routine-cap" data-work-cap data-tone={tone}>{cap === undefined ? t('routines.work.noCap') : t('routines.work.cap', { cap: costWords(cap, locale) })}</p>
    <p className="lab-routine-hint">{t('routines.work.hint')}</p>
  </>;
}

function RoutineForm({ routine, zone, providerId, models, hooks, busy, save, cancel }: { routine?: Routine; zone: string; providerId: string | undefined; models: RoutinesChoice['models']; hooks: boolean; busy: boolean; save(spec: RoutineSpec): void; cancel(): void }) {
  const t = useTranslate(), locale = useContext(LocaleContext);
  const [draft, setDraft] = useState(() => {
    const initial = draftOf(routine, zone);
    if (!routine) initial.model = defaultRoutineModel(providerId, models?.map(item => item.value)) ?? '';
    return initial;
  });
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft(current => ({ ...current, [key]: value }));
  const report = routine && isCommunicationReport(routine);
  const spec = report && !draft.model.trim() ? undefined : specOf(draft, zone);
  if (report && providerId !== 'codex') models = undefined;
  const submit = (event: FormEvent) => { event.preventDefault(); if (spec) save({ ...spec, ...(routine?.endsAt !== undefined ? { untilMinutes: Math.max(1, Math.round((routine.endsAt - Date.now()) / 60_000)) } : {}) }); };
  return <form className="lab-routine-form" onSubmit={submit} aria-label={t(routine ? 'routines.edit' : 'routines.new')}>
    {routine ? null : <p className="lab-routine-intro">{t('routines.hint')}</p>}
    <Field label={t('routines.name')}><TextInput value={draft.name} maxLength={60} disabled={!!routine} onChange={event => set('name', event.target.value)} /></Field>
    {report ? null : <>
    <Field label={t('routines.when')}><Select value={draft.kind} onChange={event => set('kind', event.target.value as Kind)}>{KINDS.filter(kind => kind !== 'event' || hooks || routine?.schedule.kind === 'event').map(kind => <option key={kind} value={kind}>{t(`routines.kind.${kind}` as const)}</option>)}</Select></Field>
    {draft.kind === 'every' || draft.kind === 'quiet' ? <Field label={t('routines.minutes')}><NumberInput integer value={draft.minutes} onChange={event => set('minutes', event.target.value)} /></Field> : null}
    {draft.kind === 'daily' || draft.kind === 'weekdays' ? <Field label={t('routines.time')}><TextInput type="time" value={draft.time} onChange={event => set('time', event.target.value)} /></Field> : null}
    {draft.kind === 'weekdays' ? <fieldset className="lab-routine-days"><legend>{t('routines.days')}</legend>{DAYS.map(day => <Button key={day} size="small" aria-pressed={draft.days.includes(day)}
      onClick={() => set('days', draft.days.includes(day) ? draft.days.filter(item => item !== day) : [...draft.days, day])}>{weekdayName(day, locale)}</Button>)}</fieldset> : null}
    {draft.kind === 'once' ? <Field label={t('routines.at')}><TextInput type="datetime-local" value={draft.at} onChange={event => set('at', event.target.value)} /></Field> : null}
    {draft.kind === 'event' ? <>
      <Notice tone="warning">{t('routines.hook.formWarning')}</Notice>
      <Field label={t('routines.hook.source')}><Select value={draft.source} onChange={event => set('source', event.target.value as Draft['source'])}>
        {(['webhook', 'signed', 'github'] as const).map(source => <option key={source} value={source}>{t(`routines.hook.source.${source}` as const)}</option>)}</Select></Field>
      {draft.source === 'github' ? <>
        <Field label={t('routines.hook.on')}><Select value={draft.on} onChange={event => set('on', event.target.value as Draft['on'])}>
          {(['both', 'push', 'workflow_run'] as const).map(on => <option key={on} value={on}>{t(`routines.hook.on.${on}` as const)}</option>)}</Select></Field>
        <Field label={t('routines.hook.branches')} hint={t('routines.hook.branchesHint')}><TextInput value={draft.branches} maxLength={400} onChange={event => set('branches', event.target.value)} /></Field>
        {draft.on !== 'push' ? <Field label={t('routines.hook.workflows')} hint={t('routines.hook.workflowsHint')}><TextInput value={draft.workflows} maxLength={400} onChange={event => set('workflows', event.target.value)} /></Field> : null}
      </> : null}
      <div className="lab-routine-switch"><Toggle label={t('routines.hook.writable')} checked={draft.writable} onChange={writable => set('writable', writable)} /></div>
    </> : null}
    <Field label={t('routines.prompt')}><TextArea rows={3} maxRows={8} maxLength={ROUTINE_PROMPT_LIMIT} value={draft.prompt} onChange={event => set('prompt', event.target.value)} /></Field>
    </>}
    <Field label={t('routines.model')}>{models?.length
      ? <Select value={draft.model} onChange={event => set('model', event.target.value)}>{report ? null : <option value="">{t('routines.model.own')}</option>}
        {[...models, ...(draft.model && !models.some(item => item.value === draft.model) ? [{ value: draft.model, label: draft.model }] : [])].map(item => <option key={item.value} value={item.value}>{item.label}</option>)}</Select>
      : <TextInput value={draft.model} maxLength={256} onChange={event => set('model', event.target.value)} />}</Field>
    {report ? null : <Field label={t('routines.maxRuns')}><NumberInput integer value={draft.maxRuns} onChange={event => set('maxRuns', event.target.value)} /></Field>}
    <Field label={t('routines.maxUsd')} hint={t('routines.maxUsd.hint', { cap: costWords(routineDailyCap({}), locale) })}><NumberInput value={draft.maxUsd} onChange={event => set('maxUsd', event.target.value)} /></Field>
    <div className="lab-routine-actions">
      <Button variant="plain" onClick={cancel}>{t('routines.cancel')}</Button>
      <Button type="submit" variant="primary" disabled={busy || !spec}>{t('routines.save')}</Button>
    </div>
  </form>;
}
