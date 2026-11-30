import { createContext } from 'react';

/**
 * Which computers' Controllers were uninstalled, and the one way out the page offers: Settings > Computers. A conversation, a bot's
 * details and the roster read it instead of each carrying the Host list; the page provides it from the Relay's Host list.
 */
export interface HostUninstallations {
  /** When the Host's Controller was uninstalled; undefined for a Host that is not (including an unknown one). */
  uninstalledAt(hostId: string): number | undefined;
  /** Opens Settings > Computers, where the computer is removed or reinstalled; absent where the page has no such place. */
  openComputers?(): void;
}
export const NO_UNINSTALLATIONS: HostUninstallations = { uninstalledAt: () => undefined };
export const HostUninstallationsContext = createContext<HostUninstallations>(NO_UNINSTALLATIONS);
