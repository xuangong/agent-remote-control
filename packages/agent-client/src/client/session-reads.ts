import type { SessionChannelServerMessage } from '@orchardworks/agent-remote-protocol';
import type { SessionStateRef } from './session-states.js';

export type SessionReadsFrame = Extract<SessionChannelServerMessage, { type: 'session_reads' }>;
export interface SessionReadsView {
  /** When the account started keeping read positions; undefined until it does. */
  since?: number;
  /** The time of the latest reply the owner has seen in a session. */
  readAt(session: SessionStateRef): number | undefined;
  /** Whether the owner marked the session unread, a mark that stands until it is read again. */
  marked(session: SessionStateRef): boolean;
  /**
   * Whether a session with a reply produced at replyAt is unread: marked unread, or the reply is after the session's
   * position, or after `since` without one.
   */
  unread(session: SessionStateRef, replyAt: number | undefined): boolean;
}
type Position = { readAt: number; markedUnread?: true };

const key = (session: SessionStateRef) => JSON.stringify([session.hostId, session.providerId, session.nativeSessionId]);

/** The account's read positions the Relay shares, plus the ones this page advanced and has not heard back about yet. */
export class SessionReadStore {
  private since: number | undefined;
  private readonly positions = new Map<string, Position>();
  private readonly listeners = new Set<(view: SessionReadsView) => void>();

  apply(frame: SessionReadsFrame): void {
    if (frame.snapshot) this.positions.clear();
    if (frame.since !== undefined) this.since = frame.since;
    // A position the Relay shares carries its mark, unless this page has read further since.
    for (const read of frame.reads ?? []) this.raise(key(read), read.readAt, read.markedUnread ?? false, true);
    this.notify();
  }

  /**
   * Advances a position on this page at once and sets its mark (`unread`) or clears it; false when it would neither move forward
   * nor change the mark.
   */
  advance(session: SessionStateRef, readAt: number, unread = false): boolean {
    if (!this.raise(key(session), readAt, unread, false)) return false;
    this.notify();
    return true;
  }

  view(): SessionReadsView {
    const since = this.since, positions = new Map(this.positions);
    return {
      ...(since === undefined ? {} : { since }),
      readAt: session => positions.get(key(session))?.readAt,
      marked: session => !!positions.get(key(session))?.markedUnread,
      unread: (session, replyAt) => {
        if (since === undefined) return false;
        const position = positions.get(key(session));
        if (position?.markedUnread) return true;
        return replyAt !== undefined && replyAt > (position?.readAt ?? since);
      },
    };
  }

  subscribe(listener: (view: SessionReadsView) => void): () => void {
    this.listeners.add(listener);
    listener(this.view());
    return () => { this.listeners.delete(listener); };
  }

  dispose(): void { this.listeners.clear(); this.positions.clear(); this.since = undefined; }

  private raise(id: string, readAt: number, unread: boolean, shared: boolean): boolean {
    const known = this.positions.get(id), at = Math.max(readAt, known?.readAt ?? -1);
    // A shared position behind this page's says nothing of the mark: this page's later read set it.
    const marked = shared && known && known.readAt > readAt ? !!known.markedUnread : unread;
    if (known && known.readAt === at && !!known.markedUnread === marked) return false;
    this.positions.set(id, { readAt: at, ...(marked ? { markedUnread: true as const } : {}) });
    return true;
  }

  private notify(): void {
    const view = this.view();
    for (const listener of [...this.listeners]) listener(view);
  }
}
