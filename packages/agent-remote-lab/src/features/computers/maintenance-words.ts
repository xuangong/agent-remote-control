import { errorWords, type MessageKey, type Translate } from '@orchardworks/agent-client';
import { HOST_MAINTENANCE_REFUSALS } from '@orchardworks/agent-remote-protocol';
import { DirectoryError } from '../../kernel/directory-client.js';

/** The words for a maintenance failure: the Controller's own refusal code in this reader's language, else the failure's words, else `fallback`. */
export function maintenanceWords(error: unknown, t: Translate, fallback: MessageKey): string {
  if (error instanceof DirectoryError && error.code && (HOST_MAINTENANCE_REFUSALS as readonly string[]).includes(error.code)) return t(`hosts.maintenance.refusal.${error.code}` as MessageKey);
  if (error instanceof DirectoryError && error.status === 501) return t('hosts.maintenance.needsUpdate');
  return errorWords(error, t, fallback);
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
