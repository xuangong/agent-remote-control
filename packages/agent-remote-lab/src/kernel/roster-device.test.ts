import { describe, expect, it } from 'vitest';
import { readRosterDevice, toggled, writeRosterDevice } from './roster-device.js';

const memory = () => { const values = new Map<string, string>(); return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } }; };

describe('what the sidebar keeps on this device', () => {
  it('reads nothing as no collapsed group, and keeps each Relay\'s choices apart', () => {
    const storage = memory();
    expect(readRosterDevice(storage, 'a')).toEqual({ collapsed: [] });
    writeRosterDevice(storage, 'a', { collapsed: ['g1'], defaultTitle: 'Loose' });
    expect(readRosterDevice(storage, 'a')).toEqual({ collapsed: ['g1'], defaultTitle: 'Loose' });
    expect(readRosterDevice(storage, 'b')).toEqual({ collapsed: [] });
  });
  it('toggles a group in and out of the collapsed set', () => {
    const once = toggled({ collapsed: ['g1'] }, 'g2');
    expect(once.collapsed).toEqual(['g1', 'g2']);
    expect(toggled(once, 'g1').collapsed).toEqual(['g2']);
  });
  it('keeps whether the Hidden section is open, closed unless it was opened, apart for each Relay', () => {
    const storage = memory();
    expect(readRosterDevice(storage, 'a').hiddenOpen).toBeUndefined();
    writeRosterDevice(storage, 'a', { collapsed: [], hiddenOpen: true });
    expect(readRosterDevice(storage, 'a')).toEqual({ collapsed: [], hiddenOpen: true });
    expect(readRosterDevice(storage, 'b').hiddenOpen).toBeUndefined();
    writeRosterDevice(storage, 'a', { collapsed: [], hiddenOpen: false });
    expect(readRosterDevice(storage, 'a')).toEqual({ collapsed: [] });
    expect(readRosterDevice({ getItem: () => '{"collapsed":[],"hiddenOpen":"yes"}' }, 'a').hiddenOpen).toBeUndefined();
  });
  it('ignores a stored value of the wrong shape', () => {
    for (const raw of ['{', '5', '{"collapsed":"x"}', '{"collapsed":[1,"g"],"defaultTitle":3}']) {
      expect(readRosterDevice({ getItem: () => raw }, 'a').defaultTitle).toBeUndefined();
    }
    expect(readRosterDevice({ getItem: () => '{"collapsed":[1,"g"]}' }, 'a')).toEqual({ collapsed: ['g'] });
  });
  it('survives a storage that refuses to write', () => {
    expect(() => writeRosterDevice({ setItem() { throw new Error('full'); } }, 'a', { collapsed: ['g'] })).not.toThrow();
  });
});
