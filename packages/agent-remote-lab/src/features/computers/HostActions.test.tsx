import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocaleContext } from '@orchardworks/agent-client-web/react';
import { render } from '../../test/setup.js';
import { DirectoryError } from '../../kernel/directory-client.js';
import type { HostPairingService, RemoteHost } from '../../kernel/remote-host.js';
import { HostActions } from './HostActions.js';
import { MachineStatusPanel } from './MachineStatusPanel.js';
import { lowMemoryStatus, maintenanceFixture } from './maintenance-fixtures.js';

const host: RemoteHost = { id: 'studio', name: 'Mac mini', online: true, maintenance: true, access: 'owner', providers: [{ providerId: 'claude', displayName: 'Claude Code' }] };
type Actions = Pick<HostPairingService, 'restartController' | 'machineStatus' | 'diagnosticsBundle' | 'actionHistory' | 'endProcess'>;
const service = (extra: Actions = {}): Actions => ({ machineStatus: async () => maintenanceFixture.status, restartController: async () => maintenanceFixture.restartAccepted, actionHistory: async () => maintenanceFixture.history,
  diagnosticsBundle: async () => maintenanceFixture.bundle, endProcess: async () => ({ pid: 5151, address: 'local/claude/x', outcome: 'killed', released: true }), ...extra });
const click = (element: Element | null | undefined) => act(async () => (element as HTMLElement).click());
const button = (root: ParentNode, text: string) => [...root.querySelectorAll('button')].find(candidate => candidate.textContent?.includes(text));
const zh = (node: React.ReactNode) => render(<LocaleContext.Provider value="zh">{node}</LocaleContext.Provider>);
afterEach(() => { vi.useRealTimers(); document.documentElement.lang = 'en'; });

describe('machine now', () => {
  it('shows load, memory, swap, disks, uptime, the Controller, its processes and a count of everything else without naming it', async () => {
    const view = await render(<MachineStatusPanel host={host} service={service()} visible />);
    await act(async () => {});
    const text = view.textContent ?? '';
    expect(text).toContain('18.2');
    expect(text).toContain('Fix the build');
    expect(text).toContain('412 processes');
    expect(text).toContain('Swap');
    expect(view.querySelectorAll('.lab-setting-item')).toHaveLength(2);
    expect(JSON.stringify(maintenanceFixture.status)).not.toMatch(/command|argv|environment/);
  });
  it('warns when free memory is under ten per cent, and not at ten', async () => {
    const view = await render(<MachineStatusPanel host={host} service={service({ machineStatus: async () => lowMemoryStatus() })} visible />);
    await act(async () => {});
    expect(view.textContent).toContain('Only 5% of memory is free');
    const fine = await render(<MachineStatusPanel host={host} service={service({ machineStatus: async () => ({ ...lowMemoryStatus(), memory: { total: 100, used: 90, free: 10 } }) })} visible />);
    await act(async () => {});
    expect(fine.textContent).not.toContain('of memory is free');
  });
  it('reads again, as a recorded read, only when the refresh button is pressed', async () => {
    const machineStatus = vi.fn(async () => maintenanceFixture.status);
    const view = await render(<MachineStatusPanel host={host} service={service({ machineStatus })} visible />);
    await act(async () => {});
    expect(machineStatus).toHaveBeenLastCalledWith('studio', {});
    await click(button(view, 'Refresh'));
    expect(machineStatus).toHaveBeenLastCalledWith('studio', { record: true });
    expect(machineStatus).toHaveBeenCalledTimes(2);
  });
  it('offers End process only on a process the Controller started, asks first, and reads again after it ended', async () => {
    const endProcess = vi.fn(async () => ({ pid: 5151, address: 'local/claude/x', outcome: 'killed' as const, released: true as const }));
    const machineStatus = vi.fn(async () => maintenanceFixture.status);
    const view = await render(<MachineStatusPanel host={host} service={service({ endProcess, machineStatus })} visible />);
    await act(async () => {});
    expect([...view.querySelectorAll('button')].filter(candidate => candidate.textContent === 'End process')).toHaveLength(1);
    await click(button(view, 'End process'));
    expect(endProcess).not.toHaveBeenCalled();
    expect(view.querySelector('[aria-label="Confirm ending the process"]')?.getAttribute('role')).toBe('group');
    await click(button(view, 'Keep running'));
    expect(endProcess).not.toHaveBeenCalled();
    await click(button(view, 'End process'));
    await click(button(view, 'End process now'));
    expect(endProcess).toHaveBeenCalledWith('studio', { pid: 5151 });
    expect(machineStatus).toHaveBeenCalledTimes(2);
  });
  it('says why the Controller refused to end a process, in the reader\'s words', async () => {
    const refusal = new DirectoryError('Process 5151 is not one this Controller started.', 'process_not_owned', 409);
    const view = await zh(<MachineStatusPanel host={host} service={service({ endProcess: async () => { throw refusal; } })} visible />);
    await act(async () => {});
    await click(button(view, '结束进程'));
    await click(button(view, '立即结束进程'));
    expect(view.querySelector('[role="alert"]')?.textContent).toBe('这不是这个 Controller 启动的进程，所以不会动它。');
  });
  it('words the history in the page\'s language from the stored note, in English and in Chinese', async () => {
    const en = await render(<HostActions host={host} service={service()} visible save={() => undefined} />);
    await act(async () => {});
    expect(en.textContent).toContain('Restarted; back online as 0.3.30.');
    expect(en.textContent).toContain('Process 77 is not one this Controller started.');
    const cn = await zh(<HostActions host={host} service={service()} visible save={() => undefined} />);
    await act(async () => {});
    expect(cn.textContent).toContain('已重启，并以 0.3.30 重新上线。');
    expect(cn.textContent).toContain('进程 77 不是这个 Controller 启动的。');
    expect(cn.textContent).not.toMatch(/Restarted|is not one/);
  });
  it('says to update an older Controller, shows nothing for a recipient or an offline computer, and reads nothing from any of them', async () => {
    const machineStatus = vi.fn(async () => maintenanceFixture.status);
    const older = await render(<MachineStatusPanel host={{ ...host, maintenance: undefined }} service={service({ machineStatus })} visible />);
    expect(older.textContent).toContain('Update this computer to use this.');
    for (const other of [{ ...host, access: 'shared' as const }, { ...host, online: false }]) expect((await render(<MachineStatusPanel host={other} service={service({ machineStatus })} visible />)).textContent).toBe('');
    expect(machineStatus).not.toHaveBeenCalled();
  });
});

describe('restart and diagnostics', () => {
  it('asks first, restarts, shows Restarting… in place until the Controller reports a later start, then Back online', async () => {
    vi.useFakeTimers();
    let startedAt = maintenanceFixture.restartAccepted.startedAt;
    const restartController = vi.fn(async () => maintenanceFixture.restartAccepted);
    const machineStatus = vi.fn(async () => { if (startedAt === maintenanceFixture.restartAccepted.startedAt) throw new Error('away'); return { ...maintenanceFixture.status, controller: { ...maintenanceFixture.status.controller, startedAt } }; });
    const view = await render(<HostActions host={host} service={service({ restartController, machineStatus })} visible timing={{ pollMs: 1000, awayMs: 60_000 }} />);
    await click(button(view, 'Restart Controller'));
    expect(restartController).not.toHaveBeenCalled();
    expect(view.querySelector('[role="group"]')?.getAttribute('aria-label')).toBe('Confirm Controller restart');
    await click(button(view, 'Restart now'));
    expect(restartController).toHaveBeenCalledWith('studio', expect.stringMatching(/^restart-/));
    expect(view.textContent).toContain('Restarting…');
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(view.textContent).not.toContain('Back online');
    startedAt += 5000;
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(view.textContent).toContain('Back online');
  });
  it('gives up with a plain note when the Controller does not come back', async () => {
    vi.useFakeTimers();
    const view = await render(<HostActions host={host} service={service({ machineStatus: async () => { throw new Error('away'); } })} visible timing={{ pollMs: 1000, awayMs: 5000 }} />);
    await click(button(view, 'Restart Controller')); await click(button(view, 'Restart now'));
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    expect(view.querySelector('[role="alert"]')?.textContent).toContain('has not come back');
  });
  it('shows the Controller\'s reason when it refuses to restart in the foreground, and cancels without asking the Host', async () => {
    const restartController = vi.fn(async () => { throw new DirectoryError('This Controller runs in the foreground.', 'unsupervised', 409); });
    const view = await render(<HostActions host={host} service={service({ restartController })} visible />);
    await click(button(view, 'Restart Controller')); await click(button(view, 'Cancel'));
    expect(restartController).not.toHaveBeenCalled();
    await click(button(view, 'Restart Controller')); await click(button(view, 'Restart now'));
    expect(view.querySelector('[role="alert"]')?.textContent).toContain('runs in the foreground');
    expect(button(view, 'Restart Controller')).toBeTruthy();
  });
  it('downloads the diagnostics bundle as a zip and says its name and size', async () => {
    const save = vi.fn();
    const view = await render(<HostActions host={host} service={service()} visible save={save} />);
    await click(button(view, 'Download diagnostics'));
    expect(save).toHaveBeenCalledWith('host-diagnostics-20261204T101500Z.zip', expect.any(Uint8Array));
    expect(view.textContent).toContain('Saved host-diagnostics-20261204T101500Z.zip');
    expect(view.textContent).toContain('Logs were shortened to fit: controller.log.');
  });
  it('lists the action history newest first with its outcome, and reads it again after an action', async () => {
    const actionHistory = vi.fn(async () => maintenanceFixture.history);
    const view = await render(<HostActions host={host} service={service({ actionHistory })} visible save={() => undefined} />);
    await act(async () => {});
    const rows = [...view.querySelectorAll('.lab-setting-list .lab-setting-item')];
    expect(rows.map(row => row.querySelector('strong')?.textContent)).toEqual(['Restart Controller', 'End process']);
    expect(rows[0]!.textContent).toContain('Done');
    expect(rows[1]!.textContent).toContain('Refused');
    await click(button(view, 'Download diagnostics'));
    expect(actionHistory).toHaveBeenCalledTimes(2);
  });
  it('says to update an older Controller and offers nothing a recipient could use', async () => {
    const older = await render(<HostActions host={{ ...host, maintenance: undefined }} service={service()} visible />);
    expect(older.textContent).toContain('Update this computer to use this.');
    expect(button(older, 'Restart Controller')?.hasAttribute('disabled')).toBe(true);
    expect((await render(<HostActions host={{ ...host, access: 'shared' }} service={service()} visible />)).textContent).toBe('');
  });
  it('says its words in Chinese', async () => {
    const view = await zh(<HostActions host={host} service={service()} visible />);
    await act(async () => {});
    for (const text of ['远程操作', '重启 Controller', '下载诊断包', '最近的操作', '已完成', '被拒绝']) expect(view.textContent).toContain(text);
  });
});

it('keeps the component fixtures\' maintenance records equal to the protocol fixture', async () => {
  const data = await import('../../../e2e/fixtures/maintenance-data.js');
  expect(data.status).toEqual(maintenanceFixture.status);
  expect(data.history).toEqual(maintenanceFixture.history);
  expect(data.bundle).toEqual(maintenanceFixture.bundle);
  expect(data.restartAccepted).toEqual(maintenanceFixture.restartAccepted);
});
