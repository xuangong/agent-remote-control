import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocaleContext } from '@orchardworks/agent-client-web/react';
import type { MachineStatus } from '@orchardworks/agent-remote-protocol';
import { render, unmount } from '../../test/setup.js';
import type { HostPairingService, RemoteHost } from '../../kernel/remote-host.js';
import { MachineStatusPanel } from './MachineStatusPanel.js';
import { lowMemoryStatus, maintenanceFixture } from './maintenance-fixtures.js';
import { WATCH_INTERVAL_MS } from './use-machine-status.js';

const host: RemoteHost = { id: 'studio', name: 'Mac mini', online: true, maintenance: true, access: 'owner', providers: [{ providerId: 'claude', displayName: 'Claude Code' }] };
type Service = Pick<HostPairingService, 'machineStatus' | 'endProcess'>;
const service = (machineStatus: Service['machineStatus']): Service => ({ machineStatus, endProcess: async () => ({ pid: 5151, address: 'local/claude/x', outcome: 'killed', released: true }) });
const withHistory = (status: MachineStatus): MachineStatus => ({ ...status, history: { intervalMs: 2000, at: [1000, 3000, 5000], cpu: [0.5, null, 0.82], memory: [1e10, null, 1.65e10], rows: { controller: [0.01, null, 0.01], p5151: [0.1, null, 0.14] } } });
const zh = (node: React.ReactNode) => render(<LocaleContext.Provider value="zh">{node}</LocaleContext.Provider>);
const hide = (hidden: boolean) => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => hidden ? 'hidden' : 'visible' }); document.dispatchEvent(new Event('visibilitychange')); };
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const rowKeys = (view: HTMLElement) => [...view.querySelectorAll('.lab-machine-row')].map(row => row.getAttribute('data-key'));
afterEach(() => { vi.useRealTimers(); hide(false); });

describe('the sessions kept ready ahead of the person', () => {
  const warmStatus = (warm: NonNullable<MachineStatus['warm']>): MachineStatus => ({ ...withHistory(maintenanceFixture.status), warm });
  it('shows how many sessions are ready of the limit, in both languages', async () => {
    const status = warmStatus({ enabled: true, limit: 8, warm: 5, starting: 0, capped: 0 });
    const english = await render(<MachineStatusPanel host={host} service={service(async () => status)} visible />);
    await act(async () => {});
    expect(english.querySelector('[data-warm-count]')?.textContent).toBe('Sessions kept ready 5/8');
    await unmount(english);
    const chinese = await zh(<MachineStatusPanel host={host} service={service(async () => status)} visible />);
    await act(async () => {});
    expect(chinese.querySelector('[data-warm-count]')?.textContent).toBe('提前准备好的会话 5/8');
  });
  it('says how many are starting or were given up on, and that warming is off when the owner turned it off', async () => {
    const busy = await render(<MachineStatusPanel host={host} service={service(async () => warmStatus({ enabled: true, limit: 8, warm: 2, starting: 2, capped: 1 }))} visible />);
    await act(async () => {});
    expect(busy.querySelector('[data-warm-count]')?.textContent).toBe('Sessions kept ready 2/8 · 2 starting · 1 gave up after repeated failures');
    await unmount(busy);
    const off = await render(<MachineStatusPanel host={host} service={service(async () => warmStatus({ enabled: false, limit: 0, warm: 0, starting: 0, capped: 0 }))} visible />);
    await act(async () => {});
    expect(off.querySelector('[data-warm-count]')?.textContent).toBe('Keeping sessions ready is off');
  });
  it('shows nothing for a Controller that does not keep sessions ready', async () => {
    const view = await render(<MachineStatusPanel host={host} service={service(async () => maintenanceFixture.status)} visible />);
    await act(async () => {});
    expect(view.querySelector('[data-warm-count]')).toBeNull();
  });
});

describe('the native processes the Controller keeps', () => {
  const none = { idle: 0, budget: 0, pressure: 0, one_shot: 0, reconciled: 0, restart: 0 };
  const residentStatus = (resident: NonNullable<MachineStatus['resident']>): MachineStatus => ({ ...withHistory(maintenanceFixture.status), resident });
  const resident = { cap: 5, resident: 3, pressure: [], hold: false, kinds: { session: 3, one_shot: 1, server: 0, helper: 0 },
    releases: { ...none, idle: 4, one_shot: 2, reconciled: 1 }, processes: [] } satisfies NonNullable<MachineStatus['resident']>;
  it('shows resident runtimes of the cap, the processes by kind and the releases by reason, in both languages', async () => {
    const english = await render(<MachineStatusPanel host={host} service={service(async () => residentStatus(resident))} visible />);
    await act(async () => {});
    expect(english.querySelector('[data-resident-count]')?.textContent).toBe('Resident 3/5 · 3 sessions · 1 one-shot runs');
    expect(english.querySelector('[data-resident-releases]')?.textContent).toBe('Released since start: idle 4 · one-shot done 2 · untracked 1');
    await unmount(english);
    const chinese = await zh(<MachineStatusPanel host={host} service={service(async () => residentStatus(resident))} visible />);
    await act(async () => {});
    expect(chinese.querySelector('[data-resident-count]')?.textContent).toBe('常驻 3/5 个 · 会话 3 个 · 一次性运行 1 个');
    expect(chinese.querySelector('[data-resident-releases]')?.textContent).toBe('启动以来已释放：空闲 4 · 一次性运行结束 2 · 未登记进程 1');
  });
  it('says memory pressure is releasing, has no cap while there is no budget, and no release line before the first release', async () => {
    const view = await render(<MachineStatusPanel host={host} service={service(async () => residentStatus({ ...resident, cap: undefined, pressure: ['swap'], releases: none }))} visible />);
    await act(async () => {});
    expect(view.querySelector('[data-resident-count]')?.textContent).toBe('Resident 3 · 3 sessions · 1 one-shot runs · memory is tight, releasing');
    expect(view.querySelector('[data-resident-releases]')).toBeNull();
  });
  it('shows nothing for a Controller that does not report it', async () => {
    const view = await render(<MachineStatusPanel host={host} service={service(async () => maintenanceFixture.status)} visible />);
    await act(async () => {});
    expect(view.querySelector('[data-resident-count]')).toBeNull();
  });
});

describe('what uses this machine', () => {
  it('shows the machine\'s CPU and memory as large numbers with a curve each, then the rows that add up to them', async () => {
    const view = await render(<MachineStatusPanel host={host} service={service(async () => withHistory(maintenanceFixture.status))} visible />);
    await act(async () => {});
    expect(view.querySelector('[data-metric="cpu"]')?.textContent).toBe('82%');
    expect(view.querySelector('[data-metric="memory"]')?.textContent).toBe('96%');
    expect(view.querySelectorAll('.lab-machine-chart-svg[data-size="large"]')).toHaveLength(2);
    expect([...rowKeys(view)].sort()).toEqual(['a0c5d8e20', 'a3f9c2d10', 'a77b0e450', 'controller', 'others', 'p5151']);
    const text = view.textContent ?? '';
    expect(text).toContain('Fix the build');
    expect(text).toContain('Google Chrome');
    expect(text).toContain('38 processes');
    expect(text).toContain('Other 61 programs');
    expect(view.querySelector('[data-key="others"] [data-cell="cpu"]')?.textContent).toBe('26%');
  });
  it('gives every row its own CPU curve, and no other row an action: only a session the Controller runs can be ended', async () => {
    const view = await render(<MachineStatusPanel host={host} service={service(async () => withHistory(maintenanceFixture.status))} visible />);
    await act(async () => {});
    expect(view.querySelectorAll('.lab-machine-row .lab-machine-chart-svg[data-size="small"]')).toHaveLength(6);
    const withButton = [...view.querySelectorAll('.lab-machine-row')].filter(row => row.querySelector('button')).map(row => row.getAttribute('data-key'));
    expect(withButton).toEqual(['p5151']);
    expect(view.textContent).toContain('Update this computer to end programs from here.');
  });
  it('says nothing of a command, a path or a user for any program', async () => {
    const view = await render(<MachineStatusPanel host={host} service={service(async () => maintenanceFixture.status)} visible />);
    await act(async () => {});
    expect(view.textContent).not.toMatch(/\/Applications|--|\/Users|root/);
  });
  it('sorts by CPU at first and by memory when the header is pressed, and says which', async () => {
    const view = await render(<MachineStatusPanel host={host} service={service(async () => maintenanceFixture.status)} visible />);
    await act(async () => {});
    const cpuOrder = rowKeys(view).filter(key => key !== 'others');
    expect(cpuOrder.slice(0, 2)).toEqual(['a3f9c2d10', 'p5151']);
    const [cpuHeader, memoryHeader] = [...view.querySelectorAll('.lab-machine-sort')] as HTMLElement[];
    expect(cpuHeader!.getAttribute('aria-pressed')).toBe('true');
    await act(async () => { memoryHeader!.click(); });
    expect(memoryHeader!.getAttribute('aria-pressed')).toBe('true');
    expect(rowKeys(view).filter(key => key !== 'others').slice(0, 2)).toEqual(['a3f9c2d10', 'p5151']);
    expect(rowKeys(view).at(-1)).toBe('others');
  });
  it('keeps the rows where they are while a sample only nudges them, and moves one that is clearly ahead', async () => {
    vi.useFakeTimers();
    const status = (chrome: number, session: number): MachineStatus => ({ ...maintenanceFixture.status, programs: maintenanceFixture.status.programs.map(program => program.name === 'Google Chrome' ? { ...program, cpu: chrome } : program),
      processes: maintenanceFixture.status.processes.map(process => process.pid === 5151 ? { ...process, cpu: session } : process) });
    const reads = [status(0.31, 0.30), status(0.31, 0.33), status(0.31, 0.60)];
    const view = await render(<MachineStatusPanel host={host} service={service(async () => reads.shift() ?? status(0.31, 0.60))} visible />);
    await tick(0);
    expect(rowKeys(view).slice(0, 2)).toEqual(['a3f9c2d10', 'p5151']);
    await tick(WATCH_INTERVAL_MS);
    expect(rowKeys(view).slice(0, 2)).toEqual(['a3f9c2d10', 'p5151']);
    await tick(WATCH_INTERVAL_MS);
    expect(rowKeys(view).slice(0, 2)).toEqual(['p5151', 'a3f9c2d10']);
  });
  it('warns when free memory is under ten per cent, and not at ten', async () => {
    const view = await render(<MachineStatusPanel host={host} service={service(async () => lowMemoryStatus())} visible />);
    await act(async () => {});
    expect(view.textContent).toContain('Only 5% of memory is free');
    const fine = await render(<MachineStatusPanel host={host} service={service(async () => ({ ...lowMemoryStatus(), memory: { total: 100, used: 90, free: 10 }, others: { ...lowMemoryStatus().others, rss: 0 } }))} visible />);
    await act(async () => {});
    expect(fine.textContent).not.toContain('of memory is free');
  });
  it('says the computer is under heavy load only when the 5- and 15-minute load both exceed the cores, in English and Chinese', async () => {
    const heavy = (load: [number, number, number]) => ({ ...maintenanceFixture.status, cpus: 10, load });
    const view = await render(<MachineStatusPanel host={host} service={service(async () => heavy([40, 22, 15]))} visible />);
    await act(async () => {});
    expect(view.querySelector('[data-heavy-load]')?.textContent).toBe('This computer is under heavy load, so connections and bot replies may be slower.');
    const brief = await render(<MachineStatusPanel host={host} service={service(async () => heavy([40, 22, 6]))} visible />);
    await act(async () => {});
    expect(brief.querySelector('[data-heavy-load]')).toBeNull();
    const chinese = await zh(<MachineStatusPanel host={host} service={service(async () => heavy([240, 180, 120]))} visible />);
    await act(async () => {});
    expect(chinese.querySelector('[data-heavy-load]')?.textContent).toBe('这台电脑负载很高，连接和 bot 响应可能变慢');
  });
  it('words the panel in Chinese, and labels an average CPU as an average', async () => {
    const view = await zh(<MachineStatusPanel host={host} service={service(async () => ({ ...maintenanceFixture.status, cpu: { usage: 0.5, basis: 'average' } }))} visible />);
    await act(async () => {});
    const text = view.textContent ?? '';
    expect(text).toContain('谁在占用这台电脑');
    expect(text).toContain('CPU（平均）');
    expect(text).toContain('其他 61 个程序');
    expect(text).toContain('才能在这里结束程序');
    expect(text).toContain('38 个进程');
    expect(text).not.toMatch(/What uses|Other \d|processes/);
  });
});

describe('the panel while it is watched', () => {
  it('asks to watch, reads again two seconds after each answer, and not before', async () => {
    vi.useFakeTimers();
    const machineStatus = vi.fn(async () => maintenanceFixture.status);
    await render(<MachineStatusPanel host={host} service={service(machineStatus)} visible />);
    await tick(0);
    expect(machineStatus).toHaveBeenCalledTimes(1);
    expect(machineStatus).toHaveBeenLastCalledWith('studio', { watch: true });
    await tick(WATCH_INTERVAL_MS - 1);
    expect(machineStatus).toHaveBeenCalledTimes(1);
    await tick(1);
    expect(machineStatus).toHaveBeenCalledTimes(2);
    await tick(WATCH_INTERVAL_MS * 3);
    expect(machineStatus).toHaveBeenCalledTimes(5);
  });
  it('sends no request while the page is hidden, and reads at once when it is shown again', async () => {
    vi.useFakeTimers();
    const machineStatus = vi.fn(async () => maintenanceFixture.status);
    await render(<MachineStatusPanel host={host} service={service(machineStatus)} visible />);
    await tick(0);
    await act(async () => { hide(true); });
    const before = machineStatus.mock.calls.length;
    await tick(60_000);
    expect(machineStatus).toHaveBeenCalledTimes(before);
    await act(async () => { hide(false); });
    await tick(0);
    expect(machineStatus).toHaveBeenCalledTimes(before + 1);
  });
  it('sends no request while the panel is not visible, and none from an older Controller, a recipient or an offline computer', async () => {
    vi.useFakeTimers();
    const machineStatus = vi.fn(async () => maintenanceFixture.status);
    for (const [shown, who] of [[false, host], [true, { ...host, maintenance: undefined }], [true, { ...host, access: 'shared' as const }], [true, { ...host, online: false }]] as const) {
      await render(<MachineStatusPanel host={who} service={service(machineStatus)} visible={shown} />);
    }
    await tick(30_000);
    expect(machineStatus).not.toHaveBeenCalled();
  });
  it('stops reading when the panel goes away', async () => {
    vi.useFakeTimers();
    const machineStatus = vi.fn(async () => maintenanceFixture.status);
    const view = await render(<MachineStatusPanel host={host} service={service(machineStatus)} visible />);
    await tick(0);
    const calls = machineStatus.mock.calls.length;
    await unmount(view);
    await tick(60_000);
    expect(machineStatus).toHaveBeenCalledTimes(calls);
  });
  it('keeps the last figures when a read fails, says so, and tries again later', async () => {
    vi.useFakeTimers();
    let fail = false;
    const machineStatus = vi.fn(async () => { if (fail) throw new Error('away'); return maintenanceFixture.status; });
    const view = await render(<MachineStatusPanel host={host} service={service(machineStatus)} visible />);
    await tick(0);
    fail = true;
    await tick(WATCH_INTERVAL_MS);
    expect(view.textContent).toContain('away');
    expect(view.querySelector('[data-metric="cpu"]')?.textContent).toBe('82%');
    fail = false;
    await tick(10_000);
    expect(view.textContent).not.toContain('away');
  });
});
