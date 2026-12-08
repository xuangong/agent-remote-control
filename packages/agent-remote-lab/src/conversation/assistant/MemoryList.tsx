import { useState } from 'react';
import { BOT_FACT_LIMIT, PROFILE_ENTRIES, type BotFact } from '@orchardworks/agent-remote-protocol';
import { Button, TextInput } from '@orchardworks/agent-client-web/primitives';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import { IconButton } from '../../ui/IconButton.js';
import { DetailsBody, DetailsEmpty, DetailsRows } from './details-kit.js';

/** A bot's memory profile as the person keeps it: the facts every turn of the bot sees, which they add, change or delete beside the bot's own (at most 24). */
export interface MemoryChoice { readonly facts: readonly BotFact[]; save(facts: readonly BotFact[]): void }

export function MemoryList({ memory }: { memory: MemoryChoice }) {
  const t = useTranslate();
  const [editing, setEditing] = useState<{ id: string; text: string }>();
  const [adding, setAdding] = useState('');
  const add = () => {
    const text = adding.trim();
    if (!text || memory.facts.length >= PROFILE_ENTRIES) return;
    memory.save([...memory.facts, { id: `f${crypto.randomUUID().replace(/-/g, '').slice(0, 8)}`, text }]);
    setAdding('');
  };
  const change = (id: string, text: string | undefined) => {
    memory.save(memory.facts.flatMap(fact => fact.id !== id ? [fact] : text === undefined ? [] : [{ id, text }]));
    setEditing(undefined);
  };
  return <>
    {memory.facts.length ? <DetailsRows>{memory.facts.map(fact => <li key={fact.id} className="lab-memory-fact">
      {editing?.id === fact.id ? <>
        <TextInput aria-label={t('details.memoryFact')} value={editing.text} maxLength={BOT_FACT_LIMIT} onChange={event => setEditing({ id: fact.id, text: event.target.value })} />
        <span className="lab-memory-actions">
          <Button size="small" variant="primary" disabled={!editing.text.trim() || editing.text.trim() === fact.text} onClick={() => change(fact.id, editing.text.trim())}>{t('details.memorySave')}</Button>
          <Button size="small" variant="plain" onClick={() => setEditing(undefined)}>{t('details.memoryCancel')}</Button>
        </span>
      </> : <>
        <span className="lab-memory-text">{fact.text}{fact.via === 'review' ? <small className="lab-memory-badge" data-via="review"> · {t('library.review.onReview')}</small> : null}</span>
        <span className="lab-memory-actions">
          <IconButton icon="pencil" label={t('details.memoryEdit')} onClick={() => setEditing({ id: fact.id, text: fact.text })} />
          <IconButton icon="trash" label={t('details.memoryDelete')} onClick={() => change(fact.id, undefined)} />
        </span>
      </>}
    </li>)}</DetailsRows> : <DetailsEmpty>{t('details.memoryEmpty')}</DetailsEmpty>}
    {memory.facts.length < PROFILE_ENTRIES ? <DetailsBody><form className="lab-memory-add" onSubmit={event => { event.preventDefault(); add(); }}>
      <TextInput aria-label={t('details.memoryNew')} placeholder={t('details.memoryNew')} value={adding} maxLength={BOT_FACT_LIMIT} onChange={event => setAdding(event.target.value)} />
      <IconButton type="submit" icon="plus" label={t('details.memoryAdd')} disabled={!adding.trim()} />
    </form></DetailsBody> : null}
  </>;
}
