import { NATIVE_LAUNCH_VARIABLE } from './launch-marker.js';

/**
 * Process markers: the launch marker each of a few processes carries in its environment, read with fixed arguments.
 *
 * Contract.
 * - macOS: one `ps -E -ww -o pid=,command= -p <pids>` per 100 pids; the environment follows the arguments, so the last `ORCHARD_NATIVE_LAUNCH=` of a
 *   line is taken. Linux: `/proc/<pid>/environ`. Windows: no markers, so nothing there is ever taken for this Controller's.
 * - A process that cannot be read has no marker. Only the marker's value is kept; nothing else of an environment leaves this function.
 *
 * Ports: platform, a command runner, a file reader.
 */
export interface ProcessMarkerPorts {
  platform: NodeJS.Platform;
  run(command: string, args: readonly string[]): Promise<string>;
  readFile(path: string): Promise<string>;
}

const BATCH = 100;
const pattern = new RegExp(`(?:^|\\s)${NATIVE_LAUNCH_VARIABLE}=(\\S+)`, 'g');

export function parseMarkerLines(output: string): Map<number, string> {
  const markers = new Map<number, string>();
  for (const line of output.split('\n')) {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (!match) continue;
    const values = [...match[2]!.matchAll(pattern)].map(found => found[1]!);
    if (values.length) markers.set(Number(match[1]), values.at(-1)!);
  }
  return markers;
}

export async function readProcessMarkers(ports: ProcessMarkerPorts, pids: readonly number[]): Promise<Map<number, string>> {
  const wanted = [...new Set(pids.filter(pid => Number.isSafeInteger(pid) && pid > 1))];
  const markers = new Map<number, string>();
  if (!wanted.length) return markers;
  if (ports.platform === 'darwin') {
    for (let at = 0; at < wanted.length; at += BATCH) {
      const output = await ports.run('ps', ['-E', '-ww', '-o', 'pid=,command=', '-p', wanted.slice(at, at + BATCH).join(',')]).catch(() => '');
      for (const [pid, value] of parseMarkerLines(output)) markers.set(pid, value);
    }
  } else if (ports.platform === 'linux') {
    await Promise.all(wanted.map(async pid => {
      const environ = await ports.readFile(`/proc/${pid}/environ`).catch(() => '');
      const entry = environ.split('\0').find(item => item.startsWith(`${NATIVE_LAUNCH_VARIABLE}=`));
      if (entry) markers.set(pid, entry.slice(NATIVE_LAUNCH_VARIABLE.length + 1));
    }));
  }
  return markers;
}
