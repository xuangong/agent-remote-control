/**
 * Scroll memory: where a conversation opens again when it is shown, switched back to or loaded after a reload (I5d). Pure; the
 * reading position of each conversation is kept by the page (TimelineReadingPositions) and read here.
 *
 * - A reader who left at the latest message reopens at the latest message, also when a gesture there paused following: a position
 *   without the latest message the reader had below them was taken at the latest.
 * - A reader who left further back gets the row they were on, at the same offset from the top, together with the latest message they
 *   had below them: the timeline returns them there only while that is still the latest message (`useTimelineScroll`).
 * - With none saved, a view that carries on another view of the same conversation (continuity) keeps that view's following state
 *   and, when that view was reading back, its scroll offset.
 * - With nothing to go on, a conversation opens at its latest message.
 */
import type { TimelineReadingContinuityPosition, TimelineReadingPosition } from './useTimelineScroll.js';

export interface ReadingRestore {
  readonly following: boolean;
  readonly anchor?: NonNullable<TimelineReadingPosition['anchor']>;
  /** The latest message the reader had below them when they left; the place returns only while it is still the latest. */
  readonly latest?: string;
  /** A scroll offset taken from the view this one carries on, applied once rows show. */
  readonly scrollTop?: number;
}

export function restoredReading(saved: TimelineReadingPosition | undefined, continuity: TimelineReadingContinuityPosition | undefined): ReadingRestore {
  if (saved?.anchor && !saved.following) return saved.latest === undefined ? { following: true } : { following: false, anchor: saved.anchor, latest: saved.latest };
  const following = saved?.following ?? continuity?.following ?? true;
  return {
    following,
    ...(!saved && !following && continuity?.scrollTop !== undefined ? { scrollTop: continuity.scrollTop } : {}),
  };
}
