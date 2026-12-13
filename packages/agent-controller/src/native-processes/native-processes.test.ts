import { describe, expect, it } from 'vitest';
import { endProcessGroup } from './end-group.js';
import { formatLaunchMarker, launchMarkerFor, parseLaunchMarker } from './launch-marker.js';
import { parseMarkerLines, readProcessMarkers } from './process-markers.js';
import { formatLedger, ledgerAfter, parseLedger, planEarlierRun } from './launch-ledger.js';
import { planReconcile, type ReconcileRow } from './reconcile.js';
import { createNativeReconciler } from './reconciler.js';
import { createNativeProcessRegistry } from './registry.js';

const CONTROLLER = 4000;
const mine = { controller: 'aaaaaaaaaaaa', launch: '4000.k1' };
const earlier = { controller: 'aaaaaaaaaaaa', launch: '3000.k0' };
const other = { controller: 'bbbbbbbbbbbb', launch: '4000.k1' };
const NOW = 10_000_000, GRACE = 600_000;

describe('the launch marker (M1 to M3)', () => {
  it('names the Controller by its state directory and the run by its pid and start, and reads back only its own shape', () => {
    const a = launchMarkerFor('/state/one', 42, 1_700_000_000_000), b = launchMarkerFor('/state/one', 43, 1_700_000_000_001), c = launchMarkerFor('/state/two', 42, 1_700_000_000_000);
    expect(a.controller).toBe(b.controller);
    expect(a.controller).not.toBe(c.controller);
    expect(a.launch).not.toBe(b.launch);
    expect(parseLaunchMarker(formatLaunchMarker(a))).toEqual(a);
    for (const bad of [undefined, '', 'x', 'a:b:c', 'A B:c', '/etc:passwd']) expect(parseLaunchMarker(bad)).toBeUndefined();
  });
});

describe('the registry (N1 to N4)', () => {
  it('lists every native process by kind, keeps a known session\'s start, and leaves servers to their own registration', () => {
    const registry = createNativeProcessRegistry();
    registry.register({ pid: 10, kind: 'server', purpose: 'OpenCode server', startedAt: 1 });
    registry.syncSessions([{ pid: 11, kind: 'session', purpose: 'claude session', providerId: 'claude', nativeSessionId: 's1', startedAt: 5 }]);
    registry.syncSessions([{ pid: 11, kind: 'session', purpose: 'claude session', providerId: 'claude', nativeSessionId: 's1', startedAt: 99 },
      { pid: 12, kind: 'one_shot', purpose: 'work triage', providerId: 'claude', nativeSessionId: 't1', startedAt: 7 }]);
    expect(registry.list().map(entry => [entry.pid, entry.kind, entry.startedAt])).toEqual([[10, 'server', 1], [11, 'session', 5], [12, 'one_shot', 7]]);
    expect(registry.counts()).toEqual({ session: 1, one_shot: 1, server: 1, helper: 0 });
    registry.syncSessions([]);
    expect(registry.counts()).toEqual({ session: 0, one_shot: 0, server: 1, helper: 0 });
  });
  it('counts releases by reason', () => {
    const registry = createNativeProcessRegistry();
    registry.countRelease('idle'); registry.countRelease('idle'); registry.countRelease('pressure', 3); registry.countRelease('budget', 0);
    expect(registry.releases()).toEqual({ idle: 2, budget: 0, pressure: 3, one_shot: 0, reconciled: 0, restart: 0 });
  });
});

describe('reconciliation (Q1 to Q4)', () => {
  const plan = (rows: ReconcileRow[], markers: Record<number, typeof mine>, registered: number[] = []) => planReconcile({ rows,
    markers: new Map(Object.entries(markers).map(([pid, marker]) => [Number(pid), formatLaunchMarker(marker)])), controllerPid: CONTROLLER, marker: mine, registered: new Set(registered), now: NOW, graceMs: GRACE });
  it('ends an untracked child of this run once it has run past the grace', () => {
    expect(plan([{ pid: 501, ppid: CONTROLLER, started: NOW - GRACE }], { 501: mine }).end).toEqual([{ pid: 501, why: 'untracked' }]);
    expect(plan([{ pid: 501, ppid: CONTROLLER, started: NOW - GRACE + 1 }], { 501: mine }).end).toEqual([]);
    expect(plan([{ pid: 501, ppid: CONTROLLER }], { 501: mine }).end).toEqual([]);
  });
  it('leaves a registered child, a child with no marker, and another Controller\'s child alone', () => {
    const old = NOW - 10 * GRACE;
    expect(plan([{ pid: 501, ppid: CONTROLLER, started: old }], { 501: mine }, [501]).end).toEqual([]);
    expect(plan([{ pid: 502, ppid: CONTROLLER, started: old }], {}).end).toEqual([]);
    expect(plan([{ pid: 503, ppid: CONTROLLER, started: old }, { pid: 504, ppid: 1, started: old }], { 503: other, 504: other }).end).toEqual([]);
    expect(plan([{ pid: CONTROLLER, ppid: 1, started: old }, { pid: 1, ppid: 0, started: old }], { [CONTROLLER]: earlier, 1: earlier }).end).toEqual([]);
  });
  it('never chooses a process that is not its own child, whatever marker it carries: tools inherit the CLI\'s environment (Q2)', () => {
    // An earlier run's CLI and a `nohup` gate a session started, each parentless or adopted by a subreaper (pid 900): the marker selects nothing.
    expect(plan([{ pid: 601, ppid: 1, started: 0 }, { pid: 602, ppid: 777, started: 0 }, { pid: 900, ppid: 1, started: 0 }, { pid: 901, ppid: 900, started: 0 }, { pid: 603, ppid: 1, started: 0 }],
      { 601: earlier, 602: earlier, 901: earlier, 603: mine }).end).toEqual([]);
  });
  it('leaves a foreign Claude alone, wherever it runs: one with no marker is never this Controller\'s, however old or parentless', () => {
    // The owner's own `claude` in a terminal, one adopted by a subreaper, one whose terminal closed, and one under this Controller with no marker.
    const rows = [{ pid: 900, ppid: 1, started: 0 }, { pid: 910, ppid: 800, started: 0 }, { pid: 911, ppid: 900, started: 0 }, { pid: 912, ppid: 1, started: 0 }, { pid: 913, ppid: CONTROLLER, started: 0 }];
    expect(plan(rows, {}).end).toEqual([]);
    // A malformed or foreign value in the variable is no marker of this Controller either.
    expect(planReconcile({ rows, markers: new Map([[911, 'aaaaaaaaaaaa'], [912, 'aaaaaaaaaaaa:3000.k0:x'], [913, 'AAAAAAAAAAAA:4000.k1']]), controllerPid: CONTROLLER, marker: mine,
      registered: new Set(), now: NOW, graceMs: GRACE }).end).toEqual([]);
  });
  it('drops registry entries whose process is gone', () => {
    expect(plan([{ pid: 501, ppid: CONTROLLER, started: NOW }], { 501: mine }, [501, 502]).gone).toEqual([502]);
  });
});

describe('the reconciler (P1, P2)', () => {
  function harness(rows: ReconcileRow[], markers: Record<number, typeof mine>) {
    const registry = createNativeProcessRegistry(), ended: number[] = [], logged: unknown[] = [];
    const reconciler = createNativeReconciler({ controllerPid: CONTROLLER, marker: mine, registry, now: () => NOW, graceMs: GRACE,
      rows: async () => rows.filter(row => !ended.includes(row.pid)),
      markers: async pids => new Map(pids.flatMap(pid => markers[pid] ? [[pid, formatLaunchMarker(markers[pid]!)] as const] : [])),
      end: async pid => { ended.push(pid); return 'terminated'; }, diagnostic: event => { logged.push(event); }, schedule: () => () => {} });
    return { registry, ended, logged, reconciler };
  }
  it('ends an untracked child, counts it and logs it, and forgets a registered process that is gone', async () => {
    const h = harness([{ pid: 501, ppid: CONTROLLER, started: 0 }, { pid: 502, ppid: CONTROLLER, started: 0 }], { 501: mine, 502: mine });
    h.registry.register({ pid: 502, kind: 'session', purpose: 'claude session', startedAt: 0 });
    h.registry.register({ pid: 503, kind: 'session', purpose: 'claude session', startedAt: 0 });
    await h.reconciler.pass();
    expect(h.ended).toEqual([501]);
    expect(h.reconciler.counts()).toEqual({ untracked: 1, orphan: 0, gone: 1, passes: 1 });
    expect(h.registry.releases().reconciled).toBe(1);
    expect(h.registry.list().map(entry => entry.pid)).toEqual([502]);
    expect(h.logged).toEqual([{ event: 'native_process_reconciled', pid: 501, why: 'untracked', outcome: 'terminated' }]);
  });
  it('says when the first pass, which ends what an earlier run left writing, is over (P4)', async () => {
    let table!: (rows: Map<number, number>) => void;
    const registry = createNativeProcessRegistry(), ended: number[] = [];
    const reconciler = createNativeReconciler({ controllerPid: CONTROLLER, marker: mine, registry, now: () => NOW, graceMs: GRACE,
      rows: async () => [], markers: async () => new Map(), end: async () => 'terminated', schedule: () => () => {},
      ledger: { read: async () => formatLedger([{ pid: 601, started: 5_000, launch: earlier.launch }]), write: async () => {},
        startTimes: () => new Promise(resolve => { table = resolve; }), endProcess: async pid => { ended.push(pid); return 'terminated'; } } });
    await reconciler.earlierRunEnded();
    reconciler.start();
    let over = false;
    void reconciler.earlierRunEnded().then(() => { over = true; });
    for (let turn = 0; turn < 20 && !table; turn += 1) await Promise.resolve();
    expect(over).toBe(false);
    table(new Map([[601, 5_000]]));
    await reconciler.earlierRunEnded();
    expect(ended).toEqual([601]);
  });
  it('leaves no child of this run when the Controller stops, registered or not, and nothing of another Controller', async () => {
    const h = harness([{ pid: 501, ppid: CONTROLLER, started: NOW }, { pid: 502, ppid: CONTROLLER, started: NOW }, { pid: 503, ppid: CONTROLLER, started: NOW }, { pid: 504, ppid: CONTROLLER, started: NOW }],
      { 501: mine, 502: mine, 503: other });
    h.registry.register({ pid: 502, kind: 'session', purpose: 'claude session', startedAt: 0 });
    expect(await h.reconciler.endChildren()).toBe(2);
    expect(h.ended).toEqual([501, 502]);
    expect(h.registry.releases().restart).toBe(2);
    expect(h.registry.list()).toEqual([]);
  });
});

describe('the launch ledger (R1 to R3)', () => {
  const entry = (pid: number, started: number, launch = earlier.launch) => ({ pid, started, launch });
  it('reads back only well-formed entries of a well-formed file', () => {
    expect(parseLedger(formatLedger([entry(601, 5_000)]))).toEqual([entry(601, 5_000)]);
    expect(parseLedger(undefined)).toEqual([]);
    expect(parseLedger('not json')).toEqual([]);
    expect(parseLedger(JSON.stringify({ entries: [entry(1, 5), entry(602, 0), { pid: 603, started: 7, launch: '../x' }, entry(604, 9)] }))).toEqual([entry(604, 9)]);
  });
  it('names only a recorded CLI of another run whose pid runs with exactly the recorded start time (R2)', () => {
    const recorded = [entry(601, 5_000), entry(602, 6_000), entry(603, 7_000), entry(604, 8_000, mine.launch)];
    // 601 is the recorded CLI; 602's pid was reused by a later process; 603 is gone; 604 is this run's; 700 (a `nohup` gate, a terminal claude) has no entry.
    expect(planEarlierRun(recorded, new Map([[601, 5_000], [602, 6_001], [604, 8_000], [700, 5_000]]), mine.launch)).toEqual([601]);
  });
  it('keeps this run\'s running CLIs and an earlier one that could not be ended, and drops the rest (R3)', () => {
    const next = ledgerAfter({ earlier: [entry(601, 5_000), entry(602, 6_000)], unended: new Set([601]), mine: new Map([[701, 9_000], [702, 9_500]]),
      started: new Map([[601, 5_000], [602, 6_000], [701, 9_000], [702, 9_999]]), launch: mine.launch });
    expect(next).toEqual([entry(601, 5_000), entry(701, 9_000, mine.launch)]);
  });
});

describe('the reconciler and its ledger (P3, P5)', () => {
  /** A machine: processes by pid with a start time, a parent and a marker, and the ledger file. */
  function machine(processes: Array<{ pid: number; ppid: number; started: number; marker?: typeof mine }>, file?: string) {
    const ended: number[] = [], groups: number[] = [];
    let ledger = file;
    const running = () => processes.filter(item => !ended.includes(item.pid));
    const registry = createNativeProcessRegistry();
    const reconciler = createNativeReconciler({ controllerPid: CONTROLLER, marker: mine, registry, now: () => NOW, graceMs: GRACE, schedule: () => () => {},
      rows: async () => running().map(({ pid, ppid, started }) => ({ pid, ppid, started })),
      markers: async pids => new Map(running().filter(item => pids.includes(item.pid) && item.marker).map(item => [item.pid, formatLaunchMarker(item.marker!)] as const)),
      end: async pid => { groups.push(pid); return 'terminated'; },
      ledger: { read: async () => ledger, write: async text => { ledger = text; },
        startTimes: async pids => new Map(running().filter(item => pids.includes(item.pid)).map(item => [item.pid, item.started] as const)),
        endProcess: async pid => { ended.push(pid); return 'terminated'; } } });
    return { reconciler, registry, ended, groups, ledger: () => parseLedger(ledger), processes };
  }
  it('ends at start the CLI a killed run recorded, alone, and leaves its nohup grandchild, a foreign claude and a reused pid running', async () => {
    const file = formatLedger([{ pid: 601, started: 5_000, launch: earlier.launch }, { pid: 602, started: 6_000, launch: earlier.launch }]);
    const m = machine([
      { pid: 900, ppid: 1, started: 1_000 }, // systemd --user, the subreaper that adopted the killed run's processes
      { pid: 601, ppid: 900, started: 5_000, marker: earlier }, // the recorded CLI
      { pid: 650, ppid: 900, started: 5_500, marker: earlier }, // a `nohup` gate the session started: it carries the CLI's environment
      { pid: 602, ppid: 1, started: 6_500, marker: earlier }, // the recorded pid, reused by a later process
      { pid: 680, ppid: 1, started: 2_000 }, // the owner's own claude in a terminal
    ], file);
    m.reconciler.start();
    await m.reconciler.earlierRunEnded();
    expect(m.ended).toEqual([601]);
    expect(m.groups).toEqual([]);
    expect(m.reconciler.counts().orphan).toBe(1);
    expect(m.ledger()).toEqual([]);
  });
  it('records each CLI it launches by pid and start time, keeps it across passes, and drops it once the pid runs another process', async () => {
    const m = machine([{ pid: 701, ppid: CONTROLLER, started: 9_000, marker: mine }, { pid: 702, ppid: CONTROLLER, started: 9_100, marker: mine }]);
    m.registry.register({ pid: 702, kind: 'session', purpose: 'claude session', startedAt: 0 });
    await m.reconciler.record([701]);
    expect(m.ledger()).toEqual([{ pid: 701, started: 9_000, launch: mine.launch }, { pid: 702, started: 9_100, launch: mine.launch }]);
    m.processes[0]!.started = 9_900;
    await m.reconciler.record();
    expect(m.ledger()).toEqual([{ pid: 702, started: 9_100, launch: mine.launch }]);
  });
});

describe('ending a process group (G1, G2)', () => {
  function processes(exitOn: 'SIGTERM' | 'SIGKILL' | 'never', groupSignals = true) {
    const sent: Array<[number, string]> = [];
    let alive = true;
    return { sent, ports: {
      kill(pid: number, signal: 'SIGTERM' | 'SIGKILL') { if (pid < 0 && !groupSignals) throw new Error('ESRCH'); sent.push([pid, signal]); if (exitOn === signal) alive = false; },
      alive: () => alive, delay: async () => {},
    } };
  }
  it('sends SIGTERM to the group and stops there when it exits', async () => {
    const p = processes('SIGTERM');
    expect(await endProcessGroup(p.ports, 900, 1000)).toBe('terminated');
    expect(p.sent).toEqual([[-900, 'SIGTERM']]);
  });
  it('sends SIGKILL to the group after the grace when SIGTERM is ignored', async () => {
    const p = processes('SIGKILL');
    expect(await endProcessGroup(p.ports, 900, 1000)).toBe('killed');
    expect(p.sent).toEqual([[-900, 'SIGTERM'], [-900, 'SIGKILL']]);
  });
  it('signals the pid alone when it leads no group, and says when even SIGKILL did not end it', async () => {
    const p = processes('never', false);
    expect(await endProcessGroup(p.ports, 900, 1000)).toBe('alive');
    expect(p.sent).toEqual([[900, 'SIGTERM'], [900, 'SIGKILL']]);
  });
  it('never signals a process that is gone or a pid under 2', async () => {
    const p = processes('SIGTERM');
    for (const pid of [0, 1, -5]) expect(await endProcessGroup(p.ports, pid, 1000)).toBe('exited');
    expect(p.sent).toEqual([]);
  });
});

describe('reading markers', () => {
  it('takes the last marker of each ps line, the environment after the arguments', () => {
    const output = '  501 /usr/bin/claude --resume x HOME=/u ORCHARD_NATIVE_LAUNCH=aaaaaaaaaaaa:4000.k1\n  502 /bin/sleep 5 PATH=/bin\n  503 node x.js ORCHARD_NATIVE_LAUNCH=fake ORCHARD_NATIVE_LAUNCH=bbbbbbbbbbbb:1.a\n';
    expect([...parseMarkerLines(output)]).toEqual([[501, 'aaaaaaaaaaaa:4000.k1'], [503, 'bbbbbbbbbbbb:1.a']]);
  });
  it('asks ps on macOS, /proc on Linux, and nothing on Windows', async () => {
    const runs: string[][] = [];
    const ports = (platform: NodeJS.Platform) => ({ platform, run: async (command: string, args: readonly string[]) => { runs.push([command, ...args]); return '  7 x ORCHARD_NATIVE_LAUNCH=a:b\n'; },
      readFile: async (path: string) => path === '/proc/7/environ' ? 'A=1\0ORCHARD_NATIVE_LAUNCH=c:d\0' : '' });
    expect([...await readProcessMarkers(ports('darwin'), [7, 1, 7])]).toEqual([[7, 'a:b']]);
    expect(runs).toEqual([['ps', '-E', '-ww', '-o', 'pid=,command=', '-p', '7']]);
    expect([...await readProcessMarkers(ports('linux'), [7, 8])]).toEqual([[7, 'c:d']]);
    expect([...await readProcessMarkers(ports('win32'), [7])]).toEqual([]);
  });
});
