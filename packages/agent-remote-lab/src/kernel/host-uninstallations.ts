import { createContext } from 'react';

/**
 * Which computers' Controllers were uninstalled, how a computer is named where a conversation says where it runs, and the ways to Settings > Computers. A conversation, a bot's
 * details and the roster read it instead of each carrying the Host list; the page provides it from the Relay's Host list.
 */
export interface HostUninstallations {
  /** When the Host's Controller was uninstalled; undefined for a Host that is not (including an unknown one). */
  uninstalledAt(hostId: string): number | undefined;
  /** Opens Settings > Computers, where the computer is removed or reinstalled; absent where the page has no such place. */
  openComputers?(): void;
  /** How a computer is written where a conversation says where it runs: its label (equal names told apart), its system and whether it is online. Undefined for a Host the account does not have. */
  hostPlace?(hostId: string): { readonly label: string; readonly system?: string; readonly online: boolean; /** Display names of the coding agents it runs, by provider id. */ readonly providers?: Readonly<Record<string, string>> } | undefined;
  /** Opens that computer's own page in Settings > Computers. */
  openComputer?(hostId: string): void;
}
export const NO_UNINSTALLATIONS: HostUninstallations = { uninstalledAt: () => undefined };
export const HostUninstallationsContext = createContext<HostUninstallations>(NO_UNINSTALLATIONS);
