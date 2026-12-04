import { describe, expect, it } from 'vitest';
import { hostLabels, hostWithOs } from './host-display.js';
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
