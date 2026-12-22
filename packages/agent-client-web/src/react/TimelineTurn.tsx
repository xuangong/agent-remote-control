import { memo, type ReactNode } from 'react';
import type { ProjectedTimelineEntry } from '@orchardworks/agent-remote-protocol';
import { timelineEntryKey, withRemarksShown, workSummary, type Turn, type TurnExchanges, type WorkDisclosure, type WorkStep } from '@orchardworks/agent-client';
import { ExchangeMarkers } from './exchanges/ExchangeMarkers.js';
import { WorkSummaryLine } from '../primitives/WorkSummaryLine.js';
import { BackgroundActivityGroup } from './BackgroundActivityGroup.js';
import { RuntimeNoticeGroup, type RuntimeNoticePresentation } from './RuntimeNoticeGroup.js';
import { TimelineStepLevel } from './TimelineDisplay.js';
import { blankAssistantMessage, type TimelineRenderEntry } from './timeline-render-model.js';
import { useTranslate } from './locale.js';

export interface TurnRowOptions extends RuntimeNoticePresentation {
  readonly foot?: 'avatar' | 'still' | 'space';
  /** The person's message may be edited from here (the turn's prompt only). */
  readonly editable?: boolean;
}
export type RenderTurnEntry = (row: TimelineRenderEntry, options?: TurnRowOptions) => ReactNode;

export interface GroupDisclosure {
  isExpanded(entries: readonly TimelineRenderEntry[]): boolean;
  toggle(entries: readonly TimelineRenderEntry[]): void;
}

const row = (entry: ProjectedTimelineEntry): TimelineRenderEntry => ({ entry, key: timelineEntryKey(entry) });
/** Where a bubble sits in its answer's stack, so the stack reads as one reply. */
const stackPosition = (entry: ProjectedTimelineEntry, bubbles: readonly ProjectedTimelineEntry[]) =>
  bubbles.length === 1 ? 'single' : entry === bubbles[0] ? 'first' : entry === bubbles.at(-1) ? 'last' : 'middle';

/**
 * One turn of the conversation (I3 plan, section 4.8): a day line when the day changes or half an hour passed, the person's
 * bubble, the work line with the turn's steps in place, answered interactions as their own lines, the answer bubbles with
 * the assistant's avatar at the foot of the last, and the letters. In content only (Concise) every message the assistant wrote
 * in the turn is an answer bubble, in order, and the work line holds the steps alone. The rows are today's item renderers.
 */
interface TimelineTurnProps {
  turn: Turn;
  disclosure: WorkDisclosure;
  onToggle(key: string, open: boolean): void;
  /** Renders a row; a new function when something every row reads changes (a search or Trace target, the selection, resources). */
  renderEntry: RenderTurnEntry;
  /** Whether the person's message of this turn may be edited from here. */
  promptEditable: boolean;
  /** The conversation's last turn: its answer's avatar moves, earlier ones rest. */
  latest: boolean;
  groups: GroupDisclosure;
  separator?: { readonly label: string; readonly timestamp: string };
  /** The turn's message is bookkeeping already shown in the Activity line before the turn. */
  hidePrompt?: boolean;
  /** Its exchanges with other bots as marker lines: those that opened it lead it, those it sent stand before its answer. */
  exchanges?: TurnExchanges;
  /** What follows the turn's own rows: requests waiting for the person and the live line, on the last turn. */
  after?: ReactNode;
}

/** A turn renders again only when its own rows, its disclosure, its day line or what every row reads change: a new message costs one turn. */
function sameTurn(previous: TimelineTurnProps, next: TimelineTurnProps): boolean {
  return previous.turn === next.turn && previous.promptEditable === next.promptEditable && previous.latest === next.latest
    && previous.disclosure.line === next.disclosure.line && previous.disclosure.steps === next.disclosure.steps
    && previous.disclosure.remarks === next.disclosure.remarks
    && previous.hidePrompt === next.hidePrompt && previous.separator?.label === next.separator?.label && previous.separator?.timestamp === next.separator?.timestamp
    && previous.onToggle === next.onToggle && previous.renderEntry === next.renderEntry && previous.groups === next.groups
    && previous.after === next.after && previous.exchanges === next.exchanges;
}

export const TimelineTurn = memo(function TimelineTurn({ turn: folded, disclosure, onToggle, renderEntry, promptEditable, latest, groups, separator, hidePrompt, after, exchanges }: TimelineTurnProps) {
  const t = useTranslate();
  const turn = disclosure.remarks === 'shown' ? withRemarksShown(folded) : folded;
  const bubbles = turn.answer.filter(entry => !blankAssistantMessage(entry.item));
  const receipts = turn.work.filter(step => step.kind === 'interaction_receipt');
  const steps = turn.work.filter(step => step.kind !== 'interaction_receipt');
  const summary = workSummary(turn.work, t);
  return <div className="agent-turn" data-turn-key={turn.key} data-turn-state={turn.state}>
    {separator ? <div className="agent-day-separator" role="separator" aria-label={separator.label}>
      <time dateTime={separator.timestamp}>{separator.label}</time>
    </div> : null}
    {turn.prompt && !hidePrompt ? renderEntry(row(turn.prompt), { editable: promptEditable }) : null}
    {exchanges?.lead.length ? <ExchangeMarkers markers={exchanges.lead} /> : null}
    {steps.length ? <WorkSummaryLine className="agent-work-line" summary={summary.text} open={disclosure.line === 'open'} onToggle={() => onToggle(turn.key, disclosure.line === 'open')}
      note={summary.failed ? t('work.failed', { count: summary.failed }) : undefined}>
      <TimelineStepLevel.Provider value={disclosure.steps}>
        <div className="agent-work-steps" data-step-level={disclosure.steps}>
          {steps.map(step => <WorkStepRows key={step.key} step={step} renderEntry={renderEntry} groups={groups} />)}
        </div>
      </TimelineStepLevel.Provider>
    </WorkSummaryLine> : null}
    {receipts.map(step => renderEntry(row(step.entries[0]!)))}
    {exchanges?.tail.length ? <ExchangeMarkers markers={exchanges.tail} /> : null}
    {turn.answer.map(entry => blankAssistantMessage(entry.item) ? renderEntry(row(entry)) :
      renderEntry({ ...row(entry), messageGroup: stackPosition(entry, bubbles) },
        { foot: entry === bubbles.at(-1) ? latest ? 'avatar' : 'still' : 'space' }))}
    {turn.letters.map(entry => renderEntry(row(entry)))}
    {after}
  </div>;
}, sameTurn);

function WorkStepRows({ step, renderEntry, groups }: { step: WorkStep; renderEntry: RenderTurnEntry; groups: GroupDisclosure }) {
  const rows = step.entries.map(row);
  if (step.kind === 'background') {
    const checks = new Set(step.entries.flatMap(entry => entry.item.background ? [entry.item.background.id] : [])).size;
    return <BackgroundActivityGroup entries={rows} count={checks || 1} expanded={groups.isExpanded(rows)} toggle={() => groups.toggle(rows)} renderEntry={entry => renderEntry(entry)} />;
  }
  if (step.kind === 'notice') {
    return <RuntimeNoticeGroup entries={rows as Parameters<typeof RuntimeNoticeGroup>[0]['entries']} expanded={groups.isExpanded(rows)} toggle={() => groups.toggle(rows)} renderEntry={renderEntry} />;
  }
  return <>{rows.map(entry => renderEntry(entry))}</>;
}
