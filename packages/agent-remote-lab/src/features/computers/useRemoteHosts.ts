import { errorWords, LIST_FALLBACK_MS, listSignalsLive, watchFeedRefresh, watchListChanges, watchListSignalsLive } from '@orchardworks/agent-client';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { HostPairingService, RemoteHost } from '../../kernel/remote-host.js';

export function useRemoteHosts(service: HostPairingService, enabled: boolean, discovery = true, activeHostId?: string) {
  const t = useTranslate();
  const words = useRef(t); words.current = t;
  const [hosts, setHosts] = useState<RemoteHost[]>([]);
  /** Until the first list arrives, an empty list does not mean a Host is missing. */
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string>();
  const [generation, setGeneration] = useState(0);
  const retry = useCallback(() => setGeneration((value) => value + 1), []);
  const signalled = useSyncExternalStore(watchListSignalsLive, listSignalsLive);
  useEffect(() => {
    if (!enabled) return;
    let retired = false;
    let inFlight = false;
    let request = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let offline = false;
    // A Relay that signals changes says when the list changed (a Host came, went or is back), so the list is read then and polled only as a
    // fallback, never faster while a Host is away. Without signals, a Host that is reconnecting is read again soon, and discovery every 5 s.
    const period = () => signalled ? LIST_FALLBACK_MS : discovery || offline ? 5000 : 30000;
    let again = false;
    const load = async () => {
      if (document.visibilityState === 'hidden') return;
      // A change told while a read is out is read once more after it, since that read may have started before the change.
      if (inFlight) { again = true; return; }
      inFlight = true;
      const current = ++request;
      try {
        const result = await service.hosts();
        // A Host that is reconnecting turns offline or online within seconds, so the list is read again soon.
        offline = !!activeHostId && activeHostId !== 'local' && result.hosts.find(host => host.id === activeHostId)?.online !== true || result.hosts.some(host => host.reconnecting);
        if (!retired && request === current) { setHosts(previous => JSON.stringify(previous) === JSON.stringify(result.hosts) ? previous : result.hosts); setLoaded(true); setError(undefined); }
      } catch (reason) { if (!retired && request === current) setError(errorWords(reason, words.current, 'hosts.error.loadHosts')); }
      finally {
        if (request === current) inFlight = false;
        clearTimeout(timer);
        if (again && !retired && request === current) { again = false; void load(); return; }
        if (!retired) timer = setTimeout(() => void load(), period());
      }
    };
    // A hidden page stops the interval. Becoming visible starts it again and loads nothing; a reopened feed loads at once.
    const visible = () => {
      if (document.visibilityState === 'hidden' || inFlight || retired) return;
      clearTimeout(timer);
      timer = setTimeout(() => void load(), period());
    };
    document.addEventListener('visibilitychange', visible);
    const unwatch = watchFeedRefresh(() => void load(), 'list'), unsignal = watchListChanges('hosts', () => void load(), false);
    void load();
    return () => { retired = true; unwatch(); unsignal(); document.removeEventListener('visibilitychange', visible); clearTimeout(timer); };
  }, [service, enabled, generation, discovery, activeHostId, signalled]);
  return { hosts, loaded, error, retry };
}
