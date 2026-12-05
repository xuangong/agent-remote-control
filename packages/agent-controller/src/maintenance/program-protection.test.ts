import { describe, expect, it } from 'vitest';
import type { ProcessRow } from '../host-processes.js';
import { controllerKin, programVerdict } from './program-protection.js';

const CONTROLLER = 500;
const row = (pid: number, command: string, extra: Partial<ProcessRow> = {}): ProcessRow => ({ pid, ppid: 1, cpu: 0, memory: 10, command, owner: '501', started: 1000, ...extra });
const verdict = (platform: NodeJS.Platform, members: ProcessRow[], table: ProcessRow[] = members, trackedPids: number[] = []) =>
  programVerdict(members, { platform, controllerPid: CONTROLLER, table: [row(CONTROLLER, '/usr/local/bin/node', { ppid: 400 }), row(400, '/bin/zsh', { ppid: 300 }), ...table], trackedPids });

describe('the controller and its kin', () => {
  it('is the Controller, everything under it, the sessions it tracks and everything above it', () => {
    const table = [row(CONTROLLER, 'node', { ppid: 400 }), row(400, 'zsh', { ppid: 300 }), row(300, 'Terminal', { ppid: 1 }), row(1, 'launchd', { ppid: 0 }), row(501, 'claude', { ppid: CONTROLLER }), row(502, 'helper', { ppid: 501 }), row(900, 'bystander'), row(901, 'detached-session'), row(902, 'its-child', { ppid: 901 })];
    const { trees, ancestors } = controllerKin(table, CONTROLLER, [901]);
    expect([...trees].sort()).toEqual([CONTROLLER, 501, 502, 901, 902].sort());
    expect([...ancestors].sort()).toEqual([1, 300, 400]);
  });
  it('survives a table with a parent loop', () => {
    const { ancestors } = controllerKin([row(CONTROLLER, 'node', { ppid: 7 }), row(7, 'a', { ppid: 8 }), row(8, 'b', { ppid: 7 })], CONTROLLER, []);
    expect([...ancestors].sort()).toEqual([7, 8]);
  });
});

describe('what is never ended: pid 1, the kernel and the system, on each platform', () => {
  it.each([
    ['darwin', row(1, '/sbin/launchd')], ['darwin', row(0, 'kernel_task')], ['darwin', row(88, '/System/Library/PrivateFrameworks/SkyLight.framework/Resources/WindowServer')],
    ['darwin', row(89, '/System/Library/CoreServices/loginwindow.app/Contents/MacOS/loginwindow')], ['darwin', row(90, '/usr/libexec/trustd')], ['darwin', row(91, '/somewhere/WindowServer')], ['darwin', row(92, 'launchd')],
    ['win32', row(4, 'System', { owner: 's0' })], ['win32', row(300, 'csrss.exe')], ['win32', row(301, 'wininit.exe')], ['win32', row(302, 'winlogon.exe')], ['win32', row(303, 'services.exe')],
    ['win32', row(304, 'lsass.exe')], ['win32', row(305, 'smss.exe')], ['win32', row(306, 'svchost.exe', { path: 'C:\\Windows\\System32\\svchost.exe' })], ['win32', row(307, 'x.exe', { path: 'c:\\WINDOWS\\system32\\x.exe' })],
    ['linux', row(1, 'systemd')], ['linux', row(10, 'init')], ['linux', row(2, 'kthreadd')], ['linux', row(11, 'systemd')], ['linux', row(12, 'kworker/0:1', { ppid: 2 })],
  ] as const)('refuses a group with %s %j in it', (platform, member) => {
    expect(verdict(platform, [row(900, 'Chrome'), member])).toMatchObject({ ok: false, code: 'program_protected' });
  });
  it('does not mistake an ordinary program of the same platform for a system one', () => {
    expect(verdict('darwin', [row(900, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')])).toEqual({ ok: true });
    expect(verdict('win32', [row(900, 'chrome.exe', { path: 'C:\\Program Files\\Google\\Chrome\\chrome.exe' })])).toEqual({ ok: true });
    expect(verdict('linux', [row(900, 'chrome')])).toEqual({ ok: true });
  });
});

describe('what is the Controller\'s', () => {
  it('refuses a group holding the Controller, a process under it, a session it tracks or a process above it', () => {
    for (const member of [row(CONTROLLER, 'node'), row(600, 'node', { ppid: CONTROLLER }), row(901, 'claude'), row(300, 'Terminal', { ppid: 1 }), row(400, 'zsh')]) {
      const table = [member, row(600, 'node', { ppid: CONTROLLER }), row(300, 'Terminal', { ppid: 1 }), row(901, 'claude')];
      expect(verdict('linux', [row(900, 'node'), member], table, [901])).toMatchObject({ ok: false, code: 'program_controller' });
    }
  });
});

describe('what is another user\'s', () => {
  it('refuses a group with a process of a user other than the Controller\'s', () => {
    expect(verdict('darwin', [row(900, 'Chrome'), row(901, 'Chrome', { owner: '0' })])).toMatchObject({ ok: false, code: 'program_other_user' });
  });
  it('refuses a process whose user is unknown', () => {
    expect(verdict('linux', [row(900, 'Chrome', { owner: undefined })])).toMatchObject({ ok: false, code: 'program_other_user' });
  });
  it('compares Windows sessions the same way', () => {
    const table = [row(CONTROLLER, 'node.exe', { owner: 's1', ppid: 400 })];
    expect(programVerdict([row(900, 'a.exe', { owner: 's2' })], { platform: 'win32', controllerPid: CONTROLLER, table, trackedPids: [] })).toMatchObject({ code: 'program_other_user' });
  });
});

describe('what only warns', () => {
  it.each(['GlobalProtect', 'Tailscale', 'AnyConnect', 'TeamViewer', 'OpenVPN Connect', 'Cloudflare WARP'])('allows %s and warns that it may cut the connection', name => {
    expect(verdict('darwin', [row(900, `/Applications/${name}.app/Contents/MacOS/${name}`)])).toEqual({ ok: true, warns: 'connection' });
  });
  it('does not warn for a program that only has a similar word in it', () => {
    expect(verdict('darwin', [row(900, '/Applications/Warpaint.app/Contents/MacOS/Warpaint')])).toEqual({ ok: true });
  });
  it('still refuses a protected one that is also a connection program', () => {
    expect(verdict('darwin', [row(900, '/System/Library/CoreServices/Screen Sharing.app/Contents/MacOS/Screen Sharing')])).toMatchObject({ ok: false, code: 'program_protected' });
  });
});
