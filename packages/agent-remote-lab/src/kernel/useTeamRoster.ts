// The Team roster the page reads: tasks, rooms and bots' inboxes are Teams on the Relay, and the task directory, rooms and boards show them.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { errorWords, listSignalsLive, RemoteTeamClient, watchList, watchListChanges, watchListSignalsLive, withMessageKey } from '@orchardworks/agent-client';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import type { Team } from '@orchardworks/agent-remote-protocol';
import { workspaceFetch } from './workspace-access.js';

/** How often the Team roster refreshes while a room is open (`watchingMs`), and otherwise (`idleMs`). */
export interface TeamRefreshPeriods { watchingMs: number; idleMs: number }
export const TEAM_REFRESH_PERIODS: TeamRefreshPeriods = { watchingMs: 4_000, idleMs: 30_000 };
/** The periods the roster refreshes at; a page keeps `TEAM_REFRESH_PERIODS`, and a test passes shorter ones instead of waiting them out. */
export const TeamRefresh = createContext<TeamRefreshPeriods>(TEAM_REFRESH_PERIODS);
/** How soon after a change on the shared feeds the roster is read again; the changes of that time are read once. */
export const TEAM_NUDGE_MS = 500;
/** A read of the roster that has not answered by then is given up, so a request the browser never settles cannot stop the roster's later refreshes. */
export const ROSTER_READ_DEADLINE_MS = 45_000;

/** The views that show a bot's board and want the roster followed closely, as an open room does; the count falls back to nothing when they close. */
let boardViews = 0;
const boardViewListeners = new Set<() => void>();
const changeBoardViews = (by: number) => { boardViews += by; for (const listener of boardViewListeners) listener(); };
/** While `shown`, the roster refreshes at the watching period (a bot's board in its details changes as the bots work). */
export function useWatchTeamRoster(shown: boolean): void {
  useEffect(() => { if (!shown) return; changeBoardViews(1); return () => changeBoardViews(-1); }, [shown]);
}

/** The Teams that are not tasks, links, inboxes or answer sessions: a room, or a Team of an earlier build. Answer sessions travel with the tasks. */
interface Inputs {
  baseUrl: string; enabled: boolean;
  /** The loaded Teams of this `baseUrl`, absent until the first read. */
  teams: readonly Team[] | undefined;
  /** The loaded tasks, inboxes and answer sessions of this `baseUrl`: a question still unanswered is followed closely too. */
  tasks?: readonly Team[] | undefined;
  publish(baseUrl: string, teams: Team[], tasks: Team[]): void;
}
/** Loads the Team roster from the Relay and keeps it current: closely while a room is open, otherwise twice a minute. */
export function useTeamRoster({ baseUrl, enabled, teams, tasks, publish }: Inputs): { loadError: string; refreshSoon(): void } {
  const t = useTranslate();
  const client = useMemo(() => new RemoteTeamClient(baseUrl, workspaceFetch), [baseUrl]);
  const [loadError, setLoadError] = useState('');
  const currentClient = useRef(client); currentClient.current = client;
  const publishing = useRef(publish); publishing.current = publish;
  const generation = useRef(0);
  const refresh = async () => {
    const ticket = ++generation.current;
    const value = await client.list();
    // Tasks, links, inboxes, answer sessions and rooms travel as Teams on the Relay; the page shows them in conversations and Chats.
    if (currentClient.current === client && ticket === generation.current) {
      publishing.current(baseUrl, value.filter(team => !team.task && !team.link && !team.inbox && !team.ask), value.filter(team => !!team.task || !!team.inbox || !!team.ask));
      setLoadError('');
    }
  };
  useEffect(() => { setLoadError(''); }, [client]);
  const loader = useRef<() => Promise<void>>();
  useEffect(() => {
    ++generation.current;
    if (!enabled) return;
    let stopped = false, inFlight = false, again = false;
    // A change told while a read is out is read once more after it, since that read may have started before the change.
    const load = async () => { if (stopped || document.visibilityState === 'hidden') return; if (inFlight) { again = true; return; } inFlight = true;
      let deadline: ReturnType<typeof setTimeout> | undefined;
      // A read given up at its deadline publishes nothing when it answers later: the next read takes a newer generation.
      const late = new Promise<never>((_, reject) => { deadline = setTimeout(() => { ++generation.current; reject(withMessageKey(new Error('Team service is unavailable.'), 'client.error.teamUnavailable')); }, ROSTER_READ_DEADLINE_MS); });
      try { await Promise.race([refresh(), late]); }
      catch (error) { if (!stopped) setLoadError(errorWords(error, t, 'team.team.operationFailed')); } finally { clearTimeout(deadline); inFlight = false; }
      if (again && !stopped) { again = false; void load(); }
    };
    loader.current = load;
    // A Relay that signals changes says when the roster changed; the periods below then stop (`signalled`).
    const unwatch = watchList(load), unsignal = watchListChanges('teams', load);
    return () => { stopped = true; ++generation.current; if (loader.current === load) loader.current = undefined; unwatch(); unsignal(); };
  }, [client, enabled, baseUrl]);
  // An open room changes as its members speak, and a question asked of a bot is waiting for its answer, so both are followed closely; otherwise the roster stays current twice a minute
  // instead of polling every few seconds on every open page.
  const boardShown = useSyncExternalStore(listener => { boardViewListeners.add(listener); return () => { boardViewListeners.delete(listener); }; }, () => boardViews > 0);
  const watching = boardShown || !!teams?.some(team => team.room?.state === 'open') || !!tasks?.some(team => team.status === 'active' && team.ask?.entries.some(entry => !entry.answer));
  const periods = useContext(TeamRefresh);
  const signalled = useSyncExternalStore(watchListSignalsLive, listSignalsLive);
  useEffect(() => {
    if (!enabled) return;
    // A room just opened: refresh at once.
    if (watching) void loader.current?.();
    // With change signals the roster is read when it changed, and never faster while the Relay is away.
    if (signalled) return;
    const timer = setInterval(() => void loader.current?.(), watching ? periods.watchingMs : periods.idleMs);
    return () => clearInterval(timer);
  }, [client, enabled, baseUrl, watching, periods, signalled]);
  // A change the page sees on its shared feeds (a bot's turn began or ended, where it may have started or ended a sub-session) reads the roster again soon,
  // once for a burst of changes, instead of waiting for the next period.
  const soon = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(soon.current), []);
  const refreshSoon = useCallback(() => {
    // A Relay that signals changes says when the roster changed: a feed change needs no read of its own.
    if (soon.current !== undefined || listSignalsLive()) return;
    soon.current = setTimeout(() => { soon.current = undefined; void loader.current?.(); }, TEAM_NUDGE_MS);
  }, []);
  return { loadError, refreshSoon };
}
