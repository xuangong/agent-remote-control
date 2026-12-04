import { useEffect, useMemo, useState } from 'react';
import type { HostLoad, HostStatus } from '@orchardworks/agent-remote-protocol';
import { hostLoadOf } from '../../kernel/host-display.js';
import type { RemoteHost } from '../../kernel/remote-host.js';

/**
 * The load of each online computer that reports status, read once each while a Host select is open (`enabled`); a failed read leaves that computer
 * without a mark. Offline computers and computers with no status are never read.
 */
export function useHostLoads(read: ((hostId: string) => Promise<HostStatus>) | undefined, hosts: readonly Pick<RemoteHost, 'id' | 'online' | 'hostStatus'>[], enabled: boolean): Record<string, HostLoad> {
  const [loads, setLoads] = useState<Record<string, HostLoad>>({});
  const ids = useMemo(() => hosts.filter(host => host.online && host.hostStatus).map(host => host.id).join('\n'), [hosts]);
  useEffect(() => {
    if (!enabled || !read || !ids) return;
    let cancelled = false;
    for (const id of ids.split('\n')) read(id).then(status => {
      const load = hostLoadOf(status);
      if (!cancelled && load) setLoads(current => current[id] === load ? current : { ...current, [id]: load });
    }, () => undefined);
    return () => { cancelled = true; };
  }, [enabled, read, ids]);
  return loads;
}
