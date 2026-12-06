import { searchChildList } from '@orchardworks/agent-client';
import { useState, type ReactNode } from 'react';
import { Disclosure } from '../primitives/Disclosure.js';
import { TextInput } from '../primitives/Field.js';
import { useTranslate } from './locale.js';

/**
 * The ended children a list does not show by default, behind a closed "Earlier N" line; open, a search box finds them by title.
 * `render` draws the matching items as the list draws its own rows.
 */
export function EarlierChildren<T>({ items, title, render, className }: {
  items: readonly T[]; title(item: T): string; render(items: readonly T[]): ReactNode; className?: string;
}) {
  const t = useTranslate();
  const [query, setQuery] = useState('');
  if (!items.length) return null;
  const found = searchChildList(items, title, query);
  return <Disclosure className={['orchard-earlier-children', className].filter(Boolean).join(' ')} summary={t('timeline.child.earlier', { count: items.length })}>
    <TextInput type="search" boxClassName="orchard-earlier-search" value={query} onChange={event => setQuery(event.currentTarget.value)}
      placeholder={t('timeline.child.search')} aria-label={t('timeline.child.search')} />
    {found.length ? render(found) : <p className="orchard-earlier-empty" role="status">{t('timeline.child.noMatch')}</p>}
  </Disclosure>;
}
