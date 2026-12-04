// How a computer is written wherever it is named: a list label that tells equal names apart, and the system it runs.
import { disambiguateHostNames, hostLoad, hostOsLabel, hostOsOf, type HostLoad, type HostOs, type HostStatus } from '@orchardworks/agent-remote-protocol';
import type { RemoteHost } from './remote-host.js';

/** One label per Host id; Hosts whose names collide carry the last four characters of their id. */
export function hostLabels(hosts: readonly Pick<RemoteHost, 'id' | 'name'>[]): Map<string, string> {
  return disambiguateHostNames(hosts);
}

/** The system a Host reported, when it did. */
export const hostSystem = (host: Pick<RemoteHost, 'environment'>): HostOs | undefined => hostOsOf(host.environment);

/** "Mac mini · macOS 26 · busy": the label, the system when the Host reported one, and the load word when its figures are known. */
export function hostWithOs(label: string, host: Pick<RemoteHost, 'environment'>, loadWord?: string): string {
  const os = hostSystem(host);
  return [label, ...(os ? [hostOsLabel(os)] : []), ...(loadWord ? [loadWord] : [])].join(' · ');
}

/** How much room a computer has, from its last status; undefined without figures. */
export const hostLoadOf = (status: { memory?: HostStatus['memory'] | undefined; cpu?: { usage: number } | undefined } | undefined): HostLoad | undefined => status ? hostLoad({ memory: status.memory, cpu: status.cpu }) : undefined;

/** A raw platform id as a word a person knows; an id it does not know is not shown. */
const platformWord = (platform: string | undefined): string | undefined => ({ darwin: 'macOS', linux: 'Linux', win32: 'Windows' } as Record<string, string>)[platform ?? ''];

/** The system as a list line says it: "macOS 26", then the architecture; an older Controller's platform and architecture when no environment came. */
export function hostSystemParts(host: Pick<RemoteHost, 'environment' | 'controller'>): string[] {
  const os = hostSystem(host);
  if (os) return [hostOsLabel(os), os.arch];
  return [host.environment?.os.name ?? platformWord(host.controller?.platform), host.environment?.os.arch ?? host.controller?.arch].filter((part): part is string => !!part);
}
