import { createContext, lazy, Suspense } from 'react';
import type { ProjectedTimelineEntry } from '@orchardworks/agent-remote-protocol';


/** Reads the detail of rows that stay on the computer; the rows come back through the replica, and the answer names the keys it could not reach. */
export type ItemDetailReader = (itemKeys: readonly string[]) => Promise<{ readonly onHost: readonly string[] }>;

export const ItemDetailContext = createContext<ItemDetailReader | undefined>(undefined);

const OpenedItemDetail = lazy(() => import('./OpenedItemDetail.js'));

/**
 * What an opened step without its detail shows where its output or text would be. It asks for the detail once while it is on
 * screen, so a step closed and opened again asks again; a row that is filled has its detail and does not render this. The
 * asking code loads with the first such step opened.
 */
export function HostItemDetail({ entry }: { readonly entry: ProjectedTimelineEntry | undefined }) {
  return <Suspense fallback={null}><OpenedItemDetail itemKey={entry?.itemKey} /></Suspense>;
}
