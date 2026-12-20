/**
 * What a routine says in words (routines design 10): its schedule, its next run, a run's result and cost. The calendar is the protocol's; this
 * only names it, in the person's language and time zone.
 */
import { MISSING_MAIN_REPORT, runCost, type Routine, type RoutineRun, type RoutineSchedule } from '@orchardworks/agent-remote-protocol';
import type { Locale, Translate } from './messages.js';

const tag = (locale: Locale) => locale === 'zh' ? 'zh-CN' : 'en';
/** A weekday number (1 is Monday) as its short name in a language. */
export const weekdayName = (day: number, locale: Locale): string => new Intl.DateTimeFormat(tag(locale), { weekday: 'short', timeZone: 'UTC' }).format(Date.UTC(2024, 0, day));
const clock = (instant: number, zone: string, locale: Locale, withDay: boolean) =>
  new Intl.DateTimeFormat(tag(locale), { ...(withDay ? { weekday: 'short' as const } : {}), hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: zone }).format(instant);
/** When the schedule fires, as a short phrase: "Weekdays at 08:30", "Every 15 min", "After 30 min of quiet". */
export function scheduleWords(schedule: RoutineSchedule, zone: string, locale: Locale, t: Translate): string {
  switch (schedule.kind) {
    case 'quiet': return t('routines.when.quiet', { minutes: schedule.minutes });
    case 'every': return schedule.minutes % 60 === 0 ? t('routines.when.everyHours', { hours: schedule.minutes / 60 }) : t('routines.when.every', { minutes: schedule.minutes });
    case 'daily': return t('routines.when.daily', { time: schedule.time });
    case 'weekdays': {
      const days = [...schedule.days].sort((a, b) => a - b);
      return days.join() === '1,2,3,4,5' ? t('routines.when.workdays', { time: schedule.time }) : t('routines.when.days', { days: days.map(day => weekdayName(day, locale)).join(', '), time: schedule.time });
    }
    case 'once': return t('routines.when.once', { when: new Intl.DateTimeFormat(tag(locale), { dateStyle: 'medium', timeStyle: 'short', timeZone: zone }).format(schedule.at) });
    case 'event': return t('routines.when.event');
  }
}
/** The next run of a routine as the list shows it: the time, or why there is none. */
export function nextRunWords(routine: Routine, now: number, zone: string, locale: Locale, t: Translate, hold?: string): string {
  if (routine.paused) return t('routines.next.paused');
  if (routine.finished) return t('routines.next.finished');
  if (hold) return t(`routines.next.hold.${hold}` as never);
  if (routine.dueAt === undefined) return t(routine.work ? 'routines.next.idle' : 'routines.next.event');
  const days = Math.floor((routine.dueAt - now) / 86_400_000);
  return t('routines.next', { when: clock(routine.dueAt, zone, locale, days >= 1 || new Date(routine.dueAt).getUTCDate() !== new Date(now).getUTCDate()) });
}
/** A run's cost: its own turn, then the work it led to as a figure of its own; a run settled before the split shows its whole chain as one figure. */
function costLine(run: RoutineRun, locale: Locale, t: Translate): string[] {
  const cost = runCost(run);
  if (cost.wholeChain) return [t('routines.wholeChain', { cost: costWords(cost.wholeChain.usd, locale) })];
  return [...(cost.own?.usd !== undefined ? [costWords(cost.own.usd, locale)] : []), ...(cost.followOn ? [t('routines.followOn', { cost: costWords(cost.followOn.usd, locale) })] : [])];
}
/** A run's line: its number and time, how it ended, how many runs it stands for, what its own turn cost, and what the work it led to cost. */
export function runWords(run: RoutineRun, zone: string, locale: Locale, t: Translate): string {
  const parts = [t('routines.run', { n: run.n, time: clock(run.dueAt, zone, locale, true) }),
    run.state === 'skipped' ? t('routines.skipped', { reason: reasonWords(run.reason, t) })
      : run.outcome === 'triage' || run.outcome === 'woke' ? [t(`routines.outcome.${run.outcome}` as never), ...(run.state === 'waiting' || run.state === 'running' || run.state === 'failed' ? [t(`routines.state.${run.state}` as never)] : [])].join(' · ')
      : run.state === 'done' && run.reason === 'silent: nothing for the bot' ? t('routines.reason.silent') : t(`routines.state.${run.state}` as never),
    ...(run.state === 'running' && run.reason === MISSING_MAIN_REPORT && run.chain ? [t('routines.missingMainReport', { chain: run.chain })] : []),
    ...(run.trigger === 'test' ? [t('routines.test.mark')] : []),
    ...(run.missed ? [t('routines.missed', { count: run.missed })] : []),
    ...costLine(run, locale, t),
    ...(run.modelSource ? [modelWords(run, t)!] : [])];
  return parts.join(' · ');
}
const REASONS = new Set(['no signal', 'overlap', 'paused', 'bot paused', 'budget', 'provider limit', 'absence', 'daily limit', 'daily cap']);
/** The Relay's reasons a run line says in the person's words; a reason with a detail in brackets keeps the detail. */
const NAMED: Record<string, string> = { 'held for the next wake': 'held', 'silent: nothing for the bot': 'silent' };
const reasonWords = (reason: string | undefined, t: Translate) => {
  if (!reason) return '';
  if (REASONS.has(reason)) return t(`routines.reason.${reason.replace(' ', '_')}` as never);
  if (NAMED[reason]) return t(NAMED[reason] === 'held' ? 'routines.reason.held' : 'routines.reason.silent');
  const cheap = /^no cheap model \((.+)\)$/.exec(reason);
  return cheap ? t('routines.reason.no_cheap_model', { detail: cheap[1]! }) : reason;
};
/** The work routine's interval as its card says it: how often it looks while nothing changes. */
export const workWords = (minutes: number, t: Translate): string => t('routines.when.work', { minutes });
/** An estimated cost: "≈ $0.42"; small amounts keep their first significant digits. */
export function costWords(usd: number, locale: Locale): string {
  const digits = usd >= 10 ? 0 : usd >= 0.1 ? 2 : usd > 0 ? 3 : 2;
  return `≈ $${new Intl.NumberFormat(tag(locale), { minimumFractionDigits: digits === 0 ? 0 : 2, maximumFractionDigits: digits }).format(usd)}`;
}

/** Why a run used its model, as the run row says it: the model (or the bot's own) and which rule chose it. */
export function modelWords(run: Pick<RoutineRun, 'model' | 'modelSource'>, t: Translate): string | undefined {
  if (!run.modelSource) return run.model ? t('routines.model.is', { model: run.model }) : undefined;
  const why = t(`routines.modelSource.${run.modelSource}` as never);
  return run.model ? t('routines.run.model', { model: run.model, why }) : t('routines.run.modelOwn', { why });
}
/** A run's flag in the person's language; one this client does not know is shown as the Relay wrote it. */
export function flagWords(flag: string, t: Translate): string {
  return /^(routine|bot|account) model not listed$|^no (priced model|model list)$/.test(flag) ? t(`routines.flag.${flag.replace(/ /g, '_')}` as never) : flag;
}
/** The options of a provider's model choice, each with the cost of a reference run where it has a price. */
export function backgroundOptionLabel(option: { value: string; usd?: number }, locale: Locale, t: Translate, label = option.value): string {
  return `${label} · ${option.usd !== undefined ? costWords(option.usd, locale) : t('routines.background.unpriced')}`;
}
/**
 * The warning for a provider whose list has no priced light model, while nothing the person chose decides (no routine, bot or account choice, or a choice
 * that is no longer listed); `ownModel` is the model the bot itself uses, when known.
 */
export function noPricedWords(provider: string, ownModel: string | undefined, t: Translate): string {
  return t('routines.background.noPriced', { provider, model: ownModel ?? t('routines.background.ownModel') });
}
