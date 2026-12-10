import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { threadMatches, threadRows, type ThreadRow } from '@orchardworks/agent-client';
import type { BotThread } from '@orchardworks/agent-remote-protocol';
import { Badge } from '../../primitives/Badge.js';
import { Button } from '../../primitives/Button.js';
import { TextInput } from '../../primitives/Field.js';
import { Pill } from '../../primitives/Pill.js';
import { Sheet } from '../../primitives/Sheet.js';
import { useTranslate } from '../locale.js';
import { useNarrowScreen } from '../useNarrowScreen.js';
import { BotFace } from './ExchangeMarkers.js';
import { markThreadSeen, usePairThread } from './use-bot-messages.js';

type ThreadReader = { read(botId: string, query?: { with?: string; before?: string; limit?: number }): Promise<BotThread> };

/**
 * The read-only thread between this conversation's bot and another bot (`docs/superpowers/specs/2026-12-09-two-party-threads-design.md` section 3):
 * a sheet on a phone, a pane beside the conversation on a wider screen. Both avatars, the read-only badge, the messages oldest first with their
 * statuses and receipts, a search, earlier pages on request, and no composer: the footer sends the person back to the bot's own conversation.
 */
export function TwoPartyThread({ me, them, names, reader, revision, onClose, onShowInTrace }: {
  readonly me: string; readonly them: string; readonly names: { readonly me: string; readonly them: string };
  readonly reader: ThreadReader; readonly revision: unknown; onClose(): void;
  /** Opens Trace at the entry that carries a message, when this conversation holds one. */
  readonly onShowInTrace?: (messageId: string) => boolean;
}) {
  const t = useTranslate();
  const narrow = useNarrowScreen();
  const thread = usePairThread(me, them, reader, revision);
  const rows = useMemo(() => threadRows(thread.messages, me), [thread.messages, me]);
  const newestInbound = rows.filter(row => row.side === 'theirs').at(-1)?.message.at;
  useEffect(() => { if (newestInbound !== undefined) markThreadSeen(me, them, newestInbound); }, [me, them, newestInbound]);
  const [query, setQuery] = useState<string | undefined>(undefined);
  const matches = useMemo(() => query === undefined ? [] : threadMatches(rows, query), [rows, query]);
  const [at, setAt] = useState(0);
  const current = matches.length ? matches[Math.min(at, matches.length - 1)] : undefined;
  const list = useRef<HTMLOListElement>(null);
  // The newest message shows on opening; a search moves to its match.
  const opened = useRef(false);
  useEffect(() => {
    const element = list.current;
    if (!element) return;
    if (current) { element.querySelector(`[data-message-id="${current}"]`)?.scrollIntoView({ block: 'center' }); return; }
    if (!opened.current && rows.length) { opened.current = true; element.scrollTop = element.scrollHeight; }
  }, [current, rows.length]);
  const title = t('timeline.thread.title', { them: names.them, me: names.me });
  const body = <div className="agent-thread" data-thread-with={them} aria-label={t('timeline.thread.label', { them: names.them, me: names.me })}>
    <header className="agent-thread-header">
      <span className="agent-thread-pair" aria-hidden="true"><BotFace botId={them} size={32} /><BotFace botId={me} size={32} /></span>
      <span className="agent-thread-heading">
        {narrow ? null : <strong className="agent-thread-title">{title}</strong>}
        <span className="agent-thread-meta">{t('timeline.thread.count', { count: rows.length })}</span>
      </span>
      <Badge label={t('timeline.thread.readOnly')} className="agent-thread-read-only" />
      <Pill variant="plain" className="agent-thread-icon" aria-label={t('timeline.thread.search')} aria-pressed={query !== undefined}
        onClick={() => { setQuery(value => value === undefined ? '' : undefined); setAt(0); }}>
        <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" focusable="false"><circle cx="7" cy="7" r="4.5" /><path d="M10.5 10.5L14 14" /></svg>
      </Pill>
      {narrow ? null : <Pill variant="plain" className="agent-thread-icon" aria-label={t('timeline.thread.close')} onClick={onClose}>
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false"><path d="M4 4l8 8M12 4l-8 8" /></svg>
      </Pill>}
    </header>
    {query !== undefined ? <div className="agent-thread-search" role="search">
      <TextInput autoFocus value={query} aria-label={t('timeline.thread.search')} placeholder={t('timeline.thread.search')}
        onChange={event => { setQuery(event.target.value); setAt(0); }}
        onKeyDown={event => { if (event.key === 'Enter' && matches.length) { event.preventDefault(); setAt(value => (value + (event.shiftKey ? matches.length - 1 : 1)) % matches.length); } if (event.key === 'Escape') { event.stopPropagation(); setQuery(undefined); } }} />
      <span className="agent-thread-search-count" aria-live="polite">{query.trim() ? matches.length ? t('timeline.thread.searchCount', { current: Math.min(at, matches.length - 1) + 1, count: matches.length }) : t('timeline.thread.noMatch') : ''}</span>
      <Button size="small" variant="plain" aria-label={t('timeline.thread.previous')} disabled={matches.length < 2} onClick={() => setAt(value => (value + matches.length - 1) % matches.length)}>↑</Button>
      <Button size="small" variant="plain" aria-label={t('timeline.thread.next')} disabled={matches.length < 2} onClick={() => setAt(value => (value + 1) % matches.length)}>↓</Button>
    </div> : null}
    <ol ref={list} className="agent-thread-messages">
      <li className="agent-thread-edge">{thread.loadOlder ? <Button size="small" variant="plain" onClick={() => void thread.loadOlder!()}>{t('timeline.thread.loadOlder')}</Button>
        : thread.loading ? t('timeline.thread.loading') : thread.error && !rows.length ? t('timeline.thread.unavailable') : rows.length ? t('timeline.thread.start') : t('timeline.thread.empty')}</li>
      {rows.map(row => <ThreadMessage key={row.message.id} row={row} name={row.side === 'mine' ? names.me : names.them} matched={matches.includes(row.message.id)} current={row.message.id === current}
        {...(onShowInTrace ? { onShowInTrace } : {})} />)}
    </ol>
    <footer className="agent-thread-footer">
      <p>{t('timeline.thread.between', { me: names.me, them: names.them })}</p>
      <Button size="small" variant="plain" onClick={onClose}>{t('timeline.thread.writeTo', { me: names.me })}</Button>
    </footer>
  </div>;
  return narrow ? <Sheet open title={title} detent="large" onClose={onClose}>{body}</Sheet>
    : <aside className="agent-thread-pane">{body}</aside>;
}

function ThreadMessage({ row, name, matched, current, onShowInTrace }: { readonly row: ThreadRow; readonly name: string; readonly matched: boolean; readonly current: boolean; readonly onShowInTrace?: (messageId: string) => boolean }) {
  const t = useTranslate();
  const { message } = row;
  const time = new Date(message.at);
  const chips: ReactNode[] = [];
  if (message.status) chips.push(<span key="status" className="agent-thread-chip" data-status={message.status}>{t(`timeline.thread.status.${message.status}`)}</span>);
  else if (message.final) chips.push(<span key="final" className="agent-thread-chip">{t('timeline.thread.status.final')}</span>);
  if (message.urgent) chips.push(<span key="urgent" className="agent-thread-chip" data-urgent="">{t('timeline.thread.urgent')}</span>);
  return <li className="agent-thread-message" data-side={row.side} data-message-id={message.id} data-matched={matched || undefined} data-current={current || undefined}>
    {row.showSender ? <p className="agent-thread-sender"><BotFace botId={message.from} size={20} /><span>{name}</span></p> : null}
    <div className="agent-thread-bubble">
      {row.quote ? <p className="agent-thread-quote">{t('timeline.thread.inReplyTo', { text: row.quote })}</p> : null}
      <p className="agent-thread-text">{message.text}</p>
    </div>
    <p className="agent-thread-foot">
      {chips}
      <time dateTime={time.toISOString()}>{time.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>
      {row.side === 'mine' ? <span className="agent-thread-receipt" data-receipt={row.receipt}>{t(`timeline.thread.receipt.${row.receipt}`)}</span> : null}
      {onShowInTrace ? <Button size="small" variant="plain" className="agent-thread-trace" onClick={() => onShowInTrace(message.id)}>{t('timeline.thread.showInTrace')}</Button> : null}
    </p>
  </li>;
}
