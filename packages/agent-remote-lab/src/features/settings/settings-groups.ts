/**
 * The Settings page (design "Navigation and Settings"): six groups in a fixed order, the items each holds for this reader, and the
 * items of each computer. Every setting has exactly one home: an item belongs to one group, and an assistant's own name, avatar
 * and process mode stay in its details. Pure: the page passes what it knows in.
 */
import type { ComputerTab, SettingsGroupId } from '../../kernel/destinations.js';

export type SettingsItemId =
  | 'theme' | 'language' | 'motion' | 'defaultView' | 'mobileDisplay'
  | 'processMode' | 'notifications' | 'push' | 'letters' | 'unattended' | 'audit' | 'style' | 'about' | 'skills'
  | 'computers' | 'pairing'
  | 'cache'
  | 'layoutDiagnostics' | 'trace' | 'inspector'
  | 'account' | 'security' | 'signOut' | 'versions';
/** What a computer's page holds, by tab: how it is doing, its coding agents, its connections, and for its owner its Controller. */
export type ComputerItemId = 'status' | 'environment' | 'agents' | 'smartReading' | 'warmSessions' | 'vscodeTunnel' | 'previews' | 'hostSecurity' | 'controllerUpdates' | 'codexDaemon' | 'openStats' | 'incidents' | 'revoke';

export interface SettingsFacts {
  /** Signed in through the gateway, as an account that can sign out. */
  readonly account: boolean;
  /** This device can show desktop notifications (not a phone). */
  readonly notificationsAvailable: boolean;
}
export interface ComputerFacts { readonly owned: boolean }
export interface SettingsGroup { readonly id: SettingsGroupId; readonly items: readonly SettingsItemId[] }

export function settingsGroups(facts: SettingsFacts): readonly SettingsGroup[] {
  return [
    { id: 'general', items: ['theme', 'language', 'motion', 'defaultView', 'mobileDisplay'] },
    // Push has a row on every device: where it does not work, the row says why.
    // The audit of what the bots did, beside what all assistants share (bots design 7).
    { id: 'assistants', items: ['processMode', ...(facts.notificationsAvailable ? ['notifications' as const] : []), 'push', 'letters', 'style', 'about', 'skills', 'unattended', 'audit'] },
    { id: 'computers', items: ['computers', 'pairing'] },
    { id: 'privacy', items: ['cache'] },
    { id: 'advanced', items: ['layoutDiagnostics', 'trace', 'inspector'] },
    { id: 'account', items: [...(facts.account ? ['account', 'security', 'signOut'] as const : []), 'versions'] },
  ];
}

/**
 * A computer's tabs and what each holds. Everyone sees Overview, its coding agents and its connections; only its owner changes its
 * smart reading, its credential and what it can stop, and has Maintenance (Controller updates, the Codex daemon, recent session problems, disconnecting),
 * and the last day's session opens on Overview.
 */
export function computerTabs({ owned }: ComputerFacts): readonly { readonly tab: ComputerTab; readonly items: readonly ComputerItemId[] }[] {
  return [
    { tab: 'overview', items: ['status', ...(owned ? ['openStats' as const] : []), 'environment'] },
    { tab: 'agents', items: ['agents', ...(owned ? ['smartReading' as const, 'warmSessions' as const] : [])] },
    { tab: 'connections', items: ['vscodeTunnel', 'previews', ...(owned ? ['hostSecurity' as const] : [])] },
    ...(owned ? [{ tab: 'maintenance' as const, items: ['controllerUpdates', 'codexDaemon', 'incidents', 'revoke'] as const }] : []),
  ];
}
