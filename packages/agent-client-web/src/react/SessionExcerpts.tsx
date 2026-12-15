import { createContext, useContext } from 'react';
import type { Translate } from '@orchardworks/agent-client';
import { useTranslate } from './locale.js';
import { splitCutReply, splitSessionExcerpts, splitSessionReferences, type AgentTimelineItem, type SessionExcerpt, type SessionReferenceNote } from '@orchardworks/agent-remote-protocol';

/** Opens the session an excerpt was quoted from; without it, an excerpt only names its source. */
export const SessionExcerptNavigation = createContext<((source: SessionExcerpt['source']) => void | Promise<void>) | undefined>(undefined);

type UserMessage = Extract<AgentTimelineItem, { type: 'user_message' }>;
/** The user's own message with the excerpts it carries at its end taken out. */
export function withoutSessionExcerpts(item: UserMessage): { item: UserMessage; excerpts: SessionExcerpt[] } {
  const last = item.content?.at(-1);
  if (item.content && last?.type === 'text') {
    const split = splitSessionExcerpts(last.text);
    if (!split.excerpts.length) return { item, excerpts: [] };
    const content = split.text ? [...item.content.slice(0, -1), { ...last, text: split.text }] : item.content.slice(0, -1);
    return { item: { ...item, text: splitSessionExcerpts(item.text).text, content }, excerpts: split.excerpts };
  }
  const split = splitSessionExcerpts(item.text);
  return split.excerpts.length ? { item: { ...item, text: split.text }, excerpts: split.excerpts } : { item, excerpts: [] };
}

/**
 * The user's message with the notes a Host added at the end of its text, before any excerpts, taken out: the reference note, which is shown,
 * and a cut reply's note, which tells the agent what the person already sees above (IM audit N26).
 */
export function withoutSessionReferences(item: UserMessage): { item: UserMessage; note?: SessionReferenceNote } {
  const referenced = withoutLastNote(item, text => { const split = splitSessionReferences(text); return split.note ? { text: split.text, note: split.note } : undefined; });
  const cut = withoutLastNote(referenced.item, text => { const split = splitCutReply(text); return split.words === undefined ? undefined : { text: split.text }; });
  return referenced.note ? { item: cut.item, note: referenced.note } : { item: cut.item };
}
type NoteSplit = (text: string) => { text: string; note?: SessionReferenceNote } | undefined;
/** The message with one note taken off the end of its text, or off its last text part. */
function withoutLastNote(item: UserMessage, split: NoteSplit): { item: UserMessage; note?: SessionReferenceNote } {
  const last = item.content?.at(-1);
  if (item.content && last?.type === 'text') {
    const taken = split(last.text);
    if (!taken) return { item };
    const content = taken.text ? [...item.content.slice(0, -1), { ...last, text: taken.text }] : item.content.slice(0, -1);
    return { item: { ...item, text: split(item.text)?.text ?? item.text, content }, ...(taken.note ? { note: taken.note } : {}) };
  }
  const taken = split(item.text);
  return taken ? { item: { ...item, text: taken.text }, ...(taken.note ? { note: taken.note } : {}) } : { item };
}

/** The references a message told its agent about, each opening its session where the page can. */
export function SessionReferenceNoteView({ note }: { note?: SessionReferenceNote }) {
  const t = useTranslate();
  const navigate = useContext(SessionExcerptNavigation);
  if (!note) return null;
  return <p className="agent-session-references" aria-label={t('timeline.references.label')}>
    <span className="agent-session-excerpt-kicker">{t('timeline.references.heading')}</span>
    {note.references.length ? note.references.map(reference => {
      const [hostId, providerId, ...rest] = reference.address.split('/');
      const title = reference.title || t('timeline.excerpt.untitled');
      const source = { ...(hostId && hostId !== 'local' ? { hostId } : {}), providerId: providerId ?? '', nativeSessionId: rest.join('/'), title };
      return navigate && source.providerId && source.nativeSessionId
        ? <button key={reference.address} type="button" title={reference.address} onClick={() => void navigate(source)}>{title}</button>
        : <span key={reference.address} title={reference.address}>{title}</span>;
    }) : <span>{t('common.none')}</span>}
  </p>;
}

export function excerptMessageCount(excerpt: SessionExcerpt): number {
  return excerpt.segments.reduce((total, segment) => total + segment.length, 0);
}

/** Quoted excerpts read as attachments of the message, collapsed to their source until opened. */
export function SessionExcerptList({ excerpts }: { excerpts: readonly SessionExcerpt[] }) {
  const t = useTranslate();
  const navigate = useContext(SessionExcerptNavigation);
  if (!excerpts.length) return null;
  return <ul className="agent-session-excerpts" aria-label={t('timeline.excerpt.label')}>
    {excerpts.map(excerpt => {
      const count = excerptMessageCount(excerpt);
      return <li key={excerpt.id}><details className="agent-session-excerpt">
        <summary>
          <span className="agent-session-excerpt-kicker">{t('timeline.excerpt.quoted')}</span>
          <span className="agent-session-excerpt-title">{excerpt.source.title || t('timeline.excerpt.untitled')}</span>
          <span className="agent-session-excerpt-count">{t('timeline.excerpt.messages', { count })}{excerpt.segments.length > 1 ? ` ${t('timeline.excerpt.parts', { count: excerpt.segments.length })}` : ''}</span>
        </summary>
        <div className="agent-session-excerpt-body">
          {navigate ? <button type="button" className="agent-session-excerpt-open" onClick={() => void navigate(excerpt.source)}>{t('timeline.excerpt.openSource')}</button> : null}
          {excerpt.segments.map((segment, index) => <ol key={index} className="agent-session-excerpt-segment">
            {segment.map((row, rowIndex) => <li key={rowIndex} data-role={row.role}>
              <span className="agent-session-excerpt-role">{t(row.role === 'user' ? 'timeline.excerpt.user' : row.role === 'assistant' ? 'timeline.excerpt.assistant' : 'timeline.excerpt.tool')}</span>
              <span className="agent-session-excerpt-text">{row.role === 'tool' ? toolSummary(row.text, t) : row.text}</span>
            </li>)}
          </ol>)}
        </div>
      </details></li>;
    })}
  </ul>;
}

function toolSummary(text: string, t: Translate): string {
  try {
    const value = JSON.parse(text) as { name?: unknown; status?: unknown };
    return [typeof value.name === 'string' ? value.name : t('timeline.excerpt.toolCall'), typeof value.status === 'string' ? value.status : ''].filter(Boolean).join(' · ');
  } catch { return t('timeline.excerpt.toolCall'); }
}
