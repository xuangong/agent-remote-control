import { useCallback, useState } from 'react';

/**
 * What the Chats sidebar keeps on this device, per Relay: which groups are collapsed, whether the Hidden section is open, and the name this device gives the default
 * group. A glance is not an edit of the shared groups, so neither is sent to the Relay.
 */
export interface RosterDevice { readonly collapsed: readonly string[]; readonly defaultTitle?: string; /** The Hidden section is open; closed unless the owner opened it. */ readonly hiddenOpen?: true }
const LIMIT = 200;
const key = (scope: string) => `agent-remote:roster-groups:${scope}`;

export function readRosterDevice(storage: Pick<Storage, 'getItem'>, scope: string): RosterDevice {
  try {
    const value: unknown = JSON.parse(storage.getItem(key(scope)) ?? 'null');
    if (!value || typeof value !== 'object') return { collapsed: [] };
    const { collapsed, defaultTitle, hiddenOpen } = value as { collapsed?: unknown; defaultTitle?: unknown; hiddenOpen?: unknown };
    return { collapsed: Array.isArray(collapsed) ? collapsed.filter((id): id is string => typeof id === 'string').slice(0, LIMIT) : [],
      ...(typeof defaultTitle === 'string' && defaultTitle.trim() ? { defaultTitle: defaultTitle.trim().slice(0, 256) } : {}), ...(hiddenOpen === true ? { hiddenOpen: true as const } : {}) };
  } catch { return { collapsed: [] }; }
}

export function writeRosterDevice(storage: Pick<Storage, 'setItem'>, scope: string, device: RosterDevice): void {
  try { storage.setItem(key(scope), JSON.stringify({ collapsed: device.collapsed.slice(-LIMIT), ...(device.defaultTitle ? { defaultTitle: device.defaultTitle } : {}), ...(device.hiddenOpen ? { hiddenOpen: true } : {}) })); }
  catch { /* The groups open again after a reload. */ }
}

/** The collapsed set with a group toggled; `groupId` is the stored id, or `default` for the default group. */
export function toggled(device: RosterDevice, groupId: string): RosterDevice {
  const collapsed = device.collapsed.includes(groupId) ? device.collapsed.filter(id => id !== groupId) : [...device.collapsed, groupId];
  return { ...device, collapsed };
}

/** The device's roster choices as state: every change is written at once. */
export function useRosterDevice(scope: string) {
  const [device, setDevice] = useState(() => readRosterDevice(localStorage, scope));
  const change = useCallback((next: (device: RosterDevice) => RosterDevice) => setDevice(current => {
    const value = next(current); writeRosterDevice(localStorage, scope, value); return value;
  }), [scope]);
  return { device, toggleHidden: () => change(current => { const { hiddenOpen, ...rest } = current; return hiddenOpen ? rest : { ...rest, hiddenOpen: true }; }),
    toggle: (groupId: string) => change(current => toggled(current, groupId)),
    setDefaultTitle: (title: string) => change(current => { const { defaultTitle: _was, ...rest } = current; return title.trim() ? { ...rest, defaultTitle: title.trim().slice(0, 256) } : rest; }) };
}
