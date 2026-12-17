import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PROTOCOL_VERSION } from '@orchardworks/agent-remote-protocol';
import { stubBrowserPage } from '../testing/page.js';
import type { WebSocketLike } from './http-websocket-transport.js';
import type { ChannelLink } from './relay-link.js';
import { FEED_REOPEN_SPREAD_MS, SessionChannelPool } from './session-channel-transport.js';
import { listSignalsLive, resetListSignals, watchListChanges } from './list-signals.js';
import { watchFeedRefresh, watchFeedReopen } from './feed-reopen.js';

stubBrowserPage();

class FakeSocket implements WebSocketLike {
  readyState = 0;
  onopen: WebSocketLike['onopen'] = null;
  onmessage: WebSocketLike['onmessage'] = null;
  onclose: WebSocketLike['onclose'] = null;
  onerror: WebSocketLike['onerror'] = null;
  sent: string[] = [];
  send(data?: string): void { if (data) this.sent.push(data); }
  close(): void { this.readyState = 3; }
  open(): void { this.readyState = 1; this.onopen?.({}); }
  ready(): void { this.onmessage?.({ data: JSON.stringify({ protocolVersion: PROTOCOL_VERSION, type: 'ready' }) }); }
  drop(code?: number): void { this.readyState = 3; this.onclose?.(code === undefined ? {} : { code }); }
}

function pool() {
  const sockets: FakeSocket[] = [];
  const channels = new SessionChannelPool({
    stateRetryMs: 10,
    createSocket: () => { const socket = new FakeSocket(); sockets.push(socket); return socket; },
    connectDirect: () => { throw new Error('No direct connection in this test.'); },
    observe: () => {}, diagnostic: () => {},
  });
  const links: ChannelLink[] = [];
  const stop = channels.subscribeRelayLink(link => links.push(link));
  return { channels, sockets, links, stop };
}

describe('the link of the activity channel', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('is unknown until the activity channel is ready, then up', () => {
    const { channels, sockets, links } = pool();
    channels.watchStates();
    expect(channels.relayLink()).toBe('unknown');
    sockets[0]!.open();
    expect(channels.relayLink()).toBe('unknown');
    sockets[0]!.ready();
    expect(channels.relayLink()).toBe('up');
    expect(links).toEqual(['up']);
    channels.dispose();
  });

  it('goes down when the socket closes and up when the reopened channel is ready', () => {
    const { channels, sockets, links } = pool();
    channels.watchStates();
    sockets[0]!.open(); sockets[0]!.ready();
    sockets[0]!.drop();
    expect(channels.relayLink()).toBe('down');
    vi.advanceTimersByTime(10);
    expect(sockets).toHaveLength(2);
    sockets[1]!.open();
    expect(channels.relayLink()).toBe('down');
    sockets[1]!.ready();
    expect(links).toEqual(['up', 'down', 'up']);
    channels.dispose();
  });

  it('does not call a first open that fails at once down, but does call one that misses its open deadline down', () => {
    const { channels, sockets, links } = pool();
    channels.watchStates();
    sockets[0]!.drop();
    expect(channels.relayLink()).toBe('unknown');
    vi.advanceTimersByTime(10);
    expect(sockets).toHaveLength(2);
    vi.advanceTimersByTime(20_000);
    expect(channels.relayLink()).toBe('down');
    expect(links).toEqual(['down']);
    channels.dispose();
  });

  it('stops telling a listener after it unsubscribes, and after dispose', () => {
    const { channels, sockets, links, stop } = pool();
    const later: ChannelLink[] = [];
    channels.subscribeRelayLink(link => later.push(link));
    channels.watchStates();
    sockets[0]!.open(); sockets[0]!.ready();
    stop();
    sockets[0]!.drop();
    expect(links).toEqual(['up']);
    expect(later).toEqual(['up', 'down']);
    channels.dispose();
    vi.advanceTimersByTime(10);
    expect(later).toEqual(['up', 'down']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('makes no claim once nobody watches the activity channel, so a stale down clears', () => {
    const { channels, sockets, links } = pool();
    const stop = channels.watchStates();
    sockets[0]!.open(); sockets[0]!.ready(); sockets[0]!.drop();
    stop();
    expect(channels.relayLink()).toBe('unknown');
    expect(links).toEqual(['up', 'down', 'unknown']);
    channels.dispose();
  });

  it('reopens a lost channel at once when asked, without waiting for its backoff', () => {
    const { channels, sockets } = pool();
    channels.watchStates();
    sockets[0]!.open(); sockets[0]!.ready(); sockets[0]!.drop();
    expect(sockets).toHaveLength(1);
    channels.reopenRelayLink();
    expect(sockets).toHaveLength(2);
    channels.reopenRelayLink();
    expect(sockets).toHaveLength(2);
    channels.dispose();
  });
});

describe('a value a later Relay adds to a closed set', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('reads as the set\'s fallback, short or long, and the channel stays open (protocol.md, Enumerated values)', () => {
    const sockets: FakeSocket[] = [], states: unknown[] = [], outboxes: unknown[] = [];
    const channels = new SessionChannelPool({
      stateRetryMs: 10, createSocket: () => { const socket = new FakeSocket(); sockets.push(socket); return socket; },
      connectDirect: () => { throw new Error('No direct connection in this test.'); }, observe: () => {}, diagnostic: () => {},
      onSessionStates: frame => states.push(frame), onSessionOutbox: frame => outboxes.push(frame),
    });
    const links: ChannelLink[] = [];
    channels.subscribeRelayLink(link => links.push(link));
    channels.watchStates();
    sockets[0]!.open(); sockets[0]!.ready();
    const frame = (value: Record<string, unknown>) => sockets[0]!.onmessage?.({ data: JSON.stringify({ protocolVersion: PROTOCOL_VERSION, ...value }) });
    const thread = { hostId: 'host', providerId: 'codex', nativeSessionId: 'thread', ageMs: 0 };
    const entry = { id: '0b6f1d4e-3c1a-4f7e-9a51-2d9c8b7a6e5f', hostId: 'host', providerId: 'codex', nativeSessionId: 'thread', text: 'Run the suite.', createdAt: 1_000 };
    frame({ type: 'session_states', states: [{ ...thread, state: 'hibernating' }] });
    frame({ type: 'session_states', states: [{ ...thread, state: `later-${'x'.repeat(994)}` }] });
    frame({ type: 'session_outbox', entries: [{ ...entry, status: 'sent' }] });
    expect(states).toEqual([1, 2].map(() => ({ protocolVersion: PROTOCOL_VERSION, type: 'session_states', states: [{ ...thread, state: 'idle' }] })));
    expect(outboxes).toEqual([{ protocolVersion: PROTOCOL_VERSION, type: 'session_outbox', entries: [{ ...entry, status: 'unknown' }] }]);
    // A refused frame would have closed the socket and called the link down.
    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.readyState).toBe(1);
    expect(links).toEqual(['up']);
    channels.dispose();
  });
});

describe('a Relay that does not know negotiate.preparing', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  const negotiate = { protocolVersion: PROTOCOL_VERSION, type: 'negotiate' as const, itemKeys: true as const, preparing: true as const };
  const subscribed = (socket: FakeSocket) => socket.sent.map(text => JSON.parse(text)).filter(frame => frame.type === 'subscribe').map(frame => frame.message);

  it('negotiates again without the field once it ended a channel that carried it with 1008, and asks with it before that', () => {
    const { channels, sockets } = pool();
    const listener = { onOpen: () => {}, onMessage: () => {}, onDisconnect: () => {} };
    channels.connect('a', listener).send(negotiate);
    sockets[0]!.open(); sockets[0]!.ready();
    expect(subscribed(sockets[0]!)).toEqual([negotiate]);
    sockets[0]!.drop(1008);
    vi.advanceTimersByTime(10);
    channels.connect('a', listener).send(negotiate);
    const next = sockets[1]!;
    next.open(); next.ready();
    expect(subscribed(next)).toEqual([{ protocolVersion: PROTOCOL_VERSION, type: 'negotiate', itemKeys: true }]);
    channels.dispose();
  });

  it('leaves out itemDetail too once a channel that carried only it was ended with 1008', () => {
    const { channels, sockets } = pool();
    const listener = { onOpen: () => {}, onMessage: () => {}, onDisconnect: () => {} };
    const detailOnly = { protocolVersion: PROTOCOL_VERSION, type: 'negotiate' as const, itemKeys: true as const, itemDetail: true as const };
    channels.connect('a', listener).send(detailOnly);
    sockets[0]!.open(); sockets[0]!.ready();
    expect(subscribed(sockets[0]!)).toEqual([detailOnly]);
    sockets[0]!.drop(1008);
    vi.advanceTimersByTime(10);
    channels.connect('a', listener).send(detailOnly);
    sockets[1]!.open(); sockets[1]!.ready();
    expect(subscribed(sockets[1]!)).toEqual([{ protocolVersion: PROTOCOL_VERSION, type: 'negotiate', itemKeys: true }]);
    channels.dispose();
  });

  it('keeps asking when a channel ends for another reason', () => {
    const { channels, sockets } = pool();
    const listener = { onOpen: () => {}, onMessage: () => {}, onDisconnect: () => {} };
    channels.connect('a', listener).send(negotiate);
    sockets[0]!.open(); sockets[0]!.ready();
    sockets[0]!.drop(1006);
    vi.advanceTimersByTime(10);
    channels.connect('a', listener).send(negotiate);
    sockets[1]!.open(); sockets[1]!.ready();
    expect(subscribed(sockets[1]!)).toEqual([negotiate]);
    channels.dispose();
  });
});

describe('change signals on the activity channel (item 128)', () => {
  beforeEach(() => { vi.useFakeTimers(); resetListSignals(); });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
  const frame = (socket: FakeSocket, value: object) => socket.onmessage?.({ data: JSON.stringify({ protocolVersion: PROTOCOL_VERSION, ...value }) });

  it('relies on change signals when the ready frame offers them, passes each signal on, and keeps them through a lost feed', () => {
    const { channels, sockets } = pool();
    const changed: string[] = [];
    const stop = watchListChanges('teams', () => { changed.push('teams'); }, false);
    channels.watchStates();
    sockets[0]!.open(); frame(sockets[0]!, { type: 'ready', lists: 1 });
    expect(listSignalsLive()).toBe(true);
    frame(sockets[0]!, { type: 'lists_changed', lists: [{ list: 'teams', version: 2 }, { list: 'hosts', version: 3 }] });
    expect(changed).toEqual(['teams']);
    // Lost, the feed's signals are still relied on: the page does not read faster while the Relay is away.
    sockets[0]!.drop();
    expect(listSignalsLive()).toBe(true);
    vi.advanceTimersByTime(10);
    // A Relay that comes back without the offer (an older one) returns the page to polling.
    sockets[1]!.open(); sockets[1]!.ready();
    expect(listSignalsLive()).toBe(false);
    stop(); channels.dispose();
  });

  it('spreads the lists\' refresh after a lost feed reopened over three seconds', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const { channels, sockets } = pool();
    const reopened = vi.fn(), stop = watchFeedRefresh(reopened, 'list');
    channels.watchStates();
    sockets[0]!.open(); sockets[0]!.ready();
    sockets[0]!.drop(); vi.advanceTimersByTime(10);
    sockets[1]!.open(); sockets[1]!.ready();
    vi.advanceTimersByTime(FEED_REOPEN_SPREAD_MS / 2 - 1);
    expect(reopened).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(reopened).toHaveBeenCalledTimes(1);
    stop(); channels.dispose();
  });

  it.each([0, 0.5])('announces each reopening immediately and schedules a single refresh at random fraction %s', fraction => {
    vi.spyOn(Math, 'random').mockReturnValue(fraction);
    const { channels, sockets } = pool();
    const ready = vi.fn(), refresh = vi.fn(), session = vi.fn();
    const stopSession = watchFeedRefresh(session);
    const stop = watchFeedReopen(ready), stopRefresh = watchFeedRefresh(refresh, 'list');
    try {
      channels.watchStates();
      sockets[0]!.open(); sockets[0]!.ready();
      expect(ready).not.toHaveBeenCalled();
      expect(session).not.toHaveBeenCalled();
      expect(refresh).not.toHaveBeenCalled();
      for (const index of [1, 2]) {
        sockets[index - 1]!.drop(); vi.advanceTimersByTime(10);
        sockets[index]!.open(); sockets[index]!.ready();
        expect(ready).toHaveBeenCalledTimes(index);
        expect(session).toHaveBeenCalledTimes(index);
        expect(refresh).toHaveBeenCalledTimes(fraction ? 0 : index);
      }
      vi.advanceTimersByTime(FEED_REOPEN_SPREAD_MS);
      expect(ready).toHaveBeenCalledTimes(2);
      expect(session).toHaveBeenCalledTimes(2);
      expect(refresh).toHaveBeenCalledTimes(fraction ? 1 : 2);
    } finally { stopSession(); stop(); stopRefresh(); channels.dispose(); }
  });

  it.each(['disconnect', 'dispose', 'unsubscribe'])('cancels a pending list refresh on %s', action => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const { channels, sockets } = pool();
    const refresh = vi.fn(), stop = watchFeedRefresh(refresh, 'list');
    try {
      channels.watchStates();
      sockets[0]!.open(); sockets[0]!.ready();
      sockets[0]!.drop(); vi.advanceTimersByTime(10);
      sockets[1]!.open(); sockets[1]!.ready();
      if (action === 'disconnect') sockets[1]!.drop();
      else if (action === 'dispose') channels.dispose();
      else stop();
      vi.advanceTimersByTime(FEED_REOPEN_SPREAD_MS);
      expect(refresh).not.toHaveBeenCalled();
    } finally { stop(); channels.dispose(); }
  });
});
