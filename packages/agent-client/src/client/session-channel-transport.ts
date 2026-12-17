import {
  PROTOCOL_VERSION, decodeSessionChannelServerMessage, encodeClientMessage,
  encodeSessionChannelClientMessage,
  SESSION_CHANNEL_MAX_FRAME_BYTES, SESSION_CHANNEL_MAX_BUFFERED_BYTES,
  SESSION_CHANNEL_MAX_SUBSCRIPTIONS, SESSION_CHANNEL_MAX_PENDING_FRAMES, SESSION_CAPACITY_CLOSE_CODE, SESSION_PREEMPTED_CLOSE_CODE, SESSION_OWNED_CLOSE_CODE,
  type ClientMessage, type SessionChannelClientMessage,
} from '@orchardworks/agent-remote-protocol';
import type { WebSocketLike } from './http-websocket-transport.js';
import { announceFeedReopen, refreshFeedLists } from './feed-reopen.js';
import { noteListSignals, notifyListsChanged } from './list-signals.js';
import type { ChannelLink } from './relay-link.js';
import { watchPageResume, pageHidden } from '../page-lifecycle.js';
import type {
  RemoteConnection, RemoteDisconnectReason, RemoteProtocolObservation, RemoteTransportDiagnostic, RemoteTransportListener,
} from './transport.js';
import { withMessageKey } from '../presentation/locale-choice.js';

type Mode = 'session' | 'activity';
type Negotiation = Extract<ClientMessage, { type: 'negotiate' }>;
interface Dependencies {
  sessionSuccessions?: boolean;
  /** The first wait before the activity channel reopens after a loss; it doubles up to 30 s. */
  stateRetryMs?: number;
  onSuccession?(succession: import('@orchardworks/agent-remote-protocol').SessionSuccessionReplay): void;
  onSuccessionSupport?(supported: boolean): void;
  onTitle?(session: import('@orchardworks/agent-remote-protocol').SessionTitleUpdate): void;
  onMigration?(migration: import('@orchardworks/agent-remote-protocol').SessionMigration): void;
  /** Shared session states, delivered on the activity channel while someone watches them. */
  onSessionStates?(frame: Extract<import('@orchardworks/agent-remote-protocol').SessionChannelServerMessage, { type: 'session_states' }>): void;
  onSessionReads?(frame: Extract<import('@orchardworks/agent-remote-protocol').SessionChannelServerMessage, { type: 'session_reads' }>): void;
  onSessionDrafts?(frame: Extract<import('@orchardworks/agent-remote-protocol').SessionChannelServerMessage, { type: 'session_drafts' }>): void;
  onSessionOutbox?(frame: Extract<import('@orchardworks/agent-remote-protocol').SessionChannelServerMessage, { type: 'session_outbox' }>): void;
  onWindowGroups?(frame: Extract<import('@orchardworks/agent-remote-protocol').SessionChannelServerMessage, { type: 'window_groups' }>): void;
  /** Over how many milliseconds the lists' refresh after a lost feed reopened is spread; 3 s by default. */
  feedReopenSpreadMs?: number;
  createSocket(mode: Mode): WebSocketLike;
  connectDirect(agentId: string, listener: RemoteTransportListener): RemoteConnection;
  observe(observation: RemoteProtocolObservation): void;
  diagnostic(diagnostic: RemoteTransportDiagnostic): void;
}
interface Subscription {
  id: number;
  readonly agentId: string;
  readonly listener: RemoteTransportListener;
  active: boolean;
  negotiation?: Negotiation;
  channel?: Channel;
  direct?: RemoteConnection;
  directReady: boolean;
  subscribed: boolean;
  queued: ClientMessage[];
  queuedBytes: number;
  /** The owner uses the subscription; while the page is hidden, nothing is in use. */
  inUse: boolean;
  /** When the owner stopped using it, in this page's clock. */
  inactiveSince?: number;
  /** Whether the Relay last learned that the subscription is in use. */
  reported?: boolean;
}
interface Channel {
  readonly mode: Mode;
  readonly socket: WebSocketLike;
  readonly subscriptions: Map<number, Subscription>;
  active: boolean;
  opened: boolean;
  ready: boolean;
  successions?: boolean;
  /** A subscription of this channel carried `negotiate.preparing` or `negotiate.itemDetail`. */
  carriedLaterFields?: boolean;
  /** The Relay allocates streams by use and accepts intent reports. */
  preemption?: boolean;
  openTimer?: ReturnType<typeof setTimeout>;
  readyTimer?: ReturnType<typeof setTimeout>;
  pingTimer?: ReturnType<typeof setInterval>;
  pongTimer?: ReturnType<typeof setTimeout>;
  keepaliveTimer?: ReturnType<typeof setInterval>;
  probingResume?: boolean;
}

const utf8 = new TextEncoder();
const channelOpenTimeoutMs = 20_000;
const channelReadyTimeoutMs = 10_000;
const foregroundProbeTimeoutMs = 4_000;
/** Well inside the Relay's idle limit even when a browser throttles hidden-page timers to once a minute. */
const hiddenKeepaliveMs = 60_000;

/** Over how long the page's lists are read again after its feed reopened. */
export const FEED_REOPEN_SPREAD_MS = 3_000;
/** Owns physical channels while existing session clients own reconnect and replay decisions. */
export class SessionChannelPool {
  private readonly channels = new Map<Mode, Channel>();
  private readonly legacyModes = new Set<Mode>();
  /** A Relay that ended a channel with 1008 after it carried `negotiate.preparing` or `negotiate.itemDetail` does not know the field (a deploy in flight): later negotiations leave both out. */
  private laterFieldsRefused = false;
  private readonly supportedModes = new Set<Mode>();
  private readonly subscriptions = new Set<Subscription>();
  private readonly unwatch: () => void;
  private nextId = 0;
  private disposed = false;
  private pendingBytes = 0;
  private pageHidden = pageHidden();
  private pageHiddenSince = this.pageHidden ? Date.now() : undefined;
  private readonly intents = new Set<Subscription>();
  private stateWatchers = 0;
  private stateRetry?: ReturnType<typeof setTimeout>;
  private stateRetryDelay: number;
  private feedOpened = false;
  private feedReopenTimer: ReturnType<typeof setTimeout> | undefined;
  private link: ChannelLink = 'unknown';
  private readonly linkListeners = new Set<(link: ChannelLink) => void>();

  constructor(private readonly dependencies: Dependencies) {
    this.stateRetryDelay = dependencies.stateRetryMs ?? 1_000;
    this.unwatch = watchPageResume(() => {
      this.pageHidden = false;
      this.pageHiddenSince = undefined;
      this.reportAll();
      for (const channel of [...this.channels.values()]) {
        this.stopKeepalive(channel);
        if ((channel.socket.readyState ?? 1) >= 2) this.failChannel(channel, false);
        else if (channel.ready) {
          this.startHeartbeat(channel);
          this.probeResume(channel);
        } else {
          this.armOpenDeadline(channel);
          this.armReadyDeadline(channel);
        }
      }
    }, () => {
      this.pageHidden = true;
      this.pageHiddenSince = Date.now();
      this.reportAll();
      for (const channel of this.channels.values()) { this.pauseDeadlines(channel); this.startKeepalive(channel); }
    });
  }

  connect(agentId: string, listener: RemoteTransportListener): RemoteConnection {
    if (this.disposed) throw new Error('Remote session channels are disposed.');
    if (this.subscriptions.size >= SESSION_CHANNEL_MAX_SUBSCRIPTIONS || this.nextId >= Number.MAX_SAFE_INTEGER) {
      throw new Error('Remote session channel subscription limit reached.');
    }
    const subscription: Subscription = {
      id: 0, agentId, listener, active: true, directReady: false,
      subscribed: false, queued: [], queuedBytes: 0, inUse: true,
    };
    this.subscriptions.add(subscription);
    queueMicrotask(() => { if (subscription.active) listener.onOpen(); });
    return {
      send: (message) => this.send(subscription, message),
      close: () => this.retire(subscription),
      setActive: (active, inactiveSince) => {
        if (!subscription.active) return;
        if (!active && subscription.inUse) subscription.inactiveSince = inactiveSince ?? Date.now();
        subscription.inUse = active;
        this.report(subscription);
      },
    };
  }

  /**
   * Keeps the activity channel open, which carries shared session states, until every watcher stops. A lost channel
   * is reopened with backoff; the Relay then sends a fresh snapshot.
   */
  watchStates(): () => void {
    if (this.disposed) return () => {};
    this.stateWatchers++;
    this.ensureStateChannel();
    let watching = true;
    return () => {
      if (!watching) return;
      watching = false;
      // Nobody watches the activity channel any more: it makes no claim about the link.
      if (--this.stateWatchers === 0) { clearTimeout(this.stateRetry); this.stateRetry = undefined; this.setLink('unknown'); }
    };
  }

  /** The link of the activity channel, which stays open while any feed is watched. */
  relayLink(): ChannelLink { return this.link; }

  subscribeRelayLink(listener: (link: ChannelLink) => void): () => void {
    this.linkListeners.add(listener);
    return () => { this.linkListeners.delete(listener); };
  }

  /** Reopens a lost activity channel now instead of after its backoff, for a person who asked to retry. */
  reopenRelayLink(): void {
    if (this.disposed || !this.stateWatchers || this.channels.has('activity')) return;
    this.stateRetryDelay = this.dependencies.stateRetryMs ?? 1_000;
    this.ensureStateChannel();
  }

  private setLink(link: ChannelLink): void {
    if (this.link === link) return;
    this.link = link;
    for (const listener of [...this.linkListeners]) listener(link);
  }

  private ensureStateChannel(): void {
    if (this.disposed || !this.stateWatchers || this.channels.has('activity') || this.legacyModes.has('activity')) return;
    clearTimeout(this.stateRetry); this.stateRetry = undefined;
    try { this.openChannel('activity'); }
    catch { this.retryStateChannel(); }
  }

  private retryStateChannel(): void {
    if (this.disposed || !this.stateWatchers || this.stateRetry) return;
    const delay = this.stateRetryDelay;
    this.stateRetryDelay = Math.min(30_000, delay * 2);
    this.stateRetry = setTimeout(() => { this.stateRetry = undefined; this.ensureStateChannel(); }, delay);
  }

  private used(subscription: Subscription): boolean {
    return subscription.inUse && !this.pageHidden;
  }

  /** How long ago the subscription was last in use; undefined while it is. */
  private idleMs(subscription: Subscription, now: number): number | undefined {
    if (this.used(subscription)) return undefined;
    const since = Math.min(subscription.inUse ? Infinity : subscription.inactiveSince ?? now, this.pageHidden ? this.pageHiddenSince ?? now : Infinity);
    return Math.max(0, Math.round(now - since));
  }

  private reportAll(): void {
    for (const subscription of this.subscriptions) this.report(subscription);
  }

  /** Intent changes within one turn reach the Relay together, and a reversed change sends nothing. */
  private report(subscription: Subscription): void {
    if (!subscription.subscribed || !subscription.channel?.preemption) return;
    if (!this.intents.size) queueMicrotask(() => this.flushIntents());
    this.intents.add(subscription);
  }

  private flushIntents(): void {
    const changes = new Map<Channel, { active: number[]; inactive: number[] }>();
    for (const subscription of this.intents) {
      const channel = subscription.channel;
      if (!subscription.active || !subscription.subscribed || !channel?.active || !channel.ready || !channel.preemption) continue;
      const used = this.used(subscription);
      if (subscription.reported === used) continue;
      subscription.reported = used;
      let change = changes.get(channel);
      if (!change) changes.set(channel, change = { active: [], inactive: [] });
      (used ? change.active : change.inactive).push(subscription.id);
    }
    this.intents.clear();
    for (const [channel, change] of changes) {
      try {
        for (const [active, ids] of [[true, change.active], [false, change.inactive]] as const) {
          for (let index = 0; index < ids.length; index += 128) {
            this.write(channel, { protocolVersion: PROTOCOL_VERSION, type: 'intent', active, subscriptionIds: ids.slice(index, index + 128) });
          }
        }
      } catch { /* write retires the channel and its subscriptions. */ }
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    clearTimeout(this.feedReopenTimer);
    this.unwatch();
    this.linkListeners.clear();
    clearTimeout(this.stateRetry); this.stateRetry = undefined;
    for (const channel of [...this.channels.values()]) this.stopChannel(channel);
    for (const subscription of [...this.subscriptions]) this.retire(subscription);
  }

  private send(subscription: Subscription, message: ClientMessage): void {
    if (!subscription.active) throw withMessageKey(new Error('Remote WebSocket connection is closed.'), 'client.error.socketClosed');
    const encoded = encodeClientMessage(message);
    if (encoded.status === 'rejected') throw withMessageKey(new Error('Client message was rejected by the public protocol.'), 'client.error.messageRejected');
    if (!subscription.negotiation) {
      if (message.type !== 'negotiate') throw new Error('Remote session must negotiate before sending messages.');
      if (this.laterFieldsRefused) { const { preparing: _preparing, itemDetail: _itemDetail, backgroundTasks: _backgroundTasks, ...known } = message; message = known; }
      if (this.nextId >= Number.MAX_SAFE_INTEGER) throw new Error('Remote session channel subscription limit reached.');
      subscription.id = ++this.nextId;
      subscription.negotiation = message;
      const mode: Mode = message.observation === 'activity' ? 'activity' : 'session';
      if (this.legacyModes.has(mode)) { this.openDirect(subscription); return; }
      let channel = this.channels.get(mode);
      if (!channel) {
        try { channel = this.openChannel(mode); }
        catch {
          if (this.supportedModes.has(mode)) { this.disconnect(subscription); return; }
          this.openDirect(subscription);
          return;
        }
      }
      subscription.channel = channel;
      channel.subscriptions.set(subscription.id, subscription);
      if (channel.ready) this.subscribe(subscription);
      return;
    }
    if (message.type === 'negotiate') throw new Error('Remote session has already negotiated.');
    if (subscription.directReady) { subscription.direct!.send(message); return; }
    if (subscription.channel?.ready && subscription.subscribed) {
      this.write(subscription.channel, { protocolVersion: PROTOCOL_VERSION, type: 'message', subscriptionId: subscription.id, message });
      this.observe('outbound', message);
      return;
    }
    const bytes = utf8.encode(encoded.json).byteLength;
    if (subscription.queued.length >= SESSION_CHANNEL_MAX_PENDING_FRAMES
      || subscription.queuedBytes + bytes > SESSION_CHANNEL_MAX_FRAME_BYTES
      || this.pendingBytes + bytes > SESSION_CHANNEL_MAX_BUFFERED_BYTES) {
      this.disconnect(subscription);
      throw new Error('Remote session pending message limit reached.');
    }
    subscription.queued.push(message);
    subscription.queuedBytes += bytes;
    this.pendingBytes += bytes;
  }

  private openChannel(mode: Mode): Channel {
    const socket = this.dependencies.createSocket(mode);
    const channel: Channel = { mode, socket, subscriptions: new Map(), active: true, opened: socket.readyState === 1, ready: false };
    this.channels.set(mode, channel);
    this.armOpenDeadline(channel);
    this.armReadyDeadline(channel);
    socket.onopen = () => {
      if (!channel.active) return;
      channel.opened = true;
      clearTimeout(channel.openTimer);
      channel.openTimer = undefined;
      this.armReadyDeadline(channel);
    };
    socket.onmessage = ({ data }) => {
      if (!channel.active) return;
      if (typeof data !== 'string' || utf8.encode(data).byteLength > SESSION_CHANNEL_MAX_FRAME_BYTES) {
        this.invalidBody(); this.failChannel(channel); return;
      }
      const decoded = decodeSessionChannelServerMessage(data);
      if (decoded.status === 'rejected') { this.invalidBody(); this.failChannel(channel); return; }
      const frame = decoded.value;
      if (frame.type === 'session_succession_committed') {
        if (!channel.ready || !channel.successions) { this.invalidBody(); this.failChannel(channel); return; }
        this.dependencies.onSuccession?.(frame.succession); return;
      }
      if (frame.type === 'session_title_updated') { this.dependencies.onTitle?.(frame.session); return; }
      if (frame.type === 'session_states') { if (channel.ready) this.dependencies.onSessionStates?.(frame); return; }
      if (frame.type === 'session_reads') { if (channel.ready) this.dependencies.onSessionReads?.(frame); return; }
      if (frame.type === 'session_drafts') { if (channel.ready) this.dependencies.onSessionDrafts?.(frame); return; }
      if (frame.type === 'session_outbox') { if (channel.ready) this.dependencies.onSessionOutbox?.(frame); return; }
      if (frame.type === 'window_groups') { if (channel.ready) this.dependencies.onWindowGroups?.(frame); return; }
      if (frame.type === 'lists_changed') { if (channel.ready && mode === 'activity') notifyListsChanged(frame.lists.flatMap(item => item.list === 'other' ? [] : [item.list])); return; }
      if (frame.type === 'session_migrated') { this.dependencies.onMigration?.(frame.migration); return; }
      if (frame.type === 'ready' && !channel.ready) {
        channel.ready = true;
        channel.successions = this.dependencies.sessionSuccessions === true && frame.successions === 1;
        channel.preemption = frame.preemption === 1;
        this.dependencies.onSuccessionSupport?.(channel.successions);
        channel.opened = true;
        clearTimeout(channel.openTimer);
        channel.openTimer = undefined;
        this.supportedModes.add(mode);
        clearTimeout(channel.readyTimer);
        channel.readyTimer = undefined;
        this.startHeartbeat(channel);
        if (mode === 'activity') {
          this.setLink('up');
          this.stateRetryDelay = this.dependencies.stateRetryMs ?? 1_000;
          noteListSignals(frame.lists === 1);
          // Every page's lists are read again after the feed was lost; spread over a few seconds, a Relay that just restarted is not asked
          // for all of them by every page at once.
          if (this.feedOpened) {
            announceFeedReopen();
            const spread = this.dependencies.feedReopenSpreadMs ?? FEED_REOPEN_SPREAD_MS, delay = Math.floor(Math.random() * spread);
            clearTimeout(this.feedReopenTimer);
            if (channel.active && !this.disposed) {
              if (delay > 0) this.feedReopenTimer = setTimeout(refreshFeedLists, delay);
              else refreshFeedLists();
            }
          }
          this.feedOpened = true;
        }
        for (const subscription of [...channel.subscriptions.values()]) this.subscribe(subscription);
      } else if (!channel.ready || frame.type === 'ready') {
        this.invalidBody(); this.failChannel(channel);
      } else if (frame.type === 'pong') {
        clearTimeout(channel.pongTimer);
        channel.pongTimer = undefined;
        channel.probingResume = false;
      } else {
        const subscription = channel.subscriptions.get(frame.subscriptionId);
        if (!subscription?.active) return;
        if (frame.type === 'closed') this.disconnect(subscription, { permanent: frame.code === 1008 || frame.code === SESSION_OWNED_CLOSE_CODE, reason: frame.reason,
          ...(frame.code === SESSION_OWNED_CLOSE_CODE ? { owned: true as const } : {}),
          ...(frame.code === SESSION_CAPACITY_CLOSE_CODE ? { capacity: true as const } : {}),
          ...(frame.code === SESSION_PREEMPTED_CLOSE_CODE ? { preempted: true as const } : {}) });
        else {
          this.observe('inbound', frame.message);
          subscription.listener.onMessage(frame.message);
        }
      }
    };
    // Transport failure is not proof that this Relay lacks multiplexing support.
    socket.onclose = event => {
      if (channel.carriedLaterFields && (event as { code?: number } | undefined)?.code === 1008) this.laterFieldsRefused = true;
      this.failChannel(channel, 'temporary');
    };
    socket.onerror = () => {
      if (!channel.active) return;
      this.dependencies.diagnostic({ source: 'websocket', code: 'connection_failed', message: 'Relay WebSocket connection failed.', recoverable: true });
      this.failChannel(channel, 'temporary');
    };
    return channel;
  }

  private armOpenDeadline(channel: Channel): void {
    clearTimeout(channel.openTimer);
    channel.openTimer = undefined;
    if (channel.active && !channel.opened && !this.pageHidden) {
      channel.openTimer = setTimeout(() => {
        // An activity channel that never opens counts as a lost link, even on the first open.
        if (channel.mode === 'activity') this.setLink('down');
        this.failChannel(channel, false);
      }, channelOpenTimeoutMs);
    }
  }

  private armReadyDeadline(channel: Channel): void {
    clearTimeout(channel.readyTimer);
    channel.readyTimer = undefined;
    if (channel.active && channel.opened && !channel.ready && !this.pageHidden) {
      channel.readyTimer = setTimeout(() => this.failChannel(channel, 'temporary'), channelReadyTimeoutMs);
    }
  }

  /**
   * A hidden page keeps telling the Relay it is alive without enforcing replies, which a throttled page
   * could miss. A page the browser freezes stops pinging, so the Relay can release the sessions it held.
   */
  private startKeepalive(channel: Channel): void {
    if (!channel.active || !channel.ready || channel.keepaliveTimer) return;
    channel.keepaliveTimer = setInterval(() => {
      if (!channel.active) return;
      try { this.write(channel, { protocolVersion: PROTOCOL_VERSION, type: 'ping' }); }
      catch { /* write retires the channel. */ }
    }, hiddenKeepaliveMs);
  }

  private stopKeepalive(channel: Channel): void {
    clearInterval(channel.keepaliveTimer);
    channel.keepaliveTimer = undefined;
  }

  private startHeartbeat(channel: Channel): void {
    if (this.pageHidden) { this.startKeepalive(channel); return; }
    if (channel.pingTimer) return;
    channel.pingTimer = setInterval(() => {
      if (!channel.active || this.pageHidden || channel.pongTimer) return;
      channel.pongTimer = setTimeout(() => this.failChannel(channel, false), 10_000);
      try { this.write(channel, { protocolVersion: PROTOCOL_VERSION, type: 'ping' }); }
      catch { /* write retires the channel. */ }
    }, 30_000);
  }

  private pauseDeadlines(channel: Channel): void {
    clearTimeout(channel.openTimer);
    clearTimeout(channel.readyTimer);
    clearInterval(channel.pingTimer);
    clearTimeout(channel.pongTimer);
    channel.openTimer = undefined;
    channel.readyTimer = undefined;
    channel.pingTimer = undefined;
    channel.pongTimer = undefined;
    channel.probingResume = false;
    this.stopKeepalive(channel);
  }

  private probeResume(channel: Channel): void {
    if (!channel.active || channel.probingResume) return;
    channel.probingResume = true;
    clearTimeout(channel.pongTimer);
    channel.pongTimer = setTimeout(() => this.failChannel(channel, false), foregroundProbeTimeoutMs);
    try { this.write(channel, { protocolVersion: PROTOCOL_VERSION, type: 'ping' }); }
    catch { /* write retires the channel. */ }
  }

  private subscribe(subscription: Subscription): void {
    if (!subscription.active || subscription.subscribed) return;
    try {
      const channel = subscription.channel!;
      const idleMs = channel.preemption ? this.idleMs(subscription, Date.now()) : undefined;
      this.write(channel, {
        protocolVersion: PROTOCOL_VERSION, type: 'subscribe', subscriptionId: subscription.id,
        agentId: subscription.agentId, message: subscription.negotiation!, ...(idleMs === undefined ? {} : { idleMs }),
      });
      if (subscription.negotiation!.preparing || subscription.negotiation!.itemDetail) channel.carriedLaterFields = true;
      subscription.subscribed = true;
      subscription.reported = idleMs === undefined;
      this.observe('outbound', subscription.negotiation!);
      const queued = subscription.queued.splice(0);
      this.pendingBytes -= subscription.queuedBytes;
      subscription.queuedBytes = 0;
      for (const message of queued) this.send(subscription, message);
    } catch {
      this.disconnect(subscription);
    }
  }

  private openDirect(subscription: Subscription): void {
    subscription.channel = undefined;
    try {
      subscription.direct = this.dependencies.connectDirect(subscription.agentId, {
        onOpen: () => {
          if (!subscription.active) return;
          subscription.directReady = true;
          try {
            subscription.direct!.send(subscription.negotiation!);
            const queued = subscription.queued.splice(0);
            this.pendingBytes -= subscription.queuedBytes;
            subscription.queuedBytes = 0;
            for (const message of queued) {
              if (!subscription.active) break;
              subscription.direct!.send(message);
            }
          } catch { this.disconnect(subscription); }
        },
        onMessage: (message) => { if (subscription.active) subscription.listener.onMessage(message); },
        onDisconnect: () => this.disconnect(subscription),
      });
    } catch { this.disconnect(subscription); }
  }

  private failChannel(channel: Channel, fallbackPolicy: 'remember' | 'temporary' | false = 'remember'): void {
    if (!channel.active) return;
    if (!channel.ready && this.dependencies.sessionSuccessions) this.dependencies.onSuccessionSupport?.(false);
    const fallback = fallbackPolicy !== false && !channel.ready && !this.supportedModes.has(channel.mode) && !this.disposed;
    const subscriptions = [...channel.subscriptions.values()];
    this.stopChannel(channel);
    if (fallback && fallbackPolicy === 'remember') this.legacyModes.add(channel.mode);
    for (const subscription of subscriptions) {
      subscription.channel = undefined;
      if (fallback && subscription.active) this.openDirect(subscription);
      else this.disconnect(subscription);
    }
    if (channel.mode === 'activity') {
      if (this.link === 'up') this.setLink('down');
      this.retryStateChannel();
    }
  }

  private stopChannel(channel: Channel): void {
    channel.active = false;
    if (channel.mode === 'activity') clearTimeout(this.feedReopenTimer);
    if (this.channels.get(channel.mode) === channel) this.channels.delete(channel.mode);
    channel.subscriptions.clear();
    this.pauseDeadlines(channel);
    channel.socket.onopen = null;
    channel.socket.onmessage = null;
    channel.socket.onclose = null;
    channel.socket.onerror = () => undefined;
    channel.socket.close();
  }

  private retire(subscription: Subscription): void {
    if (!subscription.active) return;
    subscription.active = false;
    this.subscriptions.delete(subscription);
    subscription.queued = [];
    this.pendingBytes -= subscription.queuedBytes;
    subscription.queuedBytes = 0;
    subscription.direct?.close();
    const channel = subscription.channel;
    if (!channel) return;
    channel.subscriptions.delete(subscription.id);
    if (!channel.ready && channel.subscriptions.size === 0 && !(channel.mode === 'activity' && this.stateWatchers)) {
      this.stopChannel(channel);
      return;
    }
    if (channel.active && channel.ready && subscription.subscribed) {
      try { this.write(channel, { protocolVersion: PROTOCOL_VERSION, type: 'unsubscribe', subscriptionId: subscription.id }); }
      catch { /* write disconnects remaining subscriptions on this channel. */ }
    }
  }

  private disconnect(subscription: Subscription, closure?: RemoteDisconnectReason): void {
    if (!subscription.active) return;
    this.retire(subscription);
    subscription.listener.onDisconnect(closure);
  }

  private write(channel: Channel, message: SessionChannelClientMessage): void {
    if (!channel.active || (channel.socket.readyState !== undefined && channel.socket.readyState !== 1)) {
      this.failChannel(channel, false);
      throw withMessageKey(new Error('Remote WebSocket connection is closed.'), 'client.error.socketClosed');
    }
    const encoded = encodeSessionChannelClientMessage(message);
    if (encoded.status === 'rejected') throw new Error('Session channel message was rejected by the public protocol.');
    const bytes = utf8.encode(encoded.json).byteLength;
    if (bytes > SESSION_CHANNEL_MAX_FRAME_BYTES || (channel.socket.bufferedAmount ?? 0) + bytes > SESSION_CHANNEL_MAX_BUFFERED_BYTES) {
      this.failChannel(channel, false);
      throw new Error('Remote session channel buffer limit reached.');
    }
    try { channel.socket.send(encoded.json); }
    catch (error) { this.failChannel(channel, false); throw error; }
  }

  private observe(direction: RemoteProtocolObservation['direction'], message: RemoteProtocolObservation['message']): void {
    this.dependencies.observe({ direction, channel: 'websocket', message });
  }

  private invalidBody(): void {
    this.dependencies.diagnostic({
      source: 'websocket', code: 'invalid_wire_body',
      message: 'Relay response was rejected by the public protocol.', recoverable: true,
    });
  }
}
