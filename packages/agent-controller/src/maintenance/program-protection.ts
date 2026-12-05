import { basename } from 'node:path';
import type { ProcessRow } from '../host-processes.js';

/**
 * Program protection: which program groups `end-program` refuses and which it only warns about. The whole list lives here.
 *
 * Contract.
 * - `controllerKin(table, controllerPid, trackedPids)` returns `trees`, the Controller, everything under it and each tracked session with everything under it, and `ancestors`, every process
 *   above the Controller (the shell and terminal that started it, or its service manager). Ending any of them ends the Controller or a session it keeps, so they are the actions of `end-process` or `restart`.
 * - `programVerdict(members, context)` is `{ ok: true }` or `{ ok: true, warns: 'connection' }` or a refusal `{ ok: false, code, reason }`, checked in this order for the whole group; one member is enough:
 *   1. `program_protected`: pid 0 or 1 and the kernel; macOS WindowServer, loginwindow, launchd, kernel_task and anything under `/System/` or `/usr/libexec/`; Windows System, Registry, csrss, wininit,
 *      winlogon, services, lsass, smss and anything in `C:\Windows\System32` or `SysWOW64`; Linux init, systemd, kthreadd and kernel threads (pid 2 and its children).
 *   2. `program_controller`: a member in the Controller's trees or ancestors.
 *   3. `program_other_user`: a member whose owner is not the Controller's, or is unknown.
 * - A group that passes is allowed, with `warns: 'connection'` when its name is a VPN or remote-access program: ending it may cut the owner's own connection to the computer.
 *
 * Ports: none; pure functions over the process table.
 */
export type ProgramVerdict =
  | { ok: true; warns?: 'connection' }
  | { ok: false; code: 'program_protected' | 'program_controller' | 'program_other_user'; reason: string };

export interface ProtectionContext { platform: NodeJS.Platform; controllerPid: number; table: readonly ProcessRow[]; trackedPids: readonly number[] }

const DARWIN_NAMES = new Set(['windowserver', 'loginwindow', 'launchd', 'kernel_task']);
const DARWIN_PREFIXES = ['/System/', '/usr/libexec/'];
const WINDOWS_NAMES = new Set(['system', 'registry', 'system idle process', 'csrss', 'wininit', 'winlogon', 'services', 'lsass', 'smss']);
const WINDOWS_SYSTEM_PATH = /^[a-z]:\/windows\/(system32|syswow64)\//;
const LINUX_NAMES = new Set(['init', 'systemd', 'kthreadd']);
/** Names (lower case) of VPN and remote-access programs, matched as whole words of the program's name. */
const CONNECTION_NAMES = ['globalprotect', 'pangpa', 'pangps', 'openvpn', 'tailscale', 'tailscaled', 'wireguard', 'zerotier', 'anyconnect', 'vpnagentd', 'pulse secure', 'forticlient', 'nordvpn', 'expressvpn',
  'surfshark', 'protonvpn', 'cloudflare warp', 'warp-svc', 'teamviewer', 'anydesk', 'splashtop', 'rustdesk', 'parsec', 'jump desktop', 'chrome remote desktop', 'remotedesktop', 'mstsc', 'sshd', 'screensharing'];

const unix = (value: string) => value.replace(/\\/g, '/');
const stem = (value: string) => basename(unix(value)).replace(/\.exe$/i, '').toLowerCase();

export function controllerKin(table: readonly ProcessRow[], controllerPid: number, trackedPids: readonly number[]): { trees: Set<number>; ancestors: Set<number> } {
  const children = new Map<number, number[]>();
  for (const row of table) children.set(row.ppid, [...children.get(row.ppid) ?? [], row.pid]);
  const trees = new Set<number>();
  const stack = [controllerPid, ...trackedPids];
  while (stack.length) {
    const pid = stack.pop()!;
    if (trees.has(pid)) continue;
    trees.add(pid);
    stack.push(...children.get(pid) ?? []);
  }
  const parent = new Map(table.map(row => [row.pid, row.ppid]));
  const ancestors = new Set<number>();
  for (let pid = parent.get(controllerPid); pid !== undefined && pid > 0 && !ancestors.has(pid) && pid !== controllerPid; pid = parent.get(pid)) ancestors.add(pid);
  return { trees, ancestors };
}

function isSystemProcess(row: ProcessRow, platform: NodeJS.Platform): boolean {
  if (row.pid <= 1) return true;
  const full = unix(row.path ?? row.command), name = stem(row.command);
  if (platform === 'darwin') return DARWIN_NAMES.has(name) || DARWIN_PREFIXES.some(prefix => full.startsWith(prefix));
  if (platform === 'win32') return WINDOWS_NAMES.has(name) || WINDOWS_SYSTEM_PATH.test(full.toLowerCase());
  return LINUX_NAMES.has(name) || row.pid === 2 || row.ppid === 2;
}

/** The name of a program as a person sees it: the app bundle on macOS, otherwise the executable. */
function programWords(members: readonly ProcessRow[]): string[] {
  return members.map(member => {
    const bundle = /\/([^/]+)\.app\//.exec(unix(member.command));
    return (bundle ? bundle[1]! : stem(member.command)).toLowerCase();
  });
}
const warnsOfConnection = (members: readonly ProcessRow[]) => programWords(members).some(word => CONNECTION_NAMES.some(name => word === name || word.replace(/[^a-z0-9]+/g, ' ').split(' ').includes(name)));

export function programVerdict(members: readonly ProcessRow[], context: ProtectionContext): ProgramVerdict {
  if (members.some(member => isSystemProcess(member, context.platform))) return { ok: false, code: 'program_protected', reason: 'This program is part of the system and cannot be ended from here.' };
  const { trees, ancestors } = controllerKin(context.table, context.controllerPid, context.trackedPids);
  if (members.some(member => trees.has(member.pid) || ancestors.has(member.pid))) return { ok: false, code: 'program_controller', reason: 'This program holds the Controller or a session it runs. End a session process with end-process, or restart the Controller.' };
  const owner = context.table.find(row => row.pid === context.controllerPid)?.owner;
  if (owner === undefined || members.some(member => member.owner !== owner)) return { ok: false, code: 'program_other_user', reason: 'This program has processes that belong to another user.' };
  return warnsOfConnection(members) ? { ok: true, warns: 'connection' } : { ok: true };
}
