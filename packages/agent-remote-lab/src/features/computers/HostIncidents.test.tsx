import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { LocaleContext } from '@orchardworks/agent-client-web/react';
import { render } from '../../test/setup.js';
import { DirectoryError } from '../../kernel/directory-client.js';
import type { HostPairingService, RemoteHost } from '../../kernel/remote-host.js';
import { HostIncidents } from './HostIncidents.js';
import { HostIncidentStats } from './HostIncidentStats.js';
import { incidentFixture } from './incident-fixtures.js';

const { incident, summary, stats, leg } = incidentFixture;
const host: RemoteHost = { id: 'studio', name: 'Studio Mac', online: true, incidents: true, access: 'owner', providers: [{ providerId: 'claude', displayName: 'Claude Code' }] };
const second = { ...summary, id: 'inc-m1abc2dz-1111', capturedAt: summary.capturedAt - 60_000, code: 'resume_rejected', stoppedAt: 'register', providerId: 'codex' };
type Service = Pick<HostPairingService, 'incidents' | 'incident' | 'incidentStats' | 'requestLeg'>;
const service = (extra: Service = {}): Service => ({ incidents: async () => ({ incidents: [summary, second] }), incident: async () => incident, incidentStats: async () => stats, requestLeg: async () => leg, ...extra });
const click = (element: Element | null | undefined) => act(async () => (element as HTMLElement).click());
const button = (root: ParentNode, text: string) => [...root.querySelectorAll('button')].find(candidate => candidate.textContent?.includes(text));
afterEach(() => { vi.useRealTimers(); document.documentElement.lang = 'en'; });

it('lists the recent problems: when, the provider, the code in words and where it stopped', async () => {
  const container = await render(<HostIncidents host={host} service={service()} visible />);
  await act(async () => {});
  expect(container.querySelector('section')?.getAttribute('aria-label')).toBe('Recent problems');
  const rows = [...container.querySelectorAll('.lab-setting-item')];
  expect(rows).toHaveLength(2);
  expect(rows[0]!.textContent).toContain('Claude Code');
  expect(rows[0]!.textContent).toContain('The native CLI stopped answering.');
  expect(rows[0]!.textContent).toContain('Stopped at: Starting');
  expect(rows[1]!.textContent).toContain('codex');
  expect(rows[1]!.textContent).toContain('Stopped at: Registering');
});

it('names the computer on every row and on the details, in both languages', async () => {
  const container = await render(<HostIncidents host={host} service={service()} visible />);
  await act(async () => {});
  for (const row of container.querySelectorAll('.lab-setting-item')) expect(row.textContent).toContain('on Studio Mac');
  await click(button(container, 'Details'));
  await act(async () => {});
  expect(document.body.textContent).toContain('Problem on Studio Mac');
  const zh = await render(<LocaleContext.Provider value="zh"><HostIncidents host={host} service={service()} visible /></LocaleContext.Provider>);
  await act(async () => {});
  expect(zh.querySelector('.lab-setting-item')!.textContent).toContain('在 Studio Mac 上');
});

it('says there are no problems when the Controller recorded none', async () => {
  const container = await render(<HostIncidents host={host} service={service({ incidents: async () => ({ incidents: [] }) })} visible />);
  await act(async () => {});
  expect(container.textContent).toContain('No problems recorded on this computer.');
});

it('shows nothing for a Controller that records no incidents, for a recipient and for an offline computer, and asks none of them', async () => {
  const incidents = vi.fn(async () => ({ incidents: [] }));
  for (const other of [{ ...host, incidents: undefined }, { ...host, access: 'shared' as const }, { ...host, online: false }]) {
    const container = await render(<HostIncidents host={other} service={service({ incidents })} visible />);
    await act(async () => {});
    expect(container.textContent).toBe('');
  }
  expect(incidents).not.toHaveBeenCalled();
});

it('shows nothing, and does not ask again, when the Relay answers that the Controller does not support incidents', async () => {
  vi.useFakeTimers();
  const incidents = vi.fn(async () => { throw new DirectoryError('Unsupported.', 'unsupported_command', 501); });
  const container = await render(<HostIncidents host={host} service={service({ incidents })} visible />);
  await act(async () => {});
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(container.textContent).toBe('');
  expect(incidents).toHaveBeenCalledTimes(1);
});

it('opens a problem as a readable record: summary, stage table, waits, ownership, process, writers, disconnects, extensions, versions, load and the Relay leg', async () => {
  const read = vi.fn(async (_host: string, _id: string) => incident), readLeg = vi.fn(async (_host: string, _id: string) => leg);
  const container = await render(<HostIncidents host={host} service={service({ incident: read, requestLeg: readLeg })} visible />);
  await act(async () => {});
  await click(button(container.querySelectorAll('.lab-setting-item')[0]!, 'Details'));
  await act(async () => {});
  expect(read).toHaveBeenCalledWith('studio', incident.id);
  expect(readLeg).toHaveBeenCalledWith('studio', incident.requestId);
  const dialog = container.querySelector('dialog')!;
  expect(dialog.hasAttribute('open')).toBe(true);
  const text = dialog.textContent!;
  expect(text).toContain('The native CLI stopped answering.');
  expect(text).toContain(incident.requestId!);
  const rows = [...dialog.querySelectorAll('table [role="row"]')].map(row => row.textContent);
  expect(rows.some(row => row?.includes('Starting') && row.includes('20 s') && row.includes('Still running'))).toBe(true);
  expect(text).toContain('resume');
  expect(text).toContain('Controller');
  expect(text).toContain('4242');
  expect(text).toContain('heartbeat_timeout');
  expect(text).toContain('arc_tasks');
  expect(text).toContain('0.3.26');
  expect(text).toContain('2.5');
  expect(text).toContain('18%');
  expect(text).toContain('Relay');
  expect(text).toContain('rpc_timeout');
});

it('shows the record without a Relay leg when the Relay no longer keeps it, and asks for no leg of a record with no request id', async () => {
  const readLeg = vi.fn(async () => undefined);
  const container = await render(<HostIncidents host={host} service={service({ requestLeg: readLeg })} visible />);
  await act(async () => {});
  await click(button(container, 'Details'));
  await act(async () => {});
  expect(container.querySelector('dialog')!.textContent).toContain('The native CLI stopped answering.');
  expect(container.querySelector('dialog')!.textContent).not.toContain('rpc_timeout');
  const { requestId: _requestId, ...bare } = incident;
  const noId = vi.fn(async () => bare);
  const other = await render(<HostIncidents host={host} service={service({ incident: noId, requestLeg: readLeg })} visible />);
  await act(async () => {});
  readLeg.mockClear();
  await click(button(other, 'Details'));
  await act(async () => {});
  expect(readLeg).not.toHaveBeenCalled();
});

it('says why a record could not be read, and closes', async () => {
  const container = await render(<HostIncidents host={host} service={service({ incident: async () => { throw new Error('Host disconnected'); } })} visible />);
  await act(async () => {});
  await click(button(container, 'Details'));
  await act(async () => {});
  expect(container.querySelector('dialog [role="alert"]')?.textContent).toContain('Host disconnected');
  await click(container.querySelector('dialog .orchard-sheet-close'));
  expect(container.querySelector('dialog')?.hasAttribute('open') ?? false).toBe(false);
});

it('refreshes while visible and keeps the last list when a read fails', async () => {
  vi.useFakeTimers();
  let fail = false;
  const incidents = vi.fn(async () => { if (fail) throw new Error('Host disconnected'); return { incidents: [summary] }; });
  const container = await render(<HostIncidents host={host} service={service({ incidents })} visible />);
  await act(async () => {});
  fail = true;
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(incidents.mock.calls.length).toBeGreaterThanOrEqual(2);
  expect(container.querySelectorAll('.lab-setting-item')).toHaveLength(1);
  expect(container.querySelector('[role="status"]')?.textContent).toContain('Host disconnected');
});

it('does not read while hidden', async () => {
  const incidents = vi.fn(async () => ({ incidents: [] }));
  await render(<HostIncidents host={host} service={service({ incidents })} visible={false} />);
  await act(async () => {});
  expect(incidents).not.toHaveBeenCalled();
});

it('says in Chinese what the list and the record say', async () => {
  const container = await render(<LocaleContext.Provider value="zh"><HostIncidents host={host} service={service()} visible /></LocaleContext.Provider>);
  await act(async () => {});
  expect(container.textContent).toContain('最近的问题');
  expect(container.textContent).toContain('本机上的命令行不再响应。');
  expect(container.textContent).toContain('停在：启动会话');
  await click(button(container, '详情'));
  await act(async () => {});
  expect(container.querySelector('dialog')!.textContent).toContain('阶段');
  expect(container.querySelector('dialog')!.textContent).toContain('中继');
});

it('says the last day on one line: the success rate, the p95 open time, the hangs and the most common codes', async () => {
  const container = await render(<HostIncidentStats host={host} service={service()} visible />);
  await act(async () => {});
  const line = container.querySelector('section.lab-setting-section')!.textContent!;
  expect(line).toContain('Last 24 hours');
  expect(line).toContain('73%');
  expect(line).toContain('257');
  expect(line).toContain('15 s');
  expect(line).toContain('125');
  expect(line).toContain('native_unresponsive');
});

it('says there is no recorded use, never 100 per cent, when no open was recorded', async () => {
  const none = { windowMs: 86_400_000, opens: 0, succeeded: 0, hangs: 0, topCodes: [] };
  const container = await render(<HostIncidentStats host={host} service={service({ incidentStats: async () => none })} visible />);
  await act(async () => {});
  expect(container.querySelector('section.lab-setting-section')!.textContent).toContain('No session opens recorded in the last 24 hours.');
  expect(container.textContent).not.toContain('100%');
});

it('shows the stats of an owner\'s online computer with the capability only', async () => {
  const incidentStats = vi.fn(async () => stats);
  for (const other of [{ ...host, incidents: undefined }, { ...host, access: 'shared' as const }, { ...host, online: false }]) {
    const container = await render(<HostIncidentStats host={other} service={service({ incidentStats })} visible />);
    await act(async () => {});
    expect(container.textContent).toBe('');
  }
  expect(incidentStats).not.toHaveBeenCalled();
});
