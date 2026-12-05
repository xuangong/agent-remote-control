import { act, useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { HostStatus } from '@orchardworks/agent-remote-protocol';
import { render } from '../../test/setup.js';
import { HostOverview } from './HostOverview.js';
import { formatBytes } from './host-figures.js';
import { readHostReport } from './host-report.js';
import type { HostPairingService, RemoteHost } from '../../kernel/remote-host.js';

const GiB = 2 ** 30;
const status: HostStatus = {
  sampledAt: 1, sessions: { running: 2, waiting: 1, idle: 3, failed: 0 }, cpu: { cores: 12, usage: 0.38 },
  memory: { total: 24 * GiB, used: Math.round(14.2 * GiB) },
  disks: [{ kind: 'home', path: '/Users/xian', total: 460 * GiB, used: 442 * GiB }, { kind: 'workspace', path: '/Volumes/Projects', total: 1907 * GiB, used: 432 * GiB }],
};
const processes: NonNullable<HostStatus['processes']> = [
  { kind: 'session', label: 'claude', providerId: 'claude', cpu: 0.65, memory: Math.round(1.5 * GiB) }, { kind: 'server', label: 'opencode', cpu: 0.02, memory: 70 * 2 ** 20 },
  { kind: 'controller', label: 'controller', cpu: 0.01, memory: 20 * 2 ** 20 }, { kind: 'daemon', label: 'codex', cpu: 0, memory: 10 * 2 ** 20 },
  { kind: 'session', label: 'zsh', cpu: 0, memory: 9 * 2 ** 20 }, { kind: 'session', label: 'sixth', cpu: 0, memory: 2 ** 20 },
];
const environment = { detectedAt: 1, os: { platform: 'darwin', name: 'macOS', arch: 'arm64', release: '25.0.0' }, wsl: false, container: false,
  shell: { source: 'account' as const }, shells: [], browsers: [], vscode: { status: 'found' as const } };
const homelab: RemoteHost = { id: 'homelab', name: 'homelab', online: true, hostStatus: true, sessionControl: true, environment, access: 'owner',
  controller: { version: '0.2.80', revision: 'a'.repeat(40), platform: 'darwin', arch: 'arm64', nodeMajor: 22, remoteUpdate: true } };
const outdated: RemoteHost = { id: 'windows', name: 'Windows test', online: true, sessionControl: true, access: 'owner' };
const offline: RemoteHost = { id: 'ci', name: 'linux-ci', online: false, hostStatus: true, access: 'owner' };
const shared: RemoteHost = { id: 'shared', name: 'Shared server', online: true, hostStatus: true, sessionControl: true, access: 'shared' };
const invitation = { key: 'pairing-key', expiresAt: '2099-01-01T00:00:00.000Z', serverUrl: 'https://relay.example' };

const service = (hostStatus: NonNullable<HostPairingService['hostStatus']>): HostPairingService => ({ hosts: async () => ({ hosts: [] }), pair: async () => invitation, hostStatus });
const card = (container: HTMLElement, id: string) => container.querySelector<HTMLElement>(`[data-host-id="${id}"]`)!;

afterEach(() => { vi.useRealTimers(); localStorage.clear(); });

it('formats sizes in binary units as the operating system tools show them', () => {
  expect(formatBytes(14.2 * GiB)).toBe('14.2 GB');
  expect(formatBytes(1907 * GiB)).toBe('1.9 TB');
  expect(formatBytes(512 * 2 ** 20)).toBe('0.5 GB');
});

it('shows each Host as one line of status: its system, its Controller and its sessions, and no machine figures', async () => {
  const container = await render(<HostOverview hosts={[homelab]} service={service(async () => ({ ...status, processes }))} visible onOpenHost={() => {}} />);
  await act(async () => {});
  const homelabCard = card(container, 'homelab');
  expect(homelabCard.textContent).toContain('macOS 26 · arm64');
  const sessions = homelabCard.querySelector('.lab-host-sessions')!;
  expect(sessions.textContent).toBe('6 sessions 2 working · 1 needs you · 3 idle');
  expect(sessions.querySelector('strong')?.textContent).toBe('6');
  expect(sessions.querySelector('em')?.textContent).toBe('1 needs you');
  // CPU, memory, disks and processes live on the computer's own page.
  expect(homelabCard.querySelector('[role="meter"]')).toBeNull();
  expect(homelabCard.querySelector('.lab-host-processes')).toBeNull();
});

it('records each status it reads on this device, so the computer\'s page can show it while offline', async () => {
  await render(<HostOverview hosts={[homelab]} service={service(async () => status)} visible onOpenHost={() => {}} />);
  await act(async () => {});
  expect(readHostReport('homelab').status).toEqual(status);
});

it('marks a Controller that cannot open sessions as update required, with the manual steps, and tells a recipient to ask the owner', async () => {
  const outdated: RemoteHost = { id: 'old', name: 'old-mac', online: true, hostStatus: true, access: 'owner', controller: { version: '0.2.80', revision: 'a'.repeat(40), platform: 'darwin', arch: 'arm64', nodeMajor: 22, remoteUpdate: true } };
  const outdatedShared: RemoteHost = { id: 'old-shared', name: 'Shared old', online: true, hostStatus: true, access: 'shared' };
  const opened: string[] = [];
  const container = await render(<HostOverview hosts={[homelab, outdated, outdatedShared]} service={service(async () => status)} visible onOpenHost={id => opened.push(id)} />);
  await act(async () => {});
  expect(card(container, 'homelab').querySelector('[data-update-required]')).toBeNull();
  const owned = card(container, 'old').querySelector<HTMLElement>('[data-update-required]')!;
  expect(owned.textContent).toContain('Update required: this Controller cannot send or open sessions from here until it is updated.');
  expect(owned.textContent).toContain('agent-remote-controller update --check');
  await act(async () => { owned.querySelector('button')!.click(); });
  expect(opened).toEqual(['old']);
  const recipient = card(container, 'old-shared').querySelector<HTMLElement>('[data-update-required]')!;
  expect(recipient.textContent).toContain('the owner must update this Controller');
  expect(recipient.querySelector('button')).toBeNull();
});

it('asks for a Controller update, marks offline Hosts and shows shared Hosts as session counts only', async () => {
  const hostStatus = vi.fn(async (id: string) => id === 'shared' ? { sampledAt: 1, sessions: { running: 1, waiting: 0, idle: 0, failed: 0 } } : status);
  const opened: string[] = [];
  const container = await render(<HostOverview hosts={[outdated, offline, shared]} service={service(hostStatus)} visible onOpenHost={id => opened.push(id)} />);
  await act(async () => {});
  expect(hostStatus.mock.calls.map(([id]) => id)).toEqual(['shared']);
  expect(card(container, 'windows').textContent).toContain('Update the Controller to see CPU, memory and disks.');
  await act(async () => card(container, 'windows').querySelector<HTMLButtonElement>('.lab-host-update')!.click());
  expect(opened).toEqual(['windows']);
  expect(card(container, 'ci').textContent).toContain('Offline');
  expect(card(container, 'shared').querySelector('.lab-host-sessions')?.textContent).toBe('1 session 1 working');
  expect(card(container, 'shared').textContent).toContain('Shared with you: sessions only.');
  expect(card(container, 'shared').querySelector('[role="meter"]')).toBeNull();
});

it('refreshes every five seconds only while visible and keeps the last figures when a read fails', async () => {
  vi.useFakeTimers();
  let fail = false;
  const hostStatus = vi.fn(async () => { if (fail) throw new Error('Host disconnected'); return status; });
  let setVisible!: (visible: boolean) => void;
  function Page() {
    const [visible, set] = useState(true);
    setVisible = set;
    return <HostOverview hosts={[homelab]} service={service(hostStatus)} visible={visible} onOpenHost={() => {}} />;
  }
  const container = await render(<Page />);
  await act(async () => {});
  expect(hostStatus).toHaveBeenCalledTimes(1);
  fail = true;
  await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
  expect(hostStatus).toHaveBeenCalledTimes(2);
  expect(card(container, 'homelab').textContent).toContain('2 working');
  expect(card(container, 'homelab').querySelector('[role="status"]')?.textContent).toContain('Host disconnected');
  await act(async () => setVisible(false));
  await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
  expect(hostStatus).toHaveBeenCalledTimes(2);
});

it('opens a Host from its card', async () => {
  const opened: string[] = [];
  const container = await render(<HostOverview hosts={[homelab]} service={service(async () => status)} visible onOpenHost={id => opened.push(id)} />);
  await act(async () => card(container, 'homelab').querySelector<HTMLButtonElement>('.lab-host-open')!.click());
  expect(opened).toEqual(['homelab']);
});

it('pairs a new computer from the head of the list', async () => {
  const container = await render(<HostOverview hosts={[homelab]} service={service(async () => status)} visible onOpenHost={() => {}} lead={<p className="lab-host-lead">1 computer online</p>} />);
  const pair = container.querySelector<HTMLButtonElement>('.lab-host-overview-head button.lab-host-pair')!;
  expect(pair.textContent).toBe('Pair a computer');
  expect(container.querySelector('.lab-host-overview-head .lab-host-lead')?.textContent).toBe('1 computer online');
  expect(container.querySelector('.lab-pairing-details')).toBeNull();
  await act(async () => pair.click());
  expect(pair.getAttribute('aria-expanded')).toBe('true');
  expect(container.querySelector('.lab-pairing-details')).not.toBeNull();
});

it('stacks the cards in one column on a phone', async () => {
  const container = await render(<HostOverview hosts={[homelab]} service={service(async () => status)} visible compact onOpenHost={() => {}} />);
  expect(container.querySelector<HTMLElement>('.lab-host-grid')?.dataset.compact).toBe('true');
});

it('offers pairing when no Host is paired yet', async () => {
  const container = await render(<HostOverview hosts={[]} service={service(async () => status)} visible onOpenHost={() => {}} />);
  expect(container.querySelector('.orchard-empty-title')?.textContent).toBe('No Hosts paired yet. Pair a Host to see it here.');
  expect(container.querySelector('button.lab-host-pair')).not.toBeNull();
});

it('tells two computers with the same name apart by the end of their ids, and a computer with a name of its own by that name alone', async () => {
  const twins = [{ id: 'aaaa-1111', name: 'CPC-xanzh-FIB1W', online: true }, { id: 'bbbb-2222', name: 'CPC-xanzh-FIB1W', online: true }, { id: 'cccc-3333', name: 'Main Mac', machineName: 'homelab', nameSet: true as const, online: true }] as RemoteHost[];
  const container = await render(<HostOverview hosts={twins} service={{ hosts: async () => ({ hosts: twins }), pair: async () => { throw new Error('unused'); } }} visible onOpenHost={() => undefined} />);
  expect([...container.querySelectorAll('.lab-host-card .lab-host-open')].map(row => row.querySelector('strong, [class*="title"]')?.textContent ?? row.textContent))
    .toEqual(expect.arrayContaining([expect.stringContaining('CPC-xanzh-FIB1W · 1111'), expect.stringContaining('CPC-xanzh-FIB1W · 2222'), expect.stringContaining('Main Mac')]));
});

it('marks a computer that lost its connection a moment ago as reconnecting, and an offline one as offline', async () => {
  const reconnecting: RemoteHost = { ...offline, id: 'ci2', name: 'linux-ci-2', reconnecting: true };
  const container = await render(<HostOverview hosts={[offline, reconnecting]} service={service(vi.fn(async () => status))} visible onOpenHost={() => {}} />);
  await act(async () => {});
  expect(card(container, 'ci2').textContent).toContain('Reconnecting…');
  expect(card(container, 'ci2').textContent).not.toContain('Offline');
  expect(card(container, 'ci2').getAttribute('data-reconnecting')).toBe('true');
  expect(card(container, 'ci').textContent).toContain('Offline');
  expect(card(container, 'ci').hasAttribute('data-reconnecting')).toBe(false);
});
