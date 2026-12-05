import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocaleContext } from '@orchardworks/agent-client-web/react';
import type { EndProgramResult, MachineStatus } from '@orchardworks/agent-remote-protocol';
import { render } from '../../test/setup.js';
import { DirectoryError } from '../../kernel/directory-client.js';
import type { HostPairingService, RemoteHost } from '../../kernel/remote-host.js';
import { MachineStatusPanel } from './MachineStatusPanel.js';
import { maintenanceFixture } from './maintenance-fixtures.js';

const host: RemoteHost = { id: 'studio', name: 'Mac mini', online: true, maintenance: true, endProgram: true, access: 'owner', providers: [{ providerId: 'claude', displayName: 'Claude Code' }] };
type Service = Pick<HostPairingService, 'machineStatus' | 'endProcess' | 'endProgram'>;
const status = (patch: (program: MachineStatus['programs'][number]) => MachineStatus['programs'][number] = program => program): MachineStatus => ({ ...maintenanceFixture.status,
  programs: maintenanceFixture.status.programs.map(program => patch(program.name === 'Google Chrome' ? { ...program, endable: true } : program.name === 'WindowServer' ? { ...program, endable: false } : program)) });
const result: EndProgramResult = { name: 'Google Chrome', processes: 38, stopped: 35, forced: 2, gone: 1, refused: 0, survived: 0 };
const setup = (overrides: Partial<Service> = {}, shown = status()) => ({ calls: [] as string[], service: { machineStatus: async () => shown, endProcess: async () => { throw new Error('not here'); }, endProgram: async () => result, ...overrides } as Service });
const mount = async (service: Service, h: RemoteHost = host, locale = 'en') => { const view = await render(<LocaleContext.Provider value={locale as 'en'}><MachineStatusPanel host={h} service={service} visible /></LocaleContext.Provider>); await act(async () => {}); return view; };
const press = async (view: HTMLElement, name: string) => { const button = [...view.querySelectorAll('button')].find(item => item.textContent === name || item.getAttribute('aria-label') === name); expect(button, name).toBeTruthy(); await act(async () => { button!.click(); }); };
const rowsWithAction = (view: HTMLElement) => [...view.querySelectorAll('.lab-machine-row')].filter(row => row.querySelector('button')).map(row => row.getAttribute('data-key'));
afterEach(() => { vi.useRealTimers(); });

describe('ending a program from the panel', () => {
  it('offers it for a program the Controller would take, and for no other row', async () => {
    const view = await mount(setup().service);
    // The session has its own End process; the system program and the Controller's helpers have none.
    expect(rowsWithAction(view)).toEqual(['a3f9c2d10', 'p5151']);
    expect(view.querySelector('[data-key="a3f9c2d10"] button')?.getAttribute('aria-label')).toBe('End program Google Chrome');
    expect(view.textContent).toContain('without End program belongs to the system');
  });
  it('asks first, naming the program with its process count, CPU and memory and saying unsaved work may be lost, and ends nothing before it is confirmed', async () => {
    const ended: string[] = [];
    const view = await mount(setup({ endProgram: async (_id, group) => { ended.push(group); return result; } }).service);
    await press(view, 'End program Google Chrome');
    const group = view.querySelector('[role="group"][aria-label="Confirm ending Google Chrome"]')!;
    expect(group.textContent).toContain('End “Google Chrome”? Its 38 processes (CPU 31%, memory 3.9 GB)');
    expect(group.textContent).toContain('Unsaved work in this program may be lost');
    expect(group.querySelector('[class*="destructive"], [data-variant="destructive"]')?.textContent ?? group.textContent).toContain('End program now');
    expect(ended).toEqual([]);
    await press(view, 'Keep running');
    expect(view.querySelector('[role="group"][aria-label="Confirm ending Google Chrome"]')).toBeNull();
    expect(ended).toEqual([]);
  });
  it('sends the group key alone, then says how many processes ended, how many needed force and how many were gone or refused', async () => {
    const ended: string[] = [];
    const t = setup({ endProgram: async (_id, group) => { ended.push(group); return result; } });
    const view = await mount(t.service);
    await press(view, 'End program Google Chrome');
    await press(view, 'End program now');
    expect(ended).toEqual(['a3f9c2d10']);
    expect(view.querySelector('[role="status"]')?.textContent).toBe('“Google Chrome”: 37 of 38 processes ended, 2 of them by force; 1 already gone, 0 refused, 0 still running.');
  });
  it('words a refusal of the Controller under the button, in the reader\'s language', async () => {
    const t = setup({ endProgram: async () => { throw new DirectoryError('refused', 'program_protected', 409); } });
    const view = await mount(t.service);
    await press(view, 'End program Google Chrome');
    await press(view, 'End program now');
    expect(view.querySelector('[role="alert"]')?.textContent).toBe('This program is part of the system, so it cannot be ended from here.');
    const zh = await mount(t.service, host, 'zh');
    await press(zh, '结束程序 Google Chrome');
    await press(zh, '立即结束程序');
    expect(zh.querySelector('[role="alert"]')?.textContent).toBe('这个程序属于系统，不能在这里结束。');
  });
  it('warns that a VPN or remote-access program may carry the owner\'s own connection', async () => {
    const view = await mount(setup({}, status(program => program.name === 'Google Chrome' ? { ...program, warns: 'connection' } : program)).service);
    await press(view, 'End program Google Chrome');
    expect(view.textContent).toContain('may carry your connection to this computer');
    const plain = await mount(setup().service);
    await press(plain, 'End program Google Chrome');
    expect(plain.textContent).not.toContain('may carry your connection');
  });
  it('words the confirmation and the result in Chinese', async () => {
    const view = await mount(setup().service, host, 'zh');
    await press(view, '结束程序 Google Chrome');
    expect(view.textContent).toContain('结束“Google Chrome”吗？它的 38 个进程（CPU 31%，内存 3.9 GB）');
    expect(view.textContent).toContain('没保存的内容可能会丢失');
    await press(view, '立即结束程序');
    expect(view.querySelector('[role="status"]')?.textContent).toBe('“Google Chrome”：38 个进程中已结束 37 个（其中 2 个被强制结束），1 个已不在，0 个被拒绝，0 个仍在运行。');
  });
  it('is the owner\'s alone: a lent computer shows no panel and no action', async () => {
    const view = await mount(setup().service, { ...host, access: 'shared' });
    expect(view.querySelector('button')).toBeNull();
  });
  it('says to update a Controller that does not declare it, and offers no button', async () => {
    const view = await mount(setup().service, { ...host, endProgram: undefined });
    expect(rowsWithAction(view)).toEqual(['p5151']);
    expect(view.textContent).toContain('Update this computer to end programs from here.');
  });
  it('reads the machine again after a program ended', async () => {
    const reads: number[] = [];
    const t = setup({ machineStatus: async () => { reads.push(reads.length); return status(); } });
    const view = await mount(t.service);
    const before = reads.length;
    await press(view, 'End program Google Chrome');
    await press(view, 'End program now');
    await act(async () => {});
    expect(reads.length).toBeGreaterThan(before);
  });
});
