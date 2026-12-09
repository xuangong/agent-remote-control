import { Type, type Static } from '@sinclair/typebox';

/**
 * A front-line bot's time to first word: how long the person waited, from their message to the bot's first visible text in the turn it
 * started (tool calls do not count). The bot's Host measures each turn; the Relay keeps the latest `FIRST_REPLY_KEPT` samples with the
 * bot's inbox and summarises them here, for the bot's details and for the bot itself (`read_usage`).
 */
export const FIRST_REPLY_KEPT = 50;
/** A measured wait longer than this is a turn that never answered at once; it is kept at this value so one stray turn does not skew the line. */
export const FIRST_REPLY_MAX_MS = 24 * 60 * 60_000;

const ms = Type.Integer({ minimum: 0, maximum: FIRST_REPLY_MAX_MS });
/** One measured wait, in milliseconds. */
export const FirstReplyMs = ms;
/** The rolling summary of a bot's waits: the median and the 90th percentile of the latest samples, the last one, and how many there are. */
export const FirstReplySummary = Type.Object({ medianMs: ms, p90Ms: ms, lastMs: ms, turns: Type.Integer({ minimum: 1, maximum: FIRST_REPLY_KEPT }) }, { additionalProperties: false });
export type FirstReplySummary = Static<typeof FirstReplySummary>;

/** The samples after one more wait: the latest `FIRST_REPLY_KEPT`, oldest first. */
export function keepFirstReply(samples: readonly number[] | undefined, waitMs: number): number[] {
  const value = Math.min(FIRST_REPLY_MAX_MS, Math.max(0, Math.round(waitMs)));
  return [...samples ?? [], value].slice(-FIRST_REPLY_KEPT);
}

/** The nearest-rank percentile of sorted values. */
const percentile = (sorted: readonly number[], share: number): number => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(share * sorted.length) - 1))]!;

/** The summary of the latest samples, oldest first; none without a sample. */
export function firstReplySummary(samples: readonly number[] | undefined): FirstReplySummary | undefined {
  const latest = (samples ?? []).slice(-FIRST_REPLY_KEPT);
  if (!latest.length) return undefined;
  const sorted = [...latest].sort((left, right) => left - right);
  return { medianMs: percentile(sorted, 0.5), p90Ms: percentile(sorted, 0.9), lastMs: latest.at(-1)!, turns: latest.length };
}
