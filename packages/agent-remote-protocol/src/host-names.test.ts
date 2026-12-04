import { describe, expect, it } from 'vitest';
import { disambiguateHostNames, effectiveHostName, HOST_NAME_LIMIT, normalizeHostName } from './host-names.js';

describe('the name a person gives a Host', () => {
  it('trims it, drops control characters and collapses inner whitespace runs to one space', () => {
    expect(normalizeHostName('  Main \u0007 Mac\n\n mini ')).toBe('Main Mac mini');
  });
  it('refuses a name that is empty after cleaning', () => {
    expect(normalizeHostName('   \u0000 ')).toBeUndefined();
    expect(normalizeHostName('')).toBeUndefined();
  });
  it('refuses a name that is not text or is longer than the limit', () => {
    expect(normalizeHostName(7)).toBeUndefined();
    expect(normalizeHostName('x'.repeat(HOST_NAME_LIMIT))).toBe('x'.repeat(HOST_NAME_LIMIT));
    expect(normalizeHostName('x'.repeat(HOST_NAME_LIMIT + 1))).toBeUndefined();
  });
});

describe('which name a Host shows', () => {
  it('shows the name the person set, and otherwise the name the machine reported', () => {
    expect(effectiveHostName({ name: 'CPC-1', customName: 'Office PC' })).toBe('Office PC');
    expect(effectiveHostName({ name: 'CPC-1' })).toBe('CPC-1');
    expect(effectiveHostName({ name: 'CPC-1', customName: undefined })).toBe('CPC-1');
  });
});

describe('telling Hosts with the same name apart', () => {
  const hosts = [
    { id: 'aaaaaaaa-0000-4000-8000-00000000a1b2', name: 'CPC-xanzh-FIB1W' },
    { id: 'bbbbbbbb-0000-4000-8000-00000000c3d4', name: 'CPC-xanzh-FIB1W' },
    { id: 'cccccccc-0000-4000-8000-00000000e5f6', name: 'Mac mini' },
  ];
  it('adds the last 4 characters of the id to every Host of a colliding name, and to no other', () => {
    expect(disambiguateHostNames(hosts)).toEqual(new Map([
      [hosts[0]!.id, 'CPC-xanzh-FIB1W · a1b2'],
      [hosts[1]!.id, 'CPC-xanzh-FIB1W · c3d4'],
      [hosts[2]!.id, 'Mac mini'],
    ]));
  });
  it('compares names without regard to case and surrounding space', () => {
    const labels = disambiguateHostNames([{ id: 'x-0001', name: 'Mac' }, { id: 'y-0002', name: ' mac ' }]);
    expect([...labels.values()]).toEqual(['Mac · 0001', 'mac · 0002']);
  });
  it('leaves a lone Host alone, even after another Host is renamed away from its name', () => {
    expect(disambiguateHostNames([{ id: 'a-1111', name: 'A' }, { id: 'b-2222', name: 'B' }]).get('a-1111')).toBe('A');
  });
});
