import { describe, expect, it } from 'vitest';
import { SETTINGS_GROUP_IDS } from '../../kernel/destinations.js';
import { computerTabs, settingsGroups, type SettingsFacts, type SettingsItemId } from './settings-groups.js';

const everyFacts: SettingsFacts[] = [false, true].flatMap(account => [false, true].map(notificationsAvailable => ({ account, notificationsAvailable })));

describe('the Settings groups', () => {
  it.each([
    [{ account: true, notificationsAvailable: true }, {
      general: ['theme', 'language', 'motion', 'defaultView', 'mobileDisplay'], assistants: ['processMode', 'notifications', 'push', 'letters', 'style', 'about', 'skills', 'unattended', 'audit'],
      computers: ['computers', 'pairing'], privacy: ['cache'], advanced: ['layoutDiagnostics', 'trace', 'inspector'],
      account: ['account', 'security', 'signOut', 'versions'] }],
    [{ account: false, notificationsAvailable: false }, {
      general: ['theme', 'language', 'motion', 'defaultView', 'mobileDisplay'], assistants: ['processMode', 'push', 'letters', 'style', 'about', 'skills', 'unattended', 'audit'],
      computers: ['computers', 'pairing'], privacy: ['cache'], advanced: ['layoutDiagnostics', 'trace', 'inspector'], account: ['versions'] }],
  ] as const)('%j', (facts, groups) => {
    expect(Object.fromEntries(settingsGroups(facts).map(group => [group.id, group.items]))).toEqual(groups);
  });

  it('keeps the six groups in order, whatever the reader may do', () => {
    for (const facts of everyFacts) expect(settingsGroups(facts).map(group => group.id)).toEqual(SETTINGS_GROUP_IDS);
  });

  it('gives every setting exactly one home', () => {
    const homes = new Map<SettingsItemId, Set<string>>();
    for (const facts of everyFacts) for (const group of settingsGroups(facts)) for (const item of group.items) {
      homes.set(item, (homes.get(item) ?? new Set()).add(group.id));
      expect(group.items.filter(other => other === item), item).toHaveLength(1);
    }
    for (const [item, groups] of homes) expect([...groups], item).toHaveLength(1);
  });

  it('gives a computer four tabs, each setting exactly one home on them, and shows its owner what only an owner changes', () => {
    expect(computerTabs({ owned: true })).toEqual([
      { tab: 'overview', items: ['status', 'openStats', 'environment'] },
      { tab: 'agents', items: ['agents', 'smartReading', 'warmSessions'] },
      { tab: 'connections', items: ['vscodeTunnel', 'previews', 'hostSecurity'] },
      { tab: 'maintenance', items: ['controllerUpdates', 'codexDaemon', 'incidents', 'revoke'] },
    ]);
    expect(computerTabs({ owned: false })).toEqual([
      { tab: 'overview', items: ['status', 'environment'] },
      { tab: 'agents', items: ['agents'] },
      { tab: 'connections', items: ['vscodeTunnel', 'previews'] },
    ]);
    const items = computerTabs({ owned: true }).flatMap(entry => entry.items);
    expect(new Set(items).size).toBe(items.length);
  });
});
