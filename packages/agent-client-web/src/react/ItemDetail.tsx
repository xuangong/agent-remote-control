import { createContext } from 'react';

/** Reads the detail of rows that stay on the computer; the rows come back through the replica, and the answer names the keys it could not reach. */
export type ItemDetailReader = (itemKeys: readonly string[]) => Promise<{ readonly onHost: readonly string[] }>;

export const ItemDetailContext = createContext<ItemDetailReader | undefined>(undefined);
