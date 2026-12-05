import { errorWords, type MessageKey, type Translate } from '@orchardworks/agent-client';
import { HOST_MAINTENANCE_REFUSALS, type HostActionNote } from '@orchardworks/agent-remote-protocol';
import { DirectoryError } from './directory-client.js';

/** The words for a maintenance failure: the Controller's own refusal code in this reader's language, else the failure's words, else `fallback`. */
export function maintenanceWords(error: unknown, t: Translate, fallback: MessageKey): string {
  if (error instanceof DirectoryError && error.code && (HOST_MAINTENANCE_REFUSALS as readonly string[]).includes(error.code)) return t(`hosts.maintenance.refusal.${error.code}` as MessageKey);
  if (error instanceof DirectoryError && error.status === 501) return t('hosts.maintenance.needsUpdate');
  return errorWords(error, t, fallback);
}

/** What an action in the history did, in this reader's language, from the note's code and parameters; nothing is stored as prose. */
export function actionNoteWords(note: HostActionNote, t: Translate): string {
  const key = (suffix: string) => `hosts.maintenance.note.${suffix}` as MessageKey;
  const params = {
    program: note.program ?? '', stopped: note.stopped ?? 0, forced: note.forced ?? 0, gone: note.gone ?? 0, refused: note.refused ?? 0, survived: note.survived ?? 0,
    done: (note.stopped ?? 0) + (note.forced ?? 0),
    pid: note.pid ?? '', provider: note.provider ?? '', session: note.session ?? '', version: note.version ?? '', supervisor: note.supervisor ?? '',
    ended: note.ended ? t(`hosts.maintenance.ended.${note.ended}` as MessageKey) : '',
    size: note.bytes === undefined ? '' : `${Math.max(1, Math.round(note.bytes / 1024))} KB`, count: note.code === 'program_ended' ? note.count ?? 0 : note.shortened ?? 0,
  };
  if (note.code === 'restart_back' && !note.version) return t(key('restart_backUnversioned'), params);
  if (note.code === 'diagnostics_built' && note.shortened) return t(key('diagnostics_builtShortened'), params);
  return t(key(note.code), params);
}

/** A span of time as the reader's language writes it, in its two largest units. */
export function spanWords(ms: number, locale: string): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  const unit = (value: number, name: 'day' | 'hour' | 'minute') => new Intl.NumberFormat(locale, { style: 'unit', unit: name, unitDisplay: 'narrow' }).format(value);
  const days = Math.floor(minutes / 1440), hours = Math.floor((minutes % 1440) / 60), rest = minutes % 60;
  if (days) return `${unit(days, 'day')} ${unit(hours, 'hour')}`;
  if (hours) return `${unit(hours, 'hour')} ${unit(rest, 'minute')}`;
  return unit(rest, 'minute');
}
