import { createContext } from 'react';
import { RemoteSessionClient, type AgentReplica, type RemoteAgentTransport, type SessionControlExtension } from '@orchardworks/agent-client';
import { recoverMessages } from '../kernel/message-recovery.js';
import { sessionKey, type SessionEntry } from '../kernel/session-tree.js';
import { observeStoredDisplay } from '../kernel/stored-display-observer.js';
import { restoreReplicaFromDevice } from '../kernel/stored-display.js';

type Identity = Pick<SessionEntry, 'hostId' | 'providerId' | 'nativeSessionId'>;
interface Connection {
  agentId: string;
  key?: string;
  session?: Identity;
  client: RemoteSessionClient;
  replica: AgentReplica;
  viewers: number;
  /** A view shows the conversation; reported to the Relay and to Track. */
  shown: boolean;
  stopRecovery(): void;
  stopDisplay(): void;
}

/** Keeps already opened conversations live while a view or retention owner needs them. */
export class ConversationConnections {
  private readonly connections = new Map<string, Connection>();
  private readonly listeners = new Set<() => void>();
  private readonly retained = new Map<string, Set<string>>();
  private clearing = false;
  /** A page such as Settings covers the workbench: its views stay mounted but show no conversation to the person. */
  private covered = false;

  constructor(private readonly transport: RemoteAgentTransport, private readonly recoveryScope?: string, private readonly controlExtension?: (agentId: string, session?: Identity) => SessionControlExtension | undefined) {}

  get agentIds(): string[] { return [...this.connections.keys()]; }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  find(session: Identity): Connection | undefined {
    const key = sessionKey(session);
    return [...this.connections.values()].find(connection => connection.key === key);
  }

  retainSessions(owner: string, sessions: readonly Identity[]): void {
    if (sessions.length) this.retained.set(owner, new Set(sessions.map(sessionKey)));
    else this.retained.delete(owner);
    for (const connection of this.connections.values()) this.collect(connection);
  }

  acquire(agentId: string, replica: AgentReplica, session?: Identity): { client: RemoteSessionClient; replica: AgentReplica; release(): void } {
    let connection = this.connections.get(agentId);
    const previous = connection;
    const previousKey = connection?.key;
    if (!connection) {
      const key = session ? sessionKey(session) : undefined;
      connection = { agentId, key, ...(session ? { session } : {}), replica, viewers: 0, shown: false,
        client: new RemoteSessionClient(agentId, this.transport, replica, { historyPageSize: 100, requireSessionControl: true, handoffTarget: key, controlExtension: this.controlExtension?.(agentId, session) }),
        stopRecovery: this.recoveryScope ? recoverMessages(replica, this.recoveryScope, key ?? agentId, agentId) : () => {},
        stopDisplay: this.recoveryScope && session ? observeStoredDisplay(this.recoveryScope, session, replica) : () => {},
      };
      this.connections.set(agentId, connection);
      // Rows this device last read show from the first frame; the connection's first page confirms or replaces them.
      if (this.recoveryScope && session) restoreReplicaFromDevice(this.recoveryScope, session, replica);
      try { connection.client.start(); }
      catch (error) { this.close(connection); throw error; }
    }
    if (session && connection.key !== sessionKey(session)) {
      connection.stopDisplay();
      connection.key = sessionKey(session);
      connection.session = session;
      connection.stopDisplay = this.recoveryScope ? observeStoredDisplay(this.recoveryScope, session, connection.replica) : () => {};
    }
    connection.viewers += 1;
    this.use(connection);
    if (!previous || previousKey !== connection.key) this.notify();
    const acquired = connection;
    let released = false;
    return { client: connection.client, replica: connection.replica, release: () => {
      if (released) return;
      released = true;
      acquired.viewers -= 1;
      // A layout transfer can release and reacquire the same session in one turn.
      // Let the next view retain its client before collecting unused subscriptions.
      queueMicrotask(() => { this.use(acquired); this.collect(acquired); });
    } };
  }

  /**
   * Calls `missing` once the connection of `session` hears that its Host no longer has the session (`native_session_unavailable` on its
   * stream). A journal-served open is answered before the Host is asked, so this is where a page learns it. What the connection's replica
   * heard before the watch began does not count.
   */
  watchMissing(session: Identity, missing: (message: string) => void): () => void {
    let replica: AgentReplica | undefined, heard = 0, stopReplica = () => {};
    const listen = () => {
      const diagnostics = replica!.getState().diagnostics;
      const found = diagnostics.slice(heard).find(diagnostic => diagnostic.code === 'native_session_unavailable');
      heard = diagnostics.length;
      if (found) missing(found.message);
    };
    const follow = () => {
      const next = this.find(session)?.replica;
      if (next === replica) return;
      stopReplica();
      replica = next;
      heard = replica?.getState().diagnostics.length ?? 0;
      stopReplica = replica ? replica.subscribe(listen) : () => {};
    };
    follow();
    const stopConnections = this.subscribe(follow);
    return () => { stopConnections(); stopReplica(); };
  }

  /** Conversations a view shows now. */
  shownSessions(): Identity[] {
    return [...this.connections.values()].flatMap(connection => connection.shown && connection.session ? [connection.session] : []);
  }

  /** The connection of a conversation a view shows, which Track reads instead of opening its own subscription. */
  shown(session: Identity, agentId: string): { client: RemoteSessionClient; replica: AgentReplica } | undefined {
    const connection = this.find(session);
    return connection?.agentId === agentId && connection.shown ? { client: connection.client, replica: connection.replica } : undefined;
  }

  /** A connection retained while no view shows it yields its Relay stream first. */
  private use(connection: Connection): void {
    if (this.connections.get(connection.agentId) !== connection || connection.shown === connection.viewers > 0) return;
    connection.shown = connection.viewers > 0;
    connection.client.setActive(connection.shown && !this.covered);
    this.notify();
  }

  /**
   * Whether a page covers the workbench. While it does, no conversation counts as shown to the Relay (a push reminder is not held back
   * for it); the views keep their connections, and Track still reads them.
   */
  setCovered(covered: boolean): void {
    if (this.covered === covered) return;
    this.covered = covered;
    for (const connection of this.connections.values()) if (connection.shown) connection.client.setActive(!covered);
  }

  async takeControlAfterNativeResume(agentId: string): Promise<void> {
    await this.connections.get(agentId)?.client.takeControlAfterNativeResume();
  }

  /** Discards the pool; listeners are not told, since nothing should reopen what it held. */
  clear(): void {
    this.clearing = true;
    try { for (const connection of this.connections.values()) this.close(connection); }
    finally { this.clearing = false; }
  }

  private collect(connection: Connection): void {
    if (this.connections.get(connection.agentId) !== connection || connection.viewers > 0) return;
    if (connection.key && [...this.retained.values()].some(sessions => sessions.has(connection.key!))) return;
    this.close(connection);
  }

  private close(connection: Connection): void {
    this.connections.delete(connection.agentId);
    connection.stopDisplay();
    connection.client.stop();
    connection.stopRecovery();
    this.notify();
  }

  private notify(): void {
    if (this.clearing) return;
    for (const listener of this.listeners) listener();
  }
}

export const ConversationConnectionScope = createContext<ConversationConnections | undefined>(undefined);
