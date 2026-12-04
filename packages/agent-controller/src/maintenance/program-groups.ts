import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import type { ProcessRow } from '../host-processes.js';

/**
 * Program groups: the processes of one program as one row, named by the program and nothing else.
 *
 * Contract.
 * - `programName(executable, platform)` is the name a person knows the program by. On macOS the outermost `.app` bundle of the executable path ("Google Chrome" for every helper inside it);
 *   otherwise the executable's base name without `.exe`. It is computed from the executable path or name alone: no argument, user name or directory outside a bundle name is ever read into it,
 *   because the process table is read with the executable column (`comm`) and never the command line.
 * - `groupPrograms(rows)` groups rows by that name and sums each group's rows with `count` processes; linear in the rows.
 * - `programKey(name, relation)` is the stable key of a group in a history: `a` and eight hexadecimal digits.
 * - `isSamplingCommand(executable)` is true for the commands this Controller runs to measure the machine, which never appear in its own list.
 *
 * Ports: none; pure functions.
 */
const SAMPLING = new Set(['ps', 'vm_stat', 'sysctl', 'powershell', 'powershell.exe']);

export function programName(executable: string, platform: NodeJS.Platform): string {
  if (platform === 'darwin') {
    const bundle = /^(.*?)\/([^/]+)\.app\//.exec(executable);
    if (bundle) return bundle[2]!;
  }
  return basename(executable.replace(/\\/g, '/')).replace(/\.exe$/i, '') || 'unknown';
}

export const isSamplingCommand = (executable: string): boolean => SAMPLING.has(basename(executable.replace(/\\/g, '/')).toLowerCase());

export function programKey(name: string, relation: string): string {
  return `a${createHash('sha1').update(`${relation}:${name}`).digest('hex').slice(0, 8)}`;
}

export interface ProgramGroup { name: string; rows: ProcessRow[] }
export function groupPrograms(rows: readonly ProcessRow[], platform: NodeJS.Platform): ProgramGroup[] {
  const groups = new Map<string, ProgramGroup>();
  for (const row of rows) {
    const name = programName(row.command, platform);
    const group = groups.get(name) ?? { name, rows: [] };
    group.rows.push(row);
    groups.set(name, group);
  }
  return [...groups.values()];
}
