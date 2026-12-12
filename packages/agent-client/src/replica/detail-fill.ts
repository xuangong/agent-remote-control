import type { ProjectedTimelineEntry } from '@orchardworks/agent-remote-protocol';

import type { AgentReplicaState } from './types.js';
import { timelineEntryKey } from './timeline-entry-key.js';

/**
 * Entries read whole replace the held detail-less entries of the same item key. The held row keeps its place (sequence and
 * source ranges); every other field comes from the whole entry, which no longer says its detail stays on the computer.
 */
export function applyDetailFill(state: AgentReplicaState, whole: readonly ProjectedTimelineEntry[]): AgentReplicaState {
  const byKey = new Map<string, ProjectedTimelineEntry>();
  for (const entry of whole) if (entry.itemKey !== undefined) byKey.set(entry.itemKey, entry);
  if (byKey.size === 0) return state;
  let changed = false;
  const entries = state.timeline.entries.map((held) => {
    if (held.detail !== 'host') return held;
    const filled = byKey.get(timelineEntryKey(held));
    if (!filled) return held;
    changed = true;
    const { detail: _detail, ...rest } = structuredClone(filled);
    return { ...rest, seqStart: held.seqStart, seqEnd: held.seqEnd, sourceSeqRanges: held.sourceSeqRanges };
  });
  return changed ? { ...state, timeline: { ...state.timeline, entries } } : state;
}
