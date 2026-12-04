import { act, useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { HostStatus } from '@orchardworks/agent-remote-protocol';
import { HttpPreviewClient } from '@orchardworks/agent-client';
import { LocaleContext } from '@orchardworks/agent-client-web/react';
import { render } from '../../test/setup.js';
import type { ComputerTab } from '../../kernel/destinations.js';
import type { RemoteHost } from '../../kernel/remote-host.js';
import { saveHostProviders, saveHostStatus } from '../computers/host-report.js';
import { formatUptime } from '../computers/HostEnvironmentCard.js';
import { incidentFixture } from '../computers/incident-fixtures.js';
import type { ComputerServices } from './computer-services.js';
import { HostPage } from './HostPage.js';

const GiB = 2 ** 30;
const sampledAt = Date.UTC(2026, 10, 30, 10, 0, 0);
const status: HostStatus = {
  sampledAt, uptime: 2 * 86_400 + 3 * 3_600, controllerStartedAt: Date.UTC(2026, 10, 29, 8, 0, 0),
  sessions: { running: 2, waiting: 1, idle: 3, failed: 0 }, cpu: { cores: 12, usage: 0.38 },
  memory: { total: 24 * GiB, used: Math.round(14.2 * GiB) },
  disks: [{ kind: 'home', path: '/Users/xian', total: 460 * GiB, used: 442 * GiB }, { kind: 'workspace', path: '/Volumes/Projects', total: 1907 * GiB, used: 432 * GiB }],
  processes: [{ kind: 'session', label: 'claude', providerId: 'claude', cpu: 0.65, memory: Math.round(1.5 * GiB) }, { kind: 'controller', label: 'controller', cpu: 0.01, memory: 20 * 2 ** 20 }],
};
const environment = { detectedAt: 1, os: { platform: 'darwin', name: 'macOS', arch: 'arm64', release: '25.0.0', version: 'Darwin Kernel 25.0.0' }, cpuModel: 'Apple M4 Pro', node: 'v22.12.0',
  wsl: false, container: false, shell: { name: 'zsh', source: 'account' as const }, shells: [], browsers: [], vscode: { status: 'found' as const } };
const owned: RemoteHost = { id: 'studio', name: 'Studio Mac', online: true, managed: true, hostStatus: true, sessionControl: true, credentialRotation: true, access: 'owner', environment,
  providers: [{ providerId: 'codex', displayName: 'Codex' }], controller: { version: '0.3.0', platform: 'darwin', arch: 'arm64', nodeMajor: 22 } as RemoteHost['controller'] };
const shared: RemoteHost = { id: 'shared', name: 'Shared Studio', online: true, managed: true, hostStatus: true, sessionControl: true, access: 'shared', providers: [{ providerId: 'codex', displayName: 'Codex' }] };
const services = (hosts: RemoteHost[], extra: Partial<ComputerServices['service']> = {}): ComputerServices => ({
  hosts, loaded: true, previewClient: new HttpPreviewClient('http://localhost/'),
  tunnelService: { status: async () => { throw new Error('unused'); }, start: async () => { throw new Error('unused'); }, stop: async () => { throw new Error('unused'); } },
  service: { hosts: async () => ({ hosts }), pair: async () => { throw new Error('unused'); }, hostStatus: async () => status, ...extra }, openPreviewSource: () => undefined, onRevoked: () => undefined });
const tabs = (container: HTMLElement) => [...container.querySelectorAll<HTMLButtonElement>('.lab-host-tabs button')];
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

function Page({ host, initial = 'overview', setup = services([host]), onTab }: { host: RemoteHost; initial?: ComputerTab; setup?: ComputerServices; onTab?: (tab: ComputerTab) => void }) {
  const [tab, setTab] = useState(initial);
  return <HostPage host={host} services={setup} visible tab={tab} onTab={next => { onTab?.(next); setTab(next); }} onBack={() => undefined} />;
}

afterEach(() => localStorage.clear());

it('shows an owner four tabs and a recipient three, under the computer\'s name, state and Controller version', async () => {
  const container = await render(<Page host={owned} />);
  expect(container.querySelector('.lab-host-page-head h2')?.textContent).toBe('Studio Mac');
  expect(container.querySelector('.lab-host-page-head p')?.textContent).toContain('Online · macOS 26 · arm64 · Controller 0.3.0');
  expect(tabs(container).map(button => button.textContent)).toEqual(['Overview', 'Coding agents', 'Connections', 'Maintenance']);
  expect(tabs(container).filter(button => button.getAttribute('aria-pressed') === 'true').map(button => button.textContent)).toEqual(['Overview']);
  const recipient = await render(<Page host={shared} />);
  expect(tabs(recipient).map(button => button.textContent)).toEqual(['Overview', 'Coding agents', 'Connections']);
});

it('reports a chosen tab and shows only that tab\'s settings', async () => {
  const picked: ComputerTab[] = [];
  const container = await render(<Page host={owned} onTab={tab => picked.push(tab)} />);
  expect(container.textContent).not.toContain('Disconnect');
  await act(async () => tabs(container)[3]!.click());
  expect(picked).toEqual(['maintenance']);
  expect(container.textContent).toContain('Controller updates');
  expect(container.textContent).toContain('Disconnect');
  expect(container.querySelector('[role="meter"]')).toBeNull();
});

it('shows on Overview the sessions, a card with a meter and its sample time for CPU, memory and each disk, the heaviest processes and the runtime environment', async () => {
  const container = await render(<Page host={owned} />);
  await settle();
  expect(container.querySelector('.lab-host-sessions')?.textContent).toBe('6 sessions 2 working · 1 needs you · 3 idle');
  const meters = [...container.querySelectorAll<HTMLElement>('.lab-host-resource')];
  expect(meters.map(card => card.querySelector('[role="meter"]')?.getAttribute('aria-label'))).toEqual(['CPU', 'Memory', 'Home disk', 'Projects disk']);
  for (const card of meters) expect(card.textContent).toMatch(/Sampled .*2026/);
  expect(meters[0]!.textContent).toContain('38% · 12 cores');
  expect(container.querySelector('.lab-host-processes')?.textContent).toContain('claude');
  const environmentCard = container.querySelector<HTMLElement>('.lab-host-environment-card')!;
  expect(environmentCard.querySelector('h3')?.textContent).toBe('Runtime environment');
  const rows = Object.fromEntries([...environmentCard.querySelectorAll('dt')].map(term => [term.textContent, term.nextElementSibling?.textContent]));
  expect(rows).toMatchObject({ 'Operating system': 'macOS · Darwin Kernel 25.0.0', Architecture: 'arm64', Processor: 'Apple M4 Pro', 'Node.js': 'v22.12.0', Shell: 'zsh', 'Up for': '2 d 3 h' });
  expect(rows['Controller started']).toMatch(/2026/);
});

it('shows a recipient the sessions only', async () => {
  const container = await render(<Page host={shared} setup={services([shared], { hostStatus: async () => ({ sampledAt, sessions: status.sessions }) })} />);
  await settle();
  expect(container.querySelector('.lab-host-sessions')?.textContent).toContain('6 sessions');
  expect(container.querySelector('[role="meter"]')).toBeNull();
  expect(container.textContent).toContain('Shared with you: sessions only.');
});

it('formats an uptime in days and hours, hours and minutes, or minutes', () => {
  const t = ((key: string, values: Record<string, number>) => `${key}:${JSON.stringify(values)}`) as Parameters<typeof formatUptime>[1];
  expect(formatUptime(2 * 86_400 + 3 * 3_600 + 59, t)).toBe('settings.computer.uptimeDays:{"days":2,"hours":3}');
  expect(formatUptime(5 * 3_600 + 7 * 60, t)).toBe('settings.computer.uptimeHours:{"hours":5,"minutes":7}');
  expect(formatUptime(90, t)).toBe('settings.computer.uptimeMinutes:{"minutes":1}');
});

it('shows an offline computer\'s last report from this device, says when it is from and marks each value as recorded', async () => {
  saveHostStatus('studio', status);
  const hostStatus = vi.fn(async () => status);
  const offline: RemoteHost = { ...owned, online: false };
  const container = await render(<Page host={offline} setup={services([offline], { hostStatus })} />);
  await settle();
  expect(hostStatus).not.toHaveBeenCalled();
  const notice = container.querySelector('.lab-host-offline')!;
  expect(notice.textContent).toMatch(/^Offline\. Showing the last report from .*2026.*\. Updates when it reports again\.$/);
  expect(container.querySelector('.lab-host-sessions')?.textContent).toContain('6 sessions');
  expect([...container.querySelectorAll('.lab-host-resource')].every(card => /Recorded .*2026/.test(card.textContent ?? ''))).toBe(true);
  expect(container.querySelector('.lab-host-resource')?.textContent).not.toContain('Sampled');
  expect(container.querySelector('.lab-host-environment-card')?.textContent).toContain('Recorded');
});

it('dates the offline notice by the newest recorded report, the status or the coding agents', async () => {
  const later = sampledAt + 3_600_000;
  saveHostStatus('studio', status);
  saveHostProviders('studio', { revision: 'r', providers: [] }, later);
  const offline: RemoteHost = { ...owned, online: false };
  const container = await render(<Page host={offline} />);
  const expected = new Date(later).toLocaleString('en');
  expect(container.querySelector('.lab-host-offline')?.textContent).toContain(expected);
});

it('says an offline computer has no earlier report on this device when there is none', async () => {
  const offline: RemoteHost = { ...owned, online: false };
  const container = await render(<Page host={offline} />);
  expect(container.textContent).toContain('Offline. This device has no earlier report from this computer. Updates when it reports.');
  expect(container.querySelector('[role="meter"]')).toBeNull();
  expect(container.querySelector('.lab-host-environment-card')?.textContent).toContain('macOS');
});

it('keeps each setting on one tab: agents and smart reading, connections and security, maintenance and disconnecting', async () => {
  const smartReading = async () => ({ providers: ['codex'] });
  const setup = services([owned], { smartReading, setSmartReading: vi.fn(), rotate: vi.fn(), stop: vi.fn(), revoke: vi.fn() });
  const container = await render(<Page host={owned} setup={setup} />);
  const text = async (index: number) => { await act(async () => tabs(container)[index]!.click()); await settle(); return container.querySelector('.lab-host-page')!.textContent ?? ''; };
  const [agents, connections, maintenance] = [await text(1), await text(2), await text(3)];
  expect(agents).toContain('Smart reading');
  expect(agents).not.toContain('Rotate credential');
  expect(connections).toContain('Rotate credential');
  expect(connections).toContain('Stop work');
  expect(connections).not.toContain('Smart reading');
  expect(maintenance).toContain('Disconnect');
  expect(maintenance).not.toContain('Rotate credential');
});

it('does not offer a recipient Maintenance, rotating or disconnecting', async () => {
  const setup = services([shared], { rotate: vi.fn(), stop: vi.fn(), revoke: vi.fn() });
  const container = await render(<Page host={shared} initial="connections" setup={setup} />);
  await settle();
  expect(container.textContent).not.toContain('Rotate credential');
  expect(container.textContent).not.toContain('Disconnect');
});

it('shows an uninstalled computer without tabs', async () => {
  const gone: RemoteHost = { ...owned, online: false, uninstalled: true, uninstalledAt: Date.UTC(2026, 10, 1) } as RemoteHost;
  const container = await render(<Page host={gone} />);
  expect(container.querySelector('.lab-host-tabs')).toBeNull();
  expect(container.querySelector('.lab-host-page-head p')?.textContent).toContain('Uninstalled');
});

it('speaks Chinese', async () => {
  const container = await render(<LocaleContext.Provider value="zh"><Page host={owned} /></LocaleContext.Provider>);
  await settle();
  expect(tabs(container).map(button => button.textContent)).toEqual(['概览', '编程助手', '连接', '维护']);
  expect(container.querySelector('.lab-host-environment-card h3')?.textContent).toBe('运行环境');
});

const incidentService = () => ({ incidents: vi.fn(async () => ({ incidents: [incidentFixture.summary] })), incidentStats: vi.fn(async () => incidentFixture.stats), incident: async () => incidentFixture.incident, requestLeg: async () => incidentFixture.leg });

it('shows an owner "Recent problems" on Maintenance and the last day\'s opens on Overview, when the Controller records incidents', async () => {
  const host = { ...owned, incidents: true as const };
  const extra = incidentService();
  const container = await render(<Page host={host} setup={services([host], extra)} />);
  await settle();
  expect(container.querySelector('[aria-label="Session opens"]')?.textContent).toContain('73%');
  expect(container.textContent).not.toContain('Recent problems');
  await act(async () => tabs(container)[3]!.click());
  await settle();
  expect(container.querySelector('[aria-label="Recent problems"]')?.textContent).toContain('The native CLI stopped answering.');
  expect(container.textContent).toContain('Controller updates');
});

it('shows neither to a recipient, to a Controller that records no incidents or to an offline computer, and asks for none', async () => {
  const extra = incidentService();
  for (const host of [{ ...shared, incidents: true as const }, owned, { ...owned, incidents: true as const, online: false }]) {
    const container = await render(<Page host={host} setup={services([host], extra)} />);
    await settle();
    expect(container.querySelector('[aria-label="Session opens"]')).toBeNull();
    if (host.access === 'owner') { await act(async () => tabs(container)[3]!.click()); await settle(); }
    expect(container.textContent).not.toContain('Recent problems');
  }
  expect(extra.incidents).not.toHaveBeenCalled();
  expect(extra.incidentStats).not.toHaveBeenCalled();
});

it('says the recent problems in Chinese on the Maintenance tab', async () => {
  const host = { ...owned, incidents: true as const };
  const container = await render(<LocaleContext.Provider value="zh"><Page host={host} setup={services([host], incidentService())} initial="maintenance" /></LocaleContext.Provider>);
  await settle();
  expect(container.textContent).toContain('最近的问题');
  expect(container.textContent).toContain('停在：启动会话');
});

it('puts the Name field on Overview, saves through the service and asks the page to read the Hosts again', async () => {
  const setHostName = vi.fn(async () => ({ name: 'Main Mac', machineName: 'Studio Mac', nameSet: true }));
  const setup = { ...services([owned], { setHostName }), refreshHosts: vi.fn() };
  const container = await render(<Page host={owned} setup={setup} />);
  expect(container.querySelector('.lab-host-page-head h2')?.textContent).toBe('Studio Mac');
  const rename = [...container.querySelectorAll('button')].find(button => button.textContent === 'Rename')!;
  await act(async () => rename.click());
  const input = container.querySelector<HTMLInputElement>('input[aria-label="Computer name"]')!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Main Mac'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  await settle();
  expect(setHostName).toHaveBeenCalledWith('studio', 'Main Mac');
  expect(setup.refreshHosts).toHaveBeenCalledTimes(1);
});

it('shows a recipient the computer\'s name with no way to rename it', async () => {
  const container = await render(<Page host={shared} setup={services([shared])} />);
  expect([...container.querySelectorAll('button')].some(button => button.textContent === 'Rename')).toBe(false);
});
