import { useEffect, useMemo, useRef, useState } from 'react';
import type { HostLoad, HostStatus } from '@orchardworks/agent-remote-protocol';
import { hostLoadOf } from '../../kernel/host-display.js';
import type { RemoteHost } from '../../kernel/remote-host.js';

/**
 * The load of each online computer that reports status, read once each while a Host select is open (`enabled`); a failed read leaves that computer
 * without a mark. Offline computers and computers with no status are never read. A new `read` function alone (a caller that binds it on each
 * render) reads nothing again: only opening the select or a change in the computers does.
 */
export function useHostLoads(read: ((hostId: string) => Promise<HostStatus>) | undefined, hosts: readonly Pick<RemoteHost, 'id' | 'online' | 'hostStatus'>[], enabled: boolean): Record<string, HostLoad> {
  const [loads, setLoads] = useState<Record<string, HostLoad>>({});
  const ids = useMemo(() => hosts.filter(host => host.online && host.hostStatus).map(host => host.id).join('\n'), [hosts]);
  const reader = useRef(read);
  reader.current = read;
  const readable = !!read;
  useEffect(() => {
    const read = reader.current;
    if (!enabled || !read || !ids) return;
    let cancelled = false;
    for (const id of ids.split('\n')) read(id).then(status => {
      const load = hostLoadOf(status);
      if (!cancelled && load) setLoads(current => current[id] === load ? current : { ...current, [id]: load });
    }, () => undefined);
    return () => { cancelled = true; };
  }, [enabled, readable, ids]);
  return loads;
}
