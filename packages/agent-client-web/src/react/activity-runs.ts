import { parseTaskInputs, splitSessionReferences, type AgentTimelineItem, type ProjectedTimelineEntry } from '@orchardworks/agent-remote-protocol';
import { timelineEntryKey, type Turn } from '@orchardworks/agent-client';
import { foldedEventCount, onlyFoldedEvents } from './items/TaskInputItem.js';

/** The task inputs a person's message row carries, when it is a frame the Relay wrote rather than something the person typed. */
export function taskInputsOf(item: AgentTimelineItem) {
  return item.type === 'user_message' && !item.content?.some(part => part.type !== 'text') ? parseTaskInputs(splitSessionReferences(item.text).text) : undefined;
}

export type TimelineBlock =
  | { readonly kind: 'turn'; readonly index: number; /** The turn's own message is in the Activity line before it. */ readonly hidePrompt: boolean }
  | { readonly kind: 'activity'; readonly key: string; readonly entries: readonly ProjectedTimelineEntry[]; readonly count: number;
    /** Every turn the line stands for, and those of them that show nothing else (the turn after the line, which has a body, is not one). */
    readonly turns: readonly number[]; readonly absorbed: readonly number[] };

/** A turn that said nothing and did nothing that matters: bookkeeping events, then at most routine work that went well. */
function quiet(turn: Turn, revealed: ReadonlySet<string>): boolean {
  if (turn.state !== 'ended' || turn.answer.length || turn.letters.length) return false;
  if (turn.work.some(step => step.state === 'failed' || step.kind === 'interaction_receipt' || step.kind === 'notice')) return false;
  return ![turn.prompt, ...turn.work.flatMap(step => step.entries)].some(entry => entry && revealed.has(timelineEntryKey(entry)));
}

/**
 * What the conversation shows, turn by turn. The conversation is messages, approvals, questions and failures; bookkeeping events (standing
 * instructions, routines that ran, item and chief changes, other assistants' messages) fold into one Activity line per run of consecutive
 * events. A run is the events of consecutive turns that said nothing, plus the events that opened the turn that finally did. A lone event
 * stays on its turn. Search and Trace targets in a folded turn keep that turn on screen.
 */
export function activityBlocks(turns: readonly Turn[], revealed: ReadonlySet<string> = new Set()): readonly TimelineBlock[] {
  const blocks: TimelineBlock[] = [];
  let run: { entries: ProjectedTimelineEntry[]; count: number; turns: number[] } = { entries: [], count: 0, turns: [] };
  const line = (absorbed: readonly number[]): TimelineBlock => ({ kind: 'activity', key: `activity:${timelineEntryKey(run.entries[0]!)}`, entries: run.entries, count: run.count, turns: run.turns, absorbed });
  /** Ends the run at the end of the timeline or before a turn that is not an event. */
  const flush = () => {
    if (run.entries.length >= 2) blocks.push(line(run.turns));
    else for (const index of run.turns) blocks.push({ kind: 'turn', index, hidePrompt: false });
    run = { entries: [], count: 0, turns: [] };
  };
  turns.forEach((turn, index) => {
    const inputs = turn.prompt ? taskInputsOf(turn.prompt.item) : undefined;
    const events = inputs && onlyFoldedEvents(inputs) ? foldedEventCount(inputs) : 0;
    if (!events) { flush(); blocks.push({ kind: 'turn', index, hidePrompt: false }); return; }
    run.entries.push(turn.prompt!); run.count += events; run.turns.push(index);
    if (quiet(turn, revealed)) return;
    // This turn has a body of its own: the run ends here, and its events lead the turn without repeating on it.
    if (run.entries.length >= 2) { blocks.push(line(run.turns.slice(0, -1))); blocks.push({ kind: 'turn', index, hidePrompt: true }); }
    else blocks.push({ kind: 'turn', index, hidePrompt: false });
    run = { entries: [], count: 0, turns: [] };
  });
  flush();
  return blocks;
}
