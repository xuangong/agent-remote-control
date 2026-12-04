import { describe, expect, it } from 'vitest';
import { hostLabels, hostLoadOf, hostSystemParts, hostWithOs } from './host-display.js';
import type { RemoteHost } from './remote-host.js';

const environment = (platform: string, name: string, release: string, wsl = false) => ({ detectedAt: 1, os: { platform, name, arch: 'arm64', release }, wsl, container: false, shell: { source: 'unknown' as const }, shells: [], browsers: [], vscode: { status: 'unknown' as const } });
const host = (id: string, name: string, extra: Partial<RemoteHost> = {}): RemoteHost => ({ id, name, online: true, ...extra });

describe('the label of each computer in a list', () => {
  it('is the name, with the last four characters of the id only where two names are equal', () => {
    const labels = hostLabels([host('aaaa-1111', 'CPC-xanzh-FIB1W'), host('bbbb-2222', 'CPC-xanzh-FIB1W'), host('cccc-3333', 'Mac mini')]);
    expect([...labels.values()]).toEqual(['CPC-xanzh-FIB1W · 1111', 'CPC-xanzh-FIB1W · 2222', 'Mac mini']);
  });
});

describe('a computer with its system', () => {
  it('writes the label and the system mark of a Mac and of a Linux under WSL', () => {
    expect(hostWithOs('Mac mini', host('a', 'x', { environment: environment('darwin', 'macOS', '25.2.0') }))).toBe('Mac mini · macOS 26');
    expect(hostWithOs('office-wsl2', host('b', 'x', { environment: environment('linux', 'Ubuntu', '6.6.0', true) }))).toBe('office-wsl2 · Ubuntu (WSL)');
  });
  it('is the label alone when the Host reported no system', () => {
    expect(hostWithOs('Old', host('c', 'x'))).toBe('Old');
  });
});

describe('the system line of a list row', () => {
  it('says the readable system and the architecture, or the Controller\'s platform when no environment came', () => {
    expect(hostSystemParts(host('a', 'x', { environment: environment('darwin', 'macOS', '25.2.0') }))).toEqual(['macOS 26', 'arm64']);
    expect(hostSystemParts(host('b', 'x', { controller: { version: '0.1.0', revision: 'a'.repeat(40), platform: 'linux', arch: 'x64', nodeMajor: 22, remoteUpdate: true } }))).toEqual(['Linux', 'x64']);
    expect(hostSystemParts(host('d', 'x', { controller: { version: '0.1.0', revision: 'a'.repeat(40), platform: 'darwin', arch: 'arm64', nodeMajor: 22, remoteUpdate: true } }))).toEqual(['macOS', 'arm64']);
    expect(hostSystemParts(host('e', 'x', { controller: { version: '0.1.0', revision: 'a'.repeat(40), platform: 'freebsd', arch: 'x64', nodeMajor: 22, remoteUpdate: true } }))).toEqual(['x64']);
    expect(hostSystemParts(host('c', 'x'))).toEqual([]);
  });
});

describe('the load mark of a computer', () => {
  it('maps the reported figures to one word and none when there are none', () => {
    expect(hostLoadOf({ memory: { used: 40, total: 100 }, cpu: { usage: 0.2 } })).toBe('idle');
    expect(hostLoadOf({ memory: { used: 80, total: 100 }, cpu: { usage: 0.2 } })).toBe('busy');
    expect(hostLoadOf({ memory: { used: 40, total: 100 }, cpu: { usage: 0.9 } })).toBe('overloaded');
    expect(hostLoadOf(undefined)).toBeUndefined();
    expect(hostLoadOf({})).toBeUndefined();
  });
  it('is written after the system', () => {
    expect(hostWithOs('Mac mini', host('a', 'x', { environment: environment('darwin', 'macOS', '25.2.0') }), 'busy')).toBe('Mac mini · macOS 26 · busy');
    expect(hostWithOs('Old', host('c', 'x'), 'idle')).toBe('Old · idle');
  });
});
