// How a computer is written wherever it is named: a list label that tells equal names apart, and the system it runs.
import { disambiguateHostNames, hostOsLabel, hostOsOf, type HostOs } from '@orchardworks/agent-remote-protocol';
import type { RemoteHost } from './remote-host.js';

/** One label per Host id; Hosts whose names collide carry the last four characters of their id. */
export function hostLabels(hosts: readonly Pick<RemoteHost, 'id' | 'name'>[]): Map<string, string> {
  return disambiguateHostNames(hosts);
}

/** The system a Host reported, when it did. */
export const hostSystem = (host: Pick<RemoteHost, 'environment'>): HostOs | undefined => hostOsOf(host.environment);

/** "Mac mini · macOS 26", or the label alone for a Host that reported no system. */
export function hostWithOs(label: string, host: Pick<RemoteHost, 'environment'>): string {
  const os = hostSystem(host);
  return os ? `${label} · ${hostOsLabel(os)}` : label;
}
