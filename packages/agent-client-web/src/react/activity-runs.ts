import { parseTaskInputs, splitCutReply, splitSessionReferences, type AgentTimelineItem, type ProjectedTimelineEntry } from '@orchardworks/agent-remote-protocol';
import { mergeAdjacent, timelineEntryKey, type ExchangeMarker, type Turn, type TurnExchanges } from '@orchardworks/agent-client';
import { foldedEventCount, onlyFoldedEvents } from './items/TaskInputItem.js';

/** The task inputs a person's message row carries, when it is a frame the Relay wrote rather than something the person typed. */
export function taskInputsOf(item: AgentTimelineItem) {
  return item.type === 'user_message' && !item.content?.some(part => part.type !== 'text') ? parseTaskInputs(splitCutReply(splitSessionReferences(item.text).text).text) : undefined;
}

export type TimelineBlock =
  | { readonly kind: 'turn'; readonly index: number; /** The turn's own message is in the Activity line or the marker lines before it. */ readonly hidePrompt: boolean }
  | { readonly kind: 'activity'; readonly key: string; readonly entries: readonly ProjectedTimelineEntry[]; readonly count: number;
    /** Every turn the line stands for, and those of them that show nothing else (the turn after the line, which has a body, is not one). */
    readonly turns: readonly number[]; readonly absorbed: readonly number[] }
  /** Consecutive turns that were nothing but exchanges with other bots: their marker lines, merged by bot. */
  | { readonly kind: 'exchanges'; readonly key: string; readonly markers: readonly ExchangeMarker[]; readonly turns: readonly number[] };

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
 *
 * With `exchanges` (a bot's conversation whose messages with other bots show as marker lines), other assistants' messages are not events: a
 * turn opened by nothing but them shows its markers in place of its message, and consecutive such turns that said nothing are one run of
 * marker lines, merged by bot (two-party threads, X3).
 */
export function activityBlocks(turns: readonly Turn[], revealed: ReadonlySet<string> = new Set(), exchanges?: readonly TurnExchanges[]): readonly TimelineBlock[] {
  const blocks: TimelineBlock[] = [];
  const on = !!exchanges;
  let run: { entries: ProjectedTimelineEntry[]; count: number; turns: number[] } = { entries: [], count: 0, turns: [] };
  let talk: { markers: ExchangeMarker[]; turns: number[]; key: string } | undefined;
  const line = (absorbed: readonly number[]): TimelineBlock => ({ kind: 'activity', key: `activity:${timelineEntryKey(run.entries[0]!)}`, entries: run.entries, count: run.count, turns: run.turns, absorbed });
  /** Ends the run at the end of the timeline or before a turn that is not an event. */
  const flush = () => {
    if (run.entries.length >= 2) blocks.push(line(run.turns));
    else for (const index of run.turns) blocks.push({ kind: 'turn', index, hidePrompt: false });
    run = { entries: [], count: 0, turns: [] };
  };
  const flushTalk = () => {
    if (talk) blocks.push({ kind: 'exchanges', key: talk.key, markers: mergeAdjacent(talk.markers), turns: talk.turns });
    talk = undefined;
  };
  turns.forEach((turn, index) => {
    const placed = exchanges?.[index];
    if (placed?.promptIsExchange) {
      flush();
      if (quiet(turn, revealed)) {
        talk ??= { markers: [], turns: [], key: `exchanges:${turn.key}` };
        talk.markers.push(...placed.lead, ...placed.tail); talk.turns.push(index);
        return;
      }
      flushTalk();
      blocks.push({ kind: 'turn', index, hidePrompt: true });
      return;
    }
    flushTalk();
    const inputs = turn.prompt ? taskInputsOf(turn.prompt.item) : undefined;
    const events = inputs && onlyFoldedEvents(inputs, on) ? foldedEventCount(inputs, on) : 0;
    if (!events) { flush(); blocks.push({ kind: 'turn', index, hidePrompt: false }); return; }
    run.entries.push(turn.prompt!); run.count += events; run.turns.push(index);
    if (quiet(turn, revealed)) return;
    // This turn has a body of its own: the run ends here, and its events lead the turn without repeating on it.
    if (run.entries.length >= 2) { blocks.push(line(run.turns.slice(0, -1))); blocks.push({ kind: 'turn', index, hidePrompt: true }); }
    else blocks.push({ kind: 'turn', index, hidePrompt: false });
    run = { entries: [], count: 0, turns: [] };
  });
  flush();
  flushTalk();
  return blocks;
}
