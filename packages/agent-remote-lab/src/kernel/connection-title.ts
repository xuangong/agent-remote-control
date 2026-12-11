import { useEffect, useRef, useState } from 'react';
import type { RelayLinkView, Translate } from '@orchardworks/agent-client';

/**
 * The connection state the title of every screen shows, the way IM apps do (design clauses `connection-title.md`). Pure rule, and
 * the hook that feeds it from the browser's `online`/`offline` events and the activity channel's link.
 *
 * | facts                                                         | title             |
 * | the browser reports no network                                | `waiting_network` |
 * | the Relay link is down for 800 ms or more, with a network     | `connecting`      |
 * | the link is up, or the Relay asked to sign in again           | none              |
 *
 * The grace keeps a quick socket swap from flashing the title; `offline` needs none, the browser has said so.
 */
export type ConnectionTitleState = 'waiting_network' | 'connecting';

export const CONNECTING_GRACE_MS = 800;

export interface ConnectionFacts {
  readonly browserOnline: boolean;
  readonly link: RelayLinkView['state'];
  /** How long the link has been down; 0 while it is up. */
  readonly downForMs: number;
}

export function connectionTitle(facts: ConnectionFacts): ConnectionTitleState | undefined {
  if (!facts.browserOnline) return 'waiting_network';
  if (facts.link !== 'offline') return undefined;
  return facts.downForMs >= CONNECTING_GRACE_MS ? 'connecting' : undefined;
}

/** The connection as a screen shows it while it is down: the title's state, and when the statuses on screen were last confirmed. */
export interface ConnectionView {
  readonly state: ConnectionTitleState;
  /** The moment (device clock) the link was last up; absent when this page has not been connected yet. */
  readonly lastLiveAt?: number;
  /** The moment the view was computed, so a status's freshness is read against one clock. */
  readonly now: number;
}

const FRESHNESS_TICK_MS = 30_000;

/**
 * The page's connection source: down from the first fact that says so, `connecting` after the grace, and refreshed every 30 s while
 * down so "2 min ago" keeps counting. Leaves by itself when the link is up again.
 */
export function useConnectionView(browserOnline: boolean, link: RelayLinkView['state'], clock: () => number = Date.now): ConnectionView | undefined {
  const up = browserOnline && link === 'online';
  const marks = useRef<{ downAt?: number; lastLiveAt?: number; everUp?: boolean }>({});
  const [now, setNow] = useState(clock);
  // The moment it went down is the last moment the statuses on screen were live.
  if (up) { marks.current.downAt = undefined; marks.current.everUp = true; }
  else if (marks.current.downAt === undefined) {
    marks.current.downAt = clock();
    if (marks.current.everUp) marks.current.lastLiveAt = marks.current.downAt;
  }
  useEffect(() => {
    if (up) return;
    const downAt = marks.current.downAt ?? clock();
    const grace = setTimeout(() => setNow(clock()), Math.max(0, downAt + CONNECTING_GRACE_MS - clock()));
    const tick = setInterval(() => setNow(clock()), FRESHNESS_TICK_MS);
    return () => { clearTimeout(grace); clearInterval(tick); };
  }, [up, clock]);
  if (up) return undefined;
  const at = Math.max(now, clock());
  const state = connectionTitle({ browserOnline, link, downForMs: at - (marks.current.downAt ?? at) });
  if (!state) return undefined;
  return { state, now: at, ...(marks.current.lastLiveAt !== undefined ? { lastLiveAt: marks.current.lastLiveAt } : {}) };
}

/**
 * A live status shown while the connection is down is the last one known, with how old it is: "Last known: Working, 2 min ago".
 */
export function lastKnownWords(status: string, connection: Pick<ConnectionView, 'lastLiveAt' | 'now'>, t: Translate, locale?: string): string {
  if (connection.lastLiveAt === undefined) return t('connection.lastKnown', { status });
  const age = Math.max(0, connection.now - connection.lastLiveAt);
  const when = age < 60_000 ? t('connection.justNow')
    : age < 3_600_000 ? t('connection.minutesAgo', { count: Math.floor(age / 60_000) })
    : new Date(connection.lastLiveAt).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
  return t('connection.lastKnownAt', { status, when });
}
