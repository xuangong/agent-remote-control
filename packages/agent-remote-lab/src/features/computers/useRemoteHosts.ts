import { errorWords, watchFeedRefresh } from '@orchardworks/agent-client';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import { useCallback, useEffect, useRef, useState } from 'react';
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
  useEffect(() => {
    if (!enabled) return;
    let retired = false;
    let inFlight = false;
    let request = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let offline = false;
    const load = async () => {
      if (inFlight || document.visibilityState === 'hidden') return;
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
        if (!retired) timer = setTimeout(() => void load(), discovery || offline ? 5000 : 30000);
      }
    };
    // A hidden page stops the interval. Becoming visible starts it again and loads nothing; a reopened feed loads at once.
    const visible = () => {
      if (document.visibilityState === 'hidden' || inFlight || retired) return;
      clearTimeout(timer);
      timer = setTimeout(() => void load(), discovery || offline ? 5000 : 30000);
    };
    document.addEventListener('visibilitychange', visible);
    const unwatch = watchFeedRefresh(() => void load());
    void load();
    return () => { retired = true; unwatch(); document.removeEventListener('visibilitychange', visible); clearTimeout(timer); };
  }, [service, enabled, generation, discovery, activeHostId]);
  return { hosts, loaded, error, retry };
}
