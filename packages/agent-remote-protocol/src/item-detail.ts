import type { AgentToolDetail } from './interactions.js';
import type { AgentTimelineItem } from './timeline.js';

/**
 * An item without its detail: the same item, kept to what names it and says how it went. One rule for every place that keeps
 * or shows work without its content: the journal's older history (a backfill, and the bodies it lets go of), a bot's content
 * read and a page that shows a step whose detail stays on the computer.
 *
 * - The person's and the agents' words (`user_message`, `assistant_message`, `agent_communication`), questions and their
 *   answers (`interaction`), plans (`todo`), errors and compactions are their own detail: they are kept whole.
 * - A tool call keeps its name, its status, its error and the words that name what it did (the command, the file, the query,
 *   the address), each cut to `ITEM_TITLE_MAX_CHARS`; its result (the output) is dropped.
 * - Reasoning keeps its place and drops its text.
 *
 * A row carries `detail: 'host'` when its item is without its detail; the digest stays the digest of the whole item, so a
 * reader that compares the two finds them equal, and a fill with the whole item restores it.
 */
export const ITEM_DETAIL_ON_HOST = 'host' as const;
export type ItemDetailPlace = typeof ITEM_DETAIL_ON_HOST;
export const ITEM_TITLE_MAX_CHARS = 200;

const cut = (text: string) => (text.length > ITEM_TITLE_MAX_CHARS ? `${text.slice(0, ITEM_TITLE_MAX_CHARS - 1)}…` : text);

function detailTitle(detail: AgentToolDetail): AgentToolDetail {
  switch (detail.type) {
    case 'shell': return { type: 'shell', command: cut(detail.command), ...(detail.cwd ? { cwd: cut(detail.cwd) } : {}) };
    case 'read': case 'edit': case 'write': return { type: detail.type, filePath: cut(detail.filePath) };
    case 'search': return { type: 'search', query: cut(detail.query) };
    case 'fetch': return { type: 'fetch', url: cut(detail.url) };
    case 'other': return { type: 'other', description: cut(detail.description) };
  }
}

/** Whether an item has detail that `withoutDetail` lets go of. */
export function hasDetail(item: AgentTimelineItem): boolean {
  return item.type === 'tool_call' || item.type === 'reasoning' && item.text.length > 0;
}

/** The item without its detail; an item that is its own detail comes back as it is. */
export function withoutDetail(item: AgentTimelineItem): AgentTimelineItem {
  if (item.type === 'reasoning') return { type: 'reasoning', text: '', ...(item.background ? { background: item.background } : {}) };
  if (item.type !== 'tool_call') return item;
  const { result: _result, ...kept } = item;
  const base = { ...kept, detail: detailTitle(item.detail) };
  return base.status === 'failed' ? { ...base, error: cut(base.error) } : base;
}

/** The short name of a step, as a work line of a content read names it: the tool's name, "thinking", "request", "notice", else the kind. */
export function itemStepName(item: AgentTimelineItem): string {
  switch (item.type) {
    case 'tool_call': return item.name;
    case 'reasoning': return 'thinking';
    case 'interaction': return 'request';
    case 'error': return 'notice';
    default: return item.type;
  }
}

/** Whether a step failed, as a work line counts it. */
export const itemStepFailed = (item: AgentTimelineItem): boolean => item.type === 'error' || (item.type === 'tool_call' || item.type === 'compaction') && item.status === 'failed';
