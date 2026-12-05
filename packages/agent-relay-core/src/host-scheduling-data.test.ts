import { describe, expect, it } from 'vitest';
import type { HostStatus, HostSummary } from '@orchardworks/agent-remote-protocol';
import type { Host } from './broker-types.js';
import { chooseHost } from './host-choice.js';
import { createHostPlaces } from './host-places.js';
import { placeSummary, sessionLines } from './host-place-summary.js';
import { RELAY_SOCKET_OPEN } from './transport.js';

/** Hosts whose Controllers answer with a status that also holds other programs, a user name and command lines, as a careless Controller might. */
const FOREIGN = ['SecretProject.exe', 'ZoomLauncher', 'alice-laptop', '/Users/alice/.ssh', 'mysql --password=hunter2', 'Spotify', 'Chrome Helper', 'chrome-for-alice'];
const GIB = 1024 ** 3;
const summary = (extra: Partial<HostSummary> = {}): HostSummary => ({
  sampledAt: 1_000, now: { cpu: 0.123, memory: { used: 6 * GIB, total: 16 * GIB }, swap: { used: 0, total: 2 * GIB }, loadAverage: [1.1, 1.2, 1.3] },
  trend: { samples: 30, spanMs: 870_000, cpu: { min: 0.05, avg: 0.1234, max: 0.4 }, memory: { min: 0.35, avg: 0.37, max: 0.4 }, direction: 'steady' },
  sessions: { count: 2, cpu: 0.55, memory: 800_000_000, top: [{ providerId: 'claude', nativeSessionId: 's1', title: 'Fix login', cpu: 0.5, memory: 600_000_000 }, { providerId: 'codex', nativeSessionId: 's2', cpu: 0.05, memory: 200_000_000 }] },
  stability: { drops1h: { total: 0, byReason: [] }, drops24h: { total: 2, byReason: [{ reason: 'socket_closed', count: 2 }] }, lastDropAt: 500 }, ...extra });
const status = (extra: Partial<HostStatus> = {}): HostStatus => ({ sampledAt: 1_000, sessions: { running: 2, waiting: 0, idle: 0, failed: 0 }, cpu: { cores: 8, usage: 0.12 }, memory: { total: 16 * GIB, used: 6 * GIB },
  processes: FOREIGN.map(label => ({ kind: 'session' as const, label, cpu: 1, memory: 9 })).sort((a, b) => b.memory - a.memory), summary: summary(), ...extra });
const host = (id: string, extra: Partial<Host> = {}) => ({ id, name: id, providers: [{ providerId: 'claude' }], tasks: 1, hostStatus: true, hostSummary: true, ready: true, socket: { readyState: RELAY_SOCKET_OPEN },
  environment: { detectedAt: 1, os: { platform: 'win32', name: 'Windows', arch: 'x64', release: '10.0.22631', version: '11' }, wsl: false, container: false, shell: { name: 'alice-shell', source: 'account' },
    shells: [], browsers: [{ id: 'chrome-for-alice', name: 'Chrome Helper', status: 'found' }], vscode: { status: 'unknown' }, node: 'v22.0.0', cpuModel: 'Spotify CPU' }, ...extra }) as unknown as Host;
const asked: string[] = [];
function places(hosts: Host[], answer: (host: Host) => { status: number; value: unknown }, now = () => 1_000) {
  const rpc = async (target: Host, _method: string, path: string) => { asked.push(`${target.id} ${path}`); const result = path.startsWith('/remote/host-status') ? answer(target) : { status: 404, value: {} }; return { status: result.status, body: JSON.stringify(result.value) }; };
  return createHostPlaces({ hosts: () => hosts, rpc: rpc as never, now });
}

describe('list_hosts with scheduling data', () => {
  it('shows each Host its aggregate now, 15 minute trend, Controller sessions and stability, with shares rounded', async () => {
    const [listed] = await places([host('office-windows')], () => ({ status: 200, value: status() })).list();
    expect(listed).toMatchObject({
      now: { cpu: 0.12, memory: { used: 6 * GIB, total: 16 * GIB }, swap: { used: 0, total: 2 * GIB }, loadAverage: [1.1, 1.2, 1.3] },
      trend15m: { minutes: 15, cpu: { min: 0.05, avg: 0.12, max: 0.4 }, memory: { min: 0.35, avg: 0.37, max: 0.4 }, direction: 'steady' },
      controllerSessions: { count: 2, cpu: 0.55, memory: 800_000_000 },
      stability: { drops1h: { total: 0, byReason: [] }, drops24h: { total: 2, byReason: [{ reason: 'socket_closed', count: 2 }] }, lastDropAt: 500 } });
    expect(listed).not.toHaveProperty('sessions.top');
  });
  it('keeps the payload of a Host under 1 KB without workspaces, and does not grow with the Controller sessions', async () => {
    const many = summary({ sessions: { count: 40, cpu: 9, memory: 9e9, top: Array.from({ length: 16 }, (_, index) => ({ providerId: 'claude', nativeSessionId: `s${index}`, title: 'T'.repeat(120), cpu: 0.5, memory: 1e8 })) } });
    const [one] = await places([host('h')], () => ({ status: 200, value: status({ summary: many }) })).list();
    expect(JSON.stringify(one).length).toBeLessThan(1024);
    const [plain] = await places([host('h')], () => ({ status: 200, value: status({ summary: summary() }) })).list();
    expect(JSON.stringify(one).length - JSON.stringify(plain).length).toBeLessThan(30);
  });
  it('shows a reconnecting Host as reconnecting in its stability, and an older Controller without a summary as it was', async () => {
    const back = host('back', { ready: false, reconnectUntil: 5_000 } as Partial<Host>);
    const [reconnecting] = await places([back], () => ({ status: 200, value: status() })).list();
    expect(reconnecting).toMatchObject({ reconnecting: true, stability: { reconnecting: true } });
    expect(reconnecting).not.toHaveProperty('trend15m');
    const old = status(); delete old.summary;
    const [legacy] = await places([host('old')], () => ({ status: 200, value: old })).list();
    expect(legacy).toMatchObject({ load: 'idle' });
    expect(legacy).not.toHaveProperty('stability');
  });
  it('leaves the trend out until the Controller has enough samples', async () => {
    const young = summary(); delete young.trend;
    const [listed] = await places([host('young')], () => ({ status: 200, value: status({ summary: young }) })).list();
    expect(listed).not.toHaveProperty('trend15m');
    expect(listed).toHaveProperty('controllerSessions');
  });
});

describe('which Controllers are asked for the summary', () => {
  it('asks only a Controller that said it keeps one, since an older one drops its connection on that path', async () => {
    asked.length = 0;
    await places([host('new'), host('old', { hostSummary: undefined } as Partial<Host>)], () => ({ status: 200, value: status() })).list();
    expect(asked.filter(path => path.includes('host-status')).sort()).toEqual(['new /remote/host-status?summary=1', 'old /remote/host-status']);
  });
});

describe('what no bot ever sees of other programs', () => {
  const noForeign = (value: unknown) => { const text = JSON.stringify(value); for (const name of FOREIGN) expect(text).not.toContain(name); for (const word of ['password', 'hunter2', 'alice', 'Spotify', 'Chrome']) expect(text).not.toContain(word); };
  it('keeps every other program, command line and user name out of list_hosts', async () => {
    const listed = await places([host('a'), host('b')], () => ({ status: 200, value: status() })).list();
    expect(JSON.stringify(listed)).toContain('"trend15m"');
    noForeign(listed);
  });
  it('keeps them out of the reason an automatic choice gives', async () => {
    const listed = await places([host('a'), host('b')], () => ({ status: 200, value: status() })).list({ provider: 'claude' });
    const chosen = chooseHost(listed, { provider: 'claude' });
    expect(chosen.reason).toContain('CPU avg 12% over 15 min, steady');
    noForeign(chosen);
  });
  it('keeps them out of the detail read_host builds on, whole', async () => {
    const detail = await places([host('a')], () => ({ status: 200, value: status() })).detail('a');
    expect(detail?.summary).toEqual(summary());
    noForeign({ place: detail!.place, sessions: sessionLines(detail!.summary!, () => ({ by: 'Chief' })) });
  });
  it('refuses a summary that smuggles a field of its own, wholesale, rather than passing it on', async () => {
    const smuggled = status({ summary: { ...summary(), programs: FOREIGN } as never });
    const [listed] = await places([host('a')], () => ({ status: 200, value: smuggled })).list();
    expect(listed).not.toHaveProperty('programs');
    expect(listed).not.toHaveProperty('controllerSessions');
    noForeign(listed);
    const nested = status({ summary: summary({ sessions: { count: 1, cpu: 1, memory: 1, top: [{ providerId: 'claude', nativeSessionId: 's', cpu: 1, memory: 1, command: 'mysql --password=hunter2' } as never] } }) });
    noForeign(await places([host('a')], () => ({ status: 200, value: nested })).list());
  });
  it('builds its output field by field, so an extra field on a trusted shape does not pass', () => {
    const tainted = { ...summary(), now: { ...summary().now, processes: FOREIGN }, stability: { ...summary().stability, user: 'alice' } } as unknown as HostSummary;
    noForeign(placeSummary(tainted));
  });
});

describe('read_host session lines', () => {
  it('names each Controller session by its keeper, with provider, CPU and memory, and no other program', () => {
    const lines = sessionLines(summary(), (_provider, id) => id === 's1' ? { by: 'Chief' } : { by: 'work session of Chief', id: 'sub-1' });
    expect(lines).toEqual([{ title: 'Fix login', by: 'Chief', provider: 'claude', cpu: 0.5, memory: 600_000_000 }, { by: 'work session of Chief', provider: 'codex', cpu: 0.05, memory: 200_000_000, id: 'sub-1' }]);
  });
});
