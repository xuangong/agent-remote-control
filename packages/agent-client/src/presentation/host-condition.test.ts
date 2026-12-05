import { expect, test } from 'vitest';
import { hostCondition, uninstalledDate } from './host-condition.js';

const DAY = Date.UTC(2026, 10, 28, 12, 0, 0);

test('an online Host is online, an offline one offline, and an uninstalled one uninstalled with its time, whatever online says', () => {
  expect(hostCondition({ online: true })).toEqual({ state: 'online' });
  expect(hostCondition({ online: false })).toEqual({ state: 'offline' });
  expect(hostCondition({ online: false, uninstalled: true, uninstalledAt: DAY })).toEqual({ state: 'uninstalled', uninstalledAt: DAY });
  expect(hostCondition({ online: true, uninstalled: true, uninstalledAt: DAY })).toEqual({ state: 'uninstalled', uninstalledAt: DAY });
});

test('a Host that lost its connection a moment ago is reconnecting, never when online, and uninstalled outranks it', () => {
  expect(hostCondition({ online: false, reconnecting: true })).toEqual({ state: 'reconnecting' });
  expect(hostCondition({ online: true, reconnecting: true })).toEqual({ state: 'online' });
  expect(hostCondition({ online: false, reconnecting: true, uninstalled: true })).toEqual({ state: 'uninstalled' });
});

test('a Host with uninstalledAt alone is uninstalled, and a bare uninstalled flag still is, without a date', () => {
  expect(hostCondition({ online: false, uninstalledAt: DAY }).state).toBe('uninstalled');
  expect(hostCondition({ online: false, uninstalled: true })).toEqual({ state: 'uninstalled' });
});

test('says the date in the page language and zone', () => {
  expect(uninstalledDate(DAY, 'en', 'UTC')).toBe('Nov 28, 2026');
  expect(uninstalledDate(DAY, 'zh', 'UTC')).toBe('2026年11月28日');
});
