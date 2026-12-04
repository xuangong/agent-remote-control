import { expect, it } from 'vitest';
import { CliError } from './command-output.js';
import { hostRequest, runHostRequest, type HostAccess } from './host-command.js';

const env = (platform: string, name: string, release: string, wsl = false) => ({ detectedAt: 1, os: { platform, name, arch: 'arm64', release }, wsl, container: false, shell: { source: 'unknown' }, shells: [], browsers: [], vscode: { status: 'unknown' } });
const relayHosts = [
  { id: 'a', name: 'Main Mac', machineName: 'homelab', nameSet: true, online: true, access: 'owner', controller: { version: '0.3.29' }, providers: [{ providerId: 'claude', displayName: 'Claude Code' }, { providerId: 'codex', displayName: 'Codex' }], environment: env('darwin', 'macOS', '25.2.0') },
  { id: 'b', name: 'office-wsl2', online: false, providers: [{ providerId: 'claude', displayName: 'Claude Code' }], environment: env('linux', 'Ubuntu', '6.6.0-microsoft-standard', true) },
  { id: 'c', name: 'Old', online: true, providers: [] },
];
const access = (hosts: unknown[] = relayHosts): HostAccess => ({ id: async () => 'a', host: async () => ({ status: 404, data: {} }), describe: async () => ({}),
  relay: async (method, path) => method === 'GET' && path === '/v1/remote/hosts' ? { status: 200, data: { hosts } } : { status: 404, data: {} } });

it('parses host list with a system filter or the full records, and refuses another system', () => {
  expect(hostRequest(['list'])).toEqual({ command: 'list' });
  expect(hostRequest(['list', '--os', 'macos'])).toEqual({ command: 'list', os: 'macos' });
  expect(hostRequest(['list', '--full'])).toEqual({ command: 'list', full: true });
  expect(() => hostRequest(['list', '--os', 'bsd'])).toThrow(CliError);
});

it('prints one compact row per Host: name, system, architecture, online, Controller version and providers', async () => {
  const { result } = await runHostRequest({ command: 'list' }, access()) as { result: { hosts: unknown[] } };
  expect(result.hosts).toEqual([
    { id: 'a', name: 'Main Mac', machineName: 'homelab', online: true, os: { family: 'macos', name: 'macOS', version: '26', arch: 'arm64' }, controller: '0.3.29', providers: ['claude', 'codex'] },
    { id: 'b', name: 'office-wsl2', online: false, os: { family: 'linux', name: 'Ubuntu', arch: 'arm64', wsl: true }, providers: ['claude'] },
    { id: 'c', name: 'Old', online: true, providers: [] },
  ]);
});

it('lists only the Hosts of a system with --os, and the unabridged records with --full', async () => {
  expect(((await runHostRequest({ command: 'list', os: 'linux' }, access())) as any).result.hosts.map((host: { id: string }) => host.id)).toEqual(['b']);
  const full = (await runHostRequest({ command: 'list', full: true }, access())) as any;
  expect(full.result.hosts).toHaveLength(3);
  expect(full.result.hosts[0].environment).toBeDefined();
});
