import { createContext, useContext, useEffect, useState } from 'react';
import type { ProjectedTimelineEntry } from '@orchardworks/agent-remote-protocol';

import { useTranslate } from './locale.js';

/** Reads the detail of rows that stay on the computer; the rows come back through the replica, and the answer names the keys it could not reach. */
export type ItemDetailReader = (itemKeys: readonly string[]) => Promise<{ readonly onHost: readonly string[] }>;

export const ItemDetailContext = createContext<ItemDetailReader | undefined>(undefined);

/** `whole`: the row has its detail. `loading`: it is being read. `onComputer`: it could not be read; it is asked again when the row is next opened. */
export type ItemDetailState = 'whole' | 'loading' | 'onComputer';

/** Asks once for the detail of a row without it when the row is opened. */
export function useItemDetail(entry: ProjectedTimelineEntry | undefined, expanded: boolean): ItemDetailState {
  const read = useContext(ItemDetailContext);
  const key = entry?.detail === 'host' ? entry.itemKey : undefined;
  const [answered, setAnswered] = useState(false);
  useEffect(() => {
    if (key === undefined || !expanded || !read) return;
    let current = true;
    const answer = () => { if (current) setAnswered(true); };
    read([key]).then(answer, answer);
    return () => { current = false; setAnswered(false); };
  }, [key, expanded, read]);
  if (entry?.detail !== 'host') return 'whole';
  return expanded && read && !answered ? 'loading' : 'onComputer';
}

/** What a row without its detail says where its output or text would be. */
export function ItemDetailNote({ state }: { readonly state: Exclude<ItemDetailState, 'whole'> }) {
  const t = useTranslate();
  return <p className="agent-detail-note" role="status">{t(state === 'loading' ? 'timeline.detail.loading' : 'timeline.detail.onComputer')}</p>;
}
