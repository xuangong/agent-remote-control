import { act, createElement } from 'react';
import { expect, it, vi } from 'vitest';
import { SessionOutboxStore, SessionReadStore, SessionStateStore, type SessionStatesView } from '@orchardworks/agent-client';
import { PROTOCOL_VERSION } from '@orchardworks/agent-remote-protocol';
import { SharedFeeds, SharedFeedsContext, shownReplyAt, useSharedFeed, useSharedFeedsSource, type SharedFeedsTransport } from './shared-feeds.js';
import { render, unmount } from '../test/setup.js';

it('replaces its snapshot when a part changes and tells its listeners, and not otherwise', () => {
  const feeds = new SharedFeeds(), listener = vi.fn();
  feeds.subscribe(listener);
  const states = {} as SessionStatesView;
  feeds.set({ states });
  const first = feeds.get();
  expect(first.states).toBe(states);
  feeds.set({ states });
  feeds.set({ reads: undefined });
  expect(listener).toHaveBeenCalledTimes(1);
  expect(feeds.get()).toBe(first);
  feeds.set({ states: undefined });
  expect(feeds.get()).toEqual({});
  expect(listener).toHaveBeenCalledTimes(2);
});

it('renders a reader when what it selects changes, and not for other parts', async () => {
  const feeds = new SharedFeeds(), outbox = new SessionOutboxStore();
  const renders = vi.fn();
  function Reader() {
    const loaded = useSharedFeed(snapshot => snapshot.outbox?.loaded ?? false);
    renders(loaded);
    return createElement('span', null, String(loaded));
  }
  const container = await render(createElement(SharedFeedsContext.Provider, { value: feeds }, createElement(Reader)));
  expect(container.textContent).toBe('false');
  await act(async () => feeds.set({ states: {} as SessionStatesView }));
  expect(renders).toHaveBeenCalledTimes(1);
  await act(async () => { outbox.apply({ protocolVersion: PROTOCOL_VERSION, type: 'session_outbox', snapshot: true, entries: [] }); feeds.set({ outbox: outbox.view() }); });
  expect(container.textContent).toBe('true');
  expect(renders).toHaveBeenCalledTimes(2);
  await unmount(container);
});

it('opens the wanted feeds of a transport and closes them when no longer wanted', async () => {
  const states = new SessionStateStore(), stops = { states: vi.fn(), reads: vi.fn(), drafts: vi.fn(), outbox: vi.fn() };
  const transport: SharedFeedsTransport = {
    watchSessionStates: listener => { const stop = states.subscribe(listener); return () => { stop(); stops.states(); }; },
    watchSessionReads: () => stops.reads, watchSessionDrafts: () => stops.drafts, watchSessionOutbox: () => stops.outbox,
  };
  let feeds!: SharedFeeds;
  function Source({ wanted }: { wanted: boolean }) { feeds = useSharedFeedsSource(transport, { states: wanted, drafts: wanted, outbox: wanted }); return null; }
  const container = await render(createElement(Source, { wanted: true }));
  expect(feeds.get().states).toBeDefined();
  await act(async () => states.apply({ protocolVersion: PROTOCOL_VERSION, type: 'session_states', snapshot: true, hosts: [{ hostId: 'h', online: true }], states: [] }));
  const view = feeds.get().states;
  expect(view?.state({ hostId: 'h', providerId: 'p', nativeSessionId: 's' }).state).toBe('unknown');
  await unmount(container);
  for (const stop of Object.values(stops)) expect(stop).toHaveBeenCalledTimes(1);
});

const entry = (type: 'user_message' | 'assistant_message' | 'reasoning', text: string, timestamp: string) => ({ timestamp, item: { type, text } as never });

// [case, the conversation's rows, the read position it reaches]
const reaches: Array<[string, ReturnType<typeof entry>[], number | undefined]> = [
  ['its latest reply, at the millisecond the Host dates it', [entry('user_message', 'Ping', '2026-12-12T22:34:25.000Z'), entry('assistant_message', 'PONG', '2026-12-12T22:34:27.921Z')], Date.parse('2026-12-12T22:34:27.921Z')],
  ['the reply before the owner\'s own later message', [entry('assistant_message', 'PONG', '2026-12-12T22:34:27.921Z'), entry('user_message', 'Again', '2026-12-12T22:35:00.000Z')], Date.parse('2026-12-12T22:34:27.921Z')],
  ['a reply with words, past an empty one and thinking', [entry('assistant_message', 'Done.', '2026-12-12T22:30:00.000Z'), entry('assistant_message', '  ', '2026-12-12T22:31:00.000Z'), entry('reasoning', 'hm', '2026-12-12T22:32:00.000Z')], Date.parse('2026-12-12T22:30:00.000Z')],
  ['nothing, with no reply on screen', [entry('user_message', 'Hello', '2026-12-12T22:30:00.000Z')], undefined],
  ['nothing, with an undated reply', [entry('assistant_message', 'Hi', 'now')], undefined],
];
it.each(reaches)('a conversation on screen is read up to %s', (_case, entries, at) => {
  expect(shownReplyAt(entries)).toBe(at);
});

it('marks chats read up to their latest reply, or one unread at its position, through the shared read store', () => {
  const reads = new SessionReadStore(), marked: Array<[string, number, boolean]> = [];
  const feeds = new SharedFeeds((session, readAt, options) => { marked.push([session.nativeSessionId, readAt, !!options.unread]); reads.advance(session, readAt, !!options.unread); feeds.set({ reads: reads.view() }); });
  const ref = (nativeSessionId: string) => ({ hostId: 'host', providerId: 'codex', nativeSessionId });
  reads.apply({ protocolVersion: PROTOCOL_VERSION, type: 'session_reads', snapshot: true, since: 5, reads: [{ ...ref('read'), readAt: 30 }] });
  feeds.set({ reads: reads.view() });
  // Mark all read: the unread chat moves to its reply; the read one and the quiet one (no reply, no mark) send nothing.
  feeds.markChats([{ session: ref('unread'), replyAt: 20 }, { session: ref('read'), replyAt: 30 }, { session: ref('quiet') }]);
  expect(marked).toEqual([['unread', 20, false]]);
  expect(feeds.get().reads!.unread(ref('unread'), 20)).toBe(false);
  // Mark unread keeps the position, then counts the chat unread with no newer reply; a second mark sends nothing.
  feeds.markChats([{ session: ref('read'), replyAt: 30 }], { unread: true });
  feeds.markChats([{ session: ref('read'), replyAt: 30 }], { unread: true });
  feeds.markChats([{ session: ref('quiet') }], { unread: true });
  expect(marked.slice(1)).toEqual([['read', 30, true], ['quiet', 5, true]]);
  expect(feeds.get().reads!.unread(ref('read'), 30)).toBe(true);
  expect(feeds.get().reads!.unread(ref('quiet'), undefined)).toBe(true);
  // Mark read again clears both marks without moving a position.
  feeds.markChats([{ session: ref('read'), replyAt: 30 }, { session: ref('quiet') }]);
  expect(marked.slice(3)).toEqual([['read', 30, false], ['quiet', 5, false]]);
  expect(feeds.get().reads!.unread(ref('quiet'), undefined)).toBe(false);
});

it('marks nothing without a transport that keeps read positions', () => {
  const feeds = new SharedFeeds(), reads = new SessionReadStore();
  reads.apply({ protocolVersion: PROTOCOL_VERSION, type: 'session_reads', snapshot: true, since: 5, reads: [] });
  feeds.set({ reads: reads.view() });
  expect(() => feeds.markChats([{ session: { hostId: 'host', providerId: 'codex', nativeSessionId: 'one' }, replyAt: 9 }])).not.toThrow();
  expect(feeds.get().reads!.unread({ hostId: 'host', providerId: 'codex', nativeSessionId: 'one' }, 9)).toBe(true);
});
