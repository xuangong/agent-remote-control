import { useContext, useEffect, useState } from 'react';

import { ItemDetailContext } from './ItemDetail.js';
import { useTranslate } from './locale.js';

/** Asks for the detail of an item key, says "Loading details…" until the answer, then "Details are on the computer" if the row was not filled. */
export default function OpenedItemDetail({ itemKey }: { readonly itemKey: string | undefined }) {
  const t = useTranslate();
  const read = useContext(ItemDetailContext);
  const [answered, setAnswered] = useState(false);
  useEffect(() => {
    if (itemKey === undefined || !read) return;
    let current = true;
    const answer = () => { if (current) setAnswered(true); };
    void read([itemKey]).then(answer, answer);
    return () => { current = false; };
  }, [itemKey, read]);
  return <p className="agent-detail-note" role="status">{t(read && !answered ? 'timeline.detail.loading' : 'timeline.detail.onComputer')}</p>;
}
