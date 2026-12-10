import { spawn as spawnProcess } from 'node:child_process';

/**
 * The browser runs that keep a Mac's display awake: WebKit on macOS leaks IOSurface memory held by the kernel when it draws while the
 * display sleeps, which ends in a swap storm and pages that never finish loading
 * (docs/current/agent-remote/components/test-routing.md, "The display stays awake during browser runs").
 */
export const DISPLAY_AWAKE_MODES = ['components', 'preview-browser', 'e2e-flows', 'native-browser', 'live-cache-browser'];

/**
 * Holds a display and idle sleep assertion (`caffeinate -d -i`) for as long as the process `pid` lives; `-w` releases it when that
 * process exits, however it exits. `-u` alone only wakes the display once and lets it sleep again. Elsewhere nothing happens.
 * Returns the caffeinate child, or undefined when nothing was started.
 */
export function keepDisplayAwake({ pid = process.pid, platform = process.platform, spawn = spawnProcess } = {}) {
  if (platform !== 'darwin') return undefined;
  const child = spawn('caffeinate', ['-d', '-i', '-w', String(pid)], { stdio: 'ignore', detached: true });
  // A Mac without caffeinate still runs the tests; only the assertion is missing.
  child.on('error', error => process.stderr.write(`caffeinate did not start, so the display may sleep: ${error.message}\n`));
  child.unref();
  return child;
}
