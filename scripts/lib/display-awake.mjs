import { spawn as spawnProcess } from 'node:child_process';

/**
 * The browser runs that keep a Mac's display awake: while the display sleeps, WebKit on macOS leaks IOSurface memory held by the kernel
 * and some page loads never send their request (docs/current/agent-remote/components/test-routing.md, T2 and T3).
 */
export const DISPLAY_AWAKE_MODES = ['components', 'preview-browser', 'e2e-flows', 'native-browser', 'live-cache-browser'];

/**
 * Wakes the display if it already sleeps (`-u`, declaring the user active) and holds display and idle sleep off (`-d -i`) for as long
 * as the process `pid` lives; `-w` releases both when that process exits, however it exits. `-d` alone leaves a sleeping display
 * asleep, and `-u` alone lets it sleep again. Elsewhere nothing happens.
 * Returns the caffeinate child, or undefined when nothing was started.
 */
export function keepDisplayAwake({ pid = process.pid, platform = process.platform, spawn = spawnProcess } = {}) {
  if (platform !== 'darwin') return undefined;
  const child = spawn('caffeinate', ['-d', '-i', '-u', '-w', String(pid)], { stdio: 'ignore', detached: true });
  // A Mac without caffeinate still runs the tests; only the assertion is missing.
  child.on('error', error => process.stderr.write(`caffeinate did not start, so the display may sleep: ${error.message}\n`));
  child.unref();
  return child;
}
