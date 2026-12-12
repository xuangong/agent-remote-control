import { useContext, useEffect, useRef, useState } from 'react';

import { ItemDetailContext } from './ItemDetail.js';
import { useTranslate } from './locale.js';

/**
 * What an opened step without its detail shows where its output or text would be. It asks for the detail of the item key once while
 * it is on screen (a step closed and opened again asks again), says "Loading details…" until the answer, then "Details are on the computer" if the row was not filled.
 * A row that is filled has its detail and does not render this.
 */
export function OpenedItemDetail({ itemKey }: { readonly itemKey: string | undefined }) {
  const t = useTranslate();
  const read = useContext(ItemDetailContext);
  // A host that hands a new reader on every render does not ask again.
  const latest = useRef(read);
  latest.current = read;
  const [answered, setAnswered] = useState(false);
  useEffect(() => {
    if (itemKey === undefined || !latest.current) return;
    let current = true;
    const answer = () => { if (current) setAnswered(true); };
    void latest.current([itemKey]).then(answer, answer);
    return () => { current = false; };
  }, [itemKey]);
  return <p className="agent-detail-note" role="status">{t(read && !answered ? 'timeline.detail.loading' : 'timeline.detail.onComputer')}</p>;
}
