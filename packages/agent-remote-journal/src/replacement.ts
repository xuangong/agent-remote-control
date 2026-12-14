import type { JournalItem, JournalItemInput } from './types.js';

type ReplacementEntry =
  | { kind: 'reread'; complete: JournalItemInput }
  | { kind: 'carried'; item: JournalItem };

/**
 * The order of a new epoch: the reread items, with every old item the reread cannot reproduce kept right after the nearest
 * preceding old item that survives, or before the first reread item when none does. Carried items keep their relative order.
 * The reread cannot reproduce a live-only item, nor an open item it lacks: words that streamed while the native runtime never
 * wrote them down, as a CLI killed mid-reply leaves them. Such an open item is carried as live-only, so the next window, which
 * lacks it too, finds it held and changes nothing; a reread that later holds its key replaces it.
 */
export function replacementOrder(previous: readonly JournalItem[], reread: readonly JournalItemInput[]): ReplacementEntry[] {
  const rereadKeys = new Set(reread.map(({ row }) => row.itemKey));
  const carriedAfter = new Map<string | null, JournalItem[]>();
  let anchor: string | null = null;
  for (const item of previous) {
    if (rereadKeys.has(item.itemKey)) {
      anchor = item.itemKey;
    } else if (item.liveOnly || item.state === 'open') {
      const carried = carriedAfter.get(anchor);
      if (carried) carried.push(item);
      else carriedAfter.set(anchor, [item]);
    }
  }
  const carried = (key: string | null): ReplacementEntry[] =>
    (carriedAfter.get(key) ?? []).map(item => ({ kind: 'carried', item: item.liveOnly ? item : { ...item, liveOnly: true } }));
  return [
    ...carried(null),
    ...reread.flatMap((complete): ReplacementEntry[] => [{ kind: 'reread', complete }, ...carried(complete.row.itemKey)]),
  ];
}
