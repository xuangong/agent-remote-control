import { describe, expect, it } from 'vitest';
import { endProcessGroup } from './end-group.js';
import { formatLaunchMarker, launchMarkerFor, parseLaunchMarker } from './launch-marker.js';
import { parseMarkerLines, readProcessMarkers } from './process-markers.js';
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
  it('ends at once what an earlier run of this Controller left behind, and an orphan of this run past the grace', () => {
    expect(plan([{ pid: 601, ppid: 1, started: NOW }, { pid: 602, ppid: 777, started: NOW }], { 601: earlier, 602: earlier }).end)
      .toEqual([{ pid: 601, why: 'orphan' }, { pid: 602, why: 'orphan' }]);
    expect(plan([{ pid: 603, ppid: 1, started: NOW - GRACE }], { 603: mine }).end).toEqual([{ pid: 603, why: 'orphan' }]);
    expect(plan([{ pid: 603, ppid: 1, started: NOW }], { 603: mine }).end).toEqual([]);
    // An earlier run's child whose parent carries the same marker goes with its parent's group.
    expect(plan([{ pid: 700, ppid: 1, started: NOW }, { pid: 701, ppid: 700, started: NOW }], { 700: earlier, 701: earlier }).end).toEqual([{ pid: 700, why: 'orphan' }]);
  });
  it('ends at once what an earlier run left behind and a Linux subreaper adopted, and leaves an orphan of this run with a live parent', () => {
    // The killed Controller's CLI was adopted by `systemd --user` (pid 900, no marker), which runs on: it is still the earlier run's orphan.
    expect(plan([{ pid: 900, ppid: 1, started: NOW }, { pid: 901, ppid: 900, started: NOW }], { 901: earlier }).end).toEqual([{ pid: 901, why: 'orphan' }]);
    expect(plan([{ pid: 900, ppid: 1, started: NOW }, { pid: 902, ppid: 900, started: NOW - GRACE }], { 902: mine }).end).toEqual([]);
    expect(plan([{ pid: 900, ppid: 1, started: NOW }, { pid: 903, ppid: 900, started: NOW }], { 903: other }).end).toEqual([]);
  });
  it('leaves a foreign Claude alone, wherever it runs: one with no marker is never this Controller\'s, however old or parentless', () => {
    // The owner's own `claude` in a terminal, one adopted by a subreaper, and one whose terminal closed: no launch marker, so none is chosen.
    const rows = [{ pid: 900, ppid: 1, started: 0 }, { pid: 910, ppid: 800, started: 0 }, { pid: 911, ppid: 900, started: 0 }, { pid: 912, ppid: 1, started: 0 }, { pid: 913, ppid: 4321, started: 0 }];
    expect(plan(rows, {}).end).toEqual([]);
    // A malformed or foreign value in the variable is no marker of this Controller either.
    expect(planReconcile({ rows, markers: new Map([[911, 'aaaaaaaaaaaa'], [912, 'aaaaaaaaaaaa:3000.k0:x'], [913, 'AAAAAAAAAAAA:3000.k0']]), controllerPid: CONTROLLER, marker: mine,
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
    let table!: (rows: ReconcileRow[]) => void;
    const registry = createNativeProcessRegistry(), ended: number[] = [];
    const reconciler = createNativeReconciler({ controllerPid: CONTROLLER, marker: mine, registry, now: () => NOW, graceMs: GRACE,
      rows: () => new Promise(resolve => { table = resolve; }), markers: async () => new Map([[601, formatLaunchMarker(earlier)]]),
      end: async pid => { ended.push(pid); return 'terminated'; }, schedule: () => () => {} });
    await reconciler.earlierRunEnded();
    reconciler.start();
    let over = false;
    void reconciler.earlierRunEnded().then(() => { over = true; });
    await Promise.resolve();
    expect(over).toBe(false);
    table([{ pid: 601, ppid: 1, started: 0 }]);
    await reconciler.earlierRunEnded();
    expect(ended).toEqual([601]);
  });
  it('reads every marker on its first pass, so it ends an earlier run\'s CLI a subreaper adopted, and only the candidates\' after it', async () => {
    const registry = createNativeProcessRegistry(), ended: number[] = [], asked: number[][] = [];
    let scheduled!: () => void;
    const rows: ReconcileRow[] = [{ pid: 900, ppid: 1, started: 0 }, { pid: 901, ppid: 900, started: 0 }, { pid: 902, ppid: 1, started: 0 }];
    const reconciler = createNativeReconciler({ controllerPid: CONTROLLER, marker: mine, registry, now: () => NOW, graceMs: GRACE,
      rows: async () => rows.filter(row => !ended.includes(row.pid)),
      markers: async pids => { asked.push([...pids]); return new Map(pids.filter(pid => pid === 901).map(pid => [pid, formatLaunchMarker(earlier)] as const)); },
      end: async pid => { ended.push(pid); return 'terminated'; }, schedule: pass => { scheduled = pass; return () => {}; } });
    reconciler.start();
    await reconciler.earlierRunEnded();
    expect(ended).toEqual([901]);
    expect(asked[0]).toEqual([900, 901, 902]);
    scheduled();
    await reconciler.pass();
    expect(asked[1]).toEqual([900, 902]);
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
