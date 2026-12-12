import { useTranslate } from '@orchardworks/agent-client-web/react';
import { lazy, Suspense, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { commandKinds, searchCommands, type CommandItem, type CommandKind } from './command-search.js';
import { excerptParts, MESSAGE_SEARCH_DELAY_MS, searchesMessages, type MessageResult, type MessageResults, type SearchMessages } from './message-results.js';
import { applePlatform } from '../kernel/platform.js';
import { keyPressOf, shellShortcut } from '../kernel/shortcuts.js';
import './shell.css';

const groupKeys = { action: 'navigation.palette.groupAction', window: 'navigation.palette.groupWindow', bot: 'navigation.palette.groupBot', session: 'navigation.palette.groupSession', message: 'navigation.palette.groupMessage' } as const satisfies Record<CommandKind | 'message', string>;

// The words for how far a search reached load with the first answer that says so.
const SearchReach = lazy(() => import('./SearchReach.js'));

/** One option of the palette: a command, or a message found in some chat. */
type PaletteEntry = CommandItem | (MessageResult & { kind: 'message' });

/**
 * The messages that match the query, searched a moment after the last keystroke; a newer query aborts the search before it.
 * `pending` is true from the keystroke until its search answers, so the list never shows the messages of another query.
 */
function useMessageResults(query: string, search: SearchMessages | undefined): MessageResults & { pending: boolean } {
  const [answer, setAnswer] = useState<{ query: string; results: MessageResults }>();
  const wanted = !!search && searchesMessages(query);
  useEffect(() => {
    if (!search || !wanted) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      search(query.trim(), controller.signal).then(results => { if (!controller.signal.aborted) setAnswer({ query, results }); },
        () => { if (!controller.signal.aborted) setAnswer({ query, results: { results: [], offline: true } }); });
    }, MESSAGE_SEARCH_DELAY_MS);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [search, wanted, query]);
  const current = wanted && answer?.query === query ? answer.results : undefined;
  return { results: current?.results ?? [], offline: current?.offline ?? false, ...(current?.reach === undefined ? {} : { reach: current.reach }), pending: wanted && !current };
}

/**
 * ⌘K: search actions, Windows, Bots, known sessions and the text of every chat's messages, and run one. A modal dialog with a combobox and a listbox; the
 * owner's `open` drives it. Escape and a press on the backdrop ask the owner to close it through `onClose`, and choosing an
 * item calls `onClose` before the item runs, so an item can open another dialog. Closing the modal returns focus to
 * whatever had it when the palette opened. The shell's ⌘K (Ctrl+K elsewhere) stands aside while a dialog is open, so the
 * palette handles it itself: pressed again, it closes.
 */
export function CommandPalette({ open, items, searchMessages, onClose }: { open: boolean; items: readonly CommandItem[]; searchMessages?: SearchMessages; onClose(): void }) {
  const t = useTranslate();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  // The body mounts with the dialog's opening (its effects run first), so each opening starts with an empty query.
  // Closing in the cleanup, before React removes the node, lets the browser return focus when the palette unmounts while open.
  useLayoutEffect(() => {
    const node = dialog.current;
    if (!open || !node) return;
    if (!node.open) node.showModal();
    input.current?.focus();
    return () => node.close();
  }, [open]);
  // A press closes from the backdrop only when it both starts and ends there, so a text selection dragged out of the
  // field does not close the palette.
  const pressedBackdrop = useRef(false);
  return <dialog ref={dialog} className="lab-command-palette" aria-label={t('common.search')}
    onCancel={event => { event.preventDefault(); onClose(); }}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing || shellShortcut(keyPressOf(event), applePlatform()) !== 'search') return;
      event.preventDefault(); onClose();
    }}
    onPointerDown={event => { pressedBackdrop.current = event.target === event.currentTarget; }}
    // Browsers queue the close event: ignore one that arrives after the palette was opened again.
    onClose={event => { if (open && !event.currentTarget.open) onClose(); }}
    // The body fills the dialog, so a click aimed at the dialog itself is a press on the backdrop.
    onClick={event => {
      const backdrop = pressedBackdrop.current && event.target === event.currentTarget;
      pressedBackdrop.current = false;
      if (backdrop) onClose();
    }}>
    {open ? <PaletteBody items={items} searchMessages={searchMessages} input={input} onClose={onClose} /> : null}
  </dialog>;
}

function PaletteBody({ items, searchMessages, input, onClose }: { items: readonly CommandItem[]; searchMessages: SearchMessages | undefined; input: RefObject<HTMLInputElement>; onClose(): void }) {
  const t = useTranslate();
  const listId = useId();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  // Results show grouped by kind, which can reorder them across scores; `shown` is the order on screen, and the active
  // option, aria-activedescendant and the keys all use indices into it.
  // Messages come last, after the names: they answer later, so the commands above them never move.
  const messages = useMessageResults(query, searchMessages);
  const groups = useMemo(() => {
    const results = searchCommands(items, query);
    const commands: Array<{ kind: CommandKind | 'message'; entries: PaletteEntry[] }> = commandKinds.map(kind => ({ kind, entries: results.filter(item => item.kind === kind) }));
    commands.push({ kind: 'message', entries: messages.results.map(result => ({ ...result, kind: 'message' as const })) });
    return commands.filter(group => group.entries.length);
  }, [items, query, messages.results]);
  const shown = useMemo(() => groups.flatMap(group => group.entries), [groups]);
  const current = Math.min(active, shown.length - 1);
  const optionId = (index: number) => `${listId}-option-${index}`;
  const choose = (item: PaletteEntry | undefined) => { if (!item) return; onClose(); item.run(); };
  const move = (next: number) => { if (shown.length) setActive((next + shown.length) % shown.length); };
  // Only when the active option or the query changes: a list the reader scrolled stays where it is as the page renders.
  useEffect(() => { if (current >= 0) document.getElementById(optionId(current))?.scrollIntoView?.({ block: 'nearest' }); }, [current, query]);
  let index = 0;
  return <div className="lab-command-body">
    <input ref={input} className="lab-command-input" type="text" role="combobox" aria-label={t('navigation.palette.placeholder')} aria-expanded={shown.length > 0}
      aria-controls={listId} aria-autocomplete="list" aria-activedescendant={current >= 0 ? optionId(current) : undefined}
      placeholder={t('navigation.palette.placeholder')} autoComplete="off" spellCheck={false} value={query}
      onChange={event => { setQuery(event.target.value); setActive(0); }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'ArrowDown') move(current + 1);
        else if (event.key === 'ArrowUp') move(current - 1);
        else if (event.key === 'Home') move(0);
        else if (event.key === 'End') move(shown.length - 1);
        else if (event.key === 'Enter') choose(shown[current]);
        else return;
        event.preventDefault();
      }} />
    <div id={listId} role="listbox" aria-label={t('navigation.palette.results')} className="lab-command-results">
      {groups.map(group => <div key={group.kind} role="group" aria-label={t(groupKeys[group.kind])} className="lab-command-group">
        <div className="lab-command-group-title" aria-hidden="true">{t(groupKeys[group.kind])}</div>
        {group.entries.map(item => {
          const position = index++;
          if (item.kind === 'message') {
            return <div key={item.id} id={optionId(position)} role="option" aria-selected={position === current} className="lab-command-option lab-command-message"
              onPointerMove={() => setActive(position)} onClick={() => choose(item)}>
              <span className="lab-command-title">{item.title}</span>
              <span className="lab-command-subtitle lab-command-excerpt">{excerptParts(item.excerpt).map((part, at) => part.marked ? <mark key={at}>{part.text}</mark> : part.text)}</span>
            </div>;
          }
          return <div key={item.id} id={optionId(position)} role="option" aria-selected={position === current} aria-keyshortcuts={item.keyShortcuts} className="lab-command-option"
            onPointerMove={() => setActive(position)} onClick={() => choose(item)}>
            <span className="lab-command-title">{item.title}</span>
            {item.subtitle ? <span className="lab-command-subtitle">{item.subtitle}</span> : null}
            {item.shortcut ? <kbd className="lab-command-shortcut" aria-hidden="true">{item.shortcut}</kbd> : null}
          </div>;
        })}
      </div>)}
    </div>
    <p className="lab-command-empty" role="status">{messages.pending ? t('navigation.palette.searchingMessages')
      : messages.offline ? t('navigation.palette.messagesFromDevice')
      : messages.reach !== undefined ? <Suspense fallback={null}><SearchReach reach={messages.reach} empty={!shown.length} /></Suspense>
      : shown.length ? '' : t('navigation.palette.noResults')}</p>
  </div>;
}
