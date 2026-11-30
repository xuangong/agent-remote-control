/**
 * Self-review of a bot (reflection design): the thresholds of the schedule, the arguments of the one tool a review sub-session has
 * (`record_review`), and the journal of what a review wrote, which the person undoes entry by entry.
 */
import { Type, type Static } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';
import { BotFact } from './bots.js';
import { SkillBody, SkillDescription, SkillFiles, SkillName } from './account-library.js';

const strict = { additionalProperties: false } as const;
/** A review is due after this long with nothing sent to the bot, once enough work happened and enough time passed since the last review. */
export const REVIEW_QUIET_MINUTES = 10;
export const REVIEW_MIN_TURNS = 6;
export const REVIEW_MIN_GAP_MS = 4 * 60 * 60_000;
export const REVIEW_RUNS_PER_DAY = 3;
/** The characters of the conversation a review sub-session may read. */
export const REVIEW_READ_CHARS = 60_000;
/** The writes one review may make, by list. */
export const REVIEW_WRITES = { memory: 3, about: 2, skill: 1 } as const;
export const REVIEW_QUOTE_LIMIT = 120;
export const REVIEW_LOG_KEPT = 30;
/** What a review that waited for its Host longer than this is not run. */
export const REVIEW_HOST_AWAY_MS = 6 * 60 * 60_000;

/** `quote`: a phrase the person wrote, taken verbatim from what the review read; a fact about the person without one is refused. */
export const ReviewMemoryWrite = Type.Object({ text: BotFact.properties.text, replace: Type.Optional(Type.String({ minLength: 1, maxLength: 300 })) }, strict);
export const ReviewAboutWrite = Type.Object({ text: BotFact.properties.text, quote: Type.String({ minLength: 1, maxLength: REVIEW_QUOTE_LIMIT }), replace: Type.Optional(Type.String({ minLength: 1, maxLength: 300 })) }, strict);
export const ReviewSkillWrite = Type.Object({ name: SkillName, description: SkillDescription, body: SkillBody, files: Type.Optional(SkillFiles), base_version: Type.Optional(Type.Integer({ minimum: 1 })) }, strict);
/** What the model may say in `record_review`. */
export const RecordReview = Type.Object({
  memory: Type.Optional(Type.Array(ReviewMemoryWrite, { maxItems: REVIEW_WRITES.memory })),
  about: Type.Optional(Type.Array(ReviewAboutWrite, { maxItems: REVIEW_WRITES.about })),
  skill: Type.Optional(ReviewSkillWrite),
}, strict);
export type RecordReview = Static<typeof RecordReview>;
export const isRecordReview = (value: unknown): value is RecordReview => Value.Check(RecordReview, value);

/** One thing a review wrote: `before` is what a replace took the place of; `after` what stands now (a skill: its version). */
export const ReviewLogEntry = Type.Object({
  at: Type.Integer({ minimum: 0 }), run: Type.Integer({ minimum: 1 }), kind: Type.Union([Type.Literal('memory'), Type.Literal('about'), Type.Literal('skill')]),
  op: Type.Union([Type.Literal('add'), Type.Literal('replace')]), id: Type.Optional(Type.String({ minLength: 1, maxLength: 60 })),
  before: Type.Optional(Type.String({ maxLength: 40_000 })), after: Type.String({ maxLength: 300 }), undone: Type.Optional(Type.Literal(true)),
}, strict);
export type ReviewLogEntry = Static<typeof ReviewLogEntry>;
/** The turns of the main session since the last review, and when that review began. */
export const ReviewCount = Type.Object({ turns: Type.Integer({ minimum: 0 }), at: Type.Optional(Type.Integer({ minimum: 0 })) }, strict);
export type ReviewCount = Static<typeof ReviewCount>;

/** What a review reports to its run: the writes applied and the rejected ones, each with its reason. */
export interface ReviewOutcome { saved: number; rejected: Array<{ what: string; reason: string }> }
/** The line a run records: at most 120 characters. */
export const reviewReason = (outcome: ReviewOutcome): string => {
  const line = `saved ${outcome.saved}${outcome.rejected.length ? `, rejected ${outcome.rejected.length}` : ''}`;
  return line.slice(0, 120);
};
