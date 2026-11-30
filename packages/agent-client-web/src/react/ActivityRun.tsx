import type { ReactNode } from 'react';
import { ActivityGroup } from '../primitives/Disclosure.js';
import { ActivityRunContext } from './items/TaskInputItem.js';
import { TimelineEntry } from './TimelineEntry.js';
import { useTranslate } from './locale.js';
import type { TimelineRenderEntry } from './timeline-render-model.js';

/**
 * A run of bookkeeping events (standing instructions, routines that ran, item changes, other assistants' messages) as one Activity line
 * on the bubbles' left edge: "3 background events". Closed, it is one entry of the timeline under the first event's key; open, the
 * events are its own entries, shown plainly inside the line, so time, Trace and the reading position see every one of them.
 */
export function ActivityRun({ entries, count, expanded, toggle, renderEntry }: {
  entries: readonly TimelineRenderEntry[]; count: number; expanded: boolean; toggle(): void; renderEntry(entry: TimelineRenderEntry): ReactNode;
}) {
  const t = useTranslate();
  const first = entries[0]!;
  const summary = t('timeline.activity.events', { count });
  return expanded
    ? <div className="agent-activity-run"><ActivityGroup summary={summary} open onToggle={() => toggle()}><ActivityRunContext.Provider value>{entries.map(entry => <li key={entry.key}>{renderEntry(entry)}</li>)}</ActivityRunContext.Provider></ActivityGroup></div>
    : <TimelineEntry entryKey={first.key} timestamp={first.entry.timestamp} sent={false} inspected={false}><div className="agent-activity-run"><ActivityGroup summary={summary} open={false} onToggle={() => toggle()}><li /></ActivityGroup></div></TimelineEntry>;
}
