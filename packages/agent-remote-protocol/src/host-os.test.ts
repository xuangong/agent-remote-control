import { describe, expect, it } from 'vitest';
import type { HostEnvironment } from './host-environment.js';
import { hostOsLabel, hostOsOf, isHostOsFamily } from './host-os.js';

const environment = (os: Partial<HostEnvironment['os']>, rest: Partial<HostEnvironment> = {}): HostEnvironment => ({
  detectedAt: 1, os: { platform: 'linux', name: 'Linux', arch: 'x64', release: '6.8.0', ...os }, wsl: false, container: false,
  shell: { source: 'unknown' }, shells: [], browsers: [], vscode: { status: 'unknown' }, ...rest,
});

describe('which operating system a Host runs', () => {
  it('names the family, the readable version and the architecture of a Mac, with the Darwin release turned into the macOS version', () => {
    expect(hostOsOf(environment({ platform: 'darwin', name: 'macOS', arch: 'arm64', release: '25.2.0' }))).toEqual({ family: 'macos', name: 'macOS', version: '26', arch: 'arm64' });
    expect(hostOsOf(environment({ platform: 'darwin', name: 'macOS', arch: 'x64', release: '24.1.0' }))).toMatchObject({ family: 'macos', version: '15' });
  });
  it('tells Windows 11 from Windows 10 by the build number', () => {
    expect(hostOsOf(environment({ platform: 'win32', name: 'Windows', release: '10.0.26100' }))).toMatchObject({ family: 'windows', version: '11' });
    expect(hostOsOf(environment({ platform: 'win32', name: 'Windows', release: '10.0.19045' }))).toMatchObject({ family: 'windows', version: '10' });
  });
  it('keeps the distribution name of Linux and marks WSL', () => {
    expect(hostOsOf(environment({ name: 'Ubuntu' }, { wsl: true }))).toEqual({ family: 'linux', name: 'Ubuntu', arch: 'x64', wsl: true });
  });
  it('says nothing for a Host that reported no environment or a system it does not know', () => {
    expect(hostOsOf(undefined)).toBeUndefined();
    expect(hostOsOf(environment({ platform: 'freebsd', name: 'FreeBSD' }))).toBeUndefined();
  });
});

describe('the words that mark an operating system', () => {
  it('shows the name and version, and WSL in brackets', () => {
    expect(hostOsLabel({ family: 'macos', name: 'macOS', version: '26', arch: 'arm64' })).toBe('macOS 26');
    expect(hostOsLabel({ family: 'linux', name: 'Ubuntu', arch: 'x64', wsl: true })).toBe('Ubuntu (WSL)');
    expect(hostOsLabel({ family: 'windows', name: 'Windows', version: '11', arch: 'x64' })).toBe('Windows 11');
  });
  it('knows the three families', () => {
    expect(['macos', 'linux', 'windows', 'bsd'].map(isHostOsFamily)).toEqual([true, true, true, false]);
  });
});
