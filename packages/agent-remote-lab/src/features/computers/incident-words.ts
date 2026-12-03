import { sessionErrorWords } from '@orchardworks/agent-remote-protocol';
import type { Locale, MessageKey, Translate } from '@orchardworks/agent-client';

/** A failure code in the reader's language; a code this build does not know gets generic words, never the raw code alone. */
export function incidentCodeWords(code: string, locale: Locale, t: Translate): string {
  return sessionErrorWords(code)?.[locale] ?? t('settings.computer.incidents.codeUnknown');
}

const STAGE_WORDS: Readonly<Record<string, MessageKey>> = {
  release_wait: 'settings.computer.incidents.stage.release_wait', open: 'settings.computer.incidents.stage.open', close: 'settings.computer.incidents.stage.close', owner: 'settings.computer.incidents.stage.owner',
  start: 'settings.computer.incidents.stage.start', register: 'settings.computer.incidents.stage.register', ready: 'settings.computer.incidents.stage.ready',
};
/** An open's stage in words; a stage a newer Controller names keeps its own name. */
export function incidentStageWords(stage: string, t: Translate): string { return Object.hasOwn(STAGE_WORDS, stage) ? t(STAGE_WORDS[stage]!) : stage; }

/** A duration as a person reads it: milliseconds under a second, then seconds, then minutes. */
export function formatDuration(ms: number): string {
  if (ms < 1_000) return `${ms} ms`;
  if (ms < 60_000) return `${Math.round(ms / 1_000)} s`;
  const seconds = Math.round(ms / 1_000);
  const minutes = Math.floor(seconds / 60), rest = seconds % 60;
  return rest ? `${minutes} min ${rest} s` : `${minutes} min`;
}

/** The rate rounded down: 99.6 per cent must not read as all of them. */
export const successRateText = (rate: number): string => `${Math.floor(rate * 100 + 1e-9)}%`;
