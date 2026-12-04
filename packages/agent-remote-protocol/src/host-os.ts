import type { HostEnvironment } from './host-environment.js';

/**
 * The operating system of a Host, in the terms a person or a task chooses a computer by.
 *
 * Contract: pure reads of the environment a Controller reported. `family` is one of three; a Host that reported no environment
 * (an older Controller, never connected) or runs something else has none. `version` is the readable one when it can be derived
 * from the kernel release (macOS from Darwin, Windows 10 or 11 from the build) and is left out otherwise.
 */
export const HOST_OS_FAMILIES = ['macos', 'linux', 'windows'] as const;
export type HostOsFamily = typeof HOST_OS_FAMILIES[number];
export interface HostOs { family: HostOsFamily; name: string; version?: string; arch: string; wsl?: true }

export const isHostOsFamily = (value: unknown): value is HostOsFamily => (HOST_OS_FAMILIES as readonly unknown[]).includes(value);

const FAMILY: Record<string, HostOsFamily> = { darwin: 'macos', linux: 'linux', win32: 'windows' };

function readableVersion(family: HostOsFamily, release: string): string | undefined {
  if (family === 'macos') {
    const darwin = Number(/^(\d+)\./.exec(release)?.[1]);
    // Darwin 20 is macOS 11 up to Darwin 24 (macOS 15); macOS 26 is Darwin 25.
    if (Number.isInteger(darwin) && darwin >= 20) return String(darwin >= 25 ? darwin + 1 : darwin - 9);
  }
  if (family === 'windows') {
    const build = Number(/^\d+\.\d+\.(\d+)/.exec(release)?.[1]);
    if (Number.isInteger(build) && build >= 10240) return build >= 22000 ? '11' : '10';
  }
  return undefined;
}

export function hostOsOf(environment: Pick<HostEnvironment, 'os' | 'wsl'> | undefined): HostOs | undefined {
  const family = environment ? FAMILY[environment.os.platform] : undefined;
  if (!environment || !family) return undefined;
  const version = readableVersion(family, environment.os.release);
  return { family, name: environment.os.name, ...(version ? { version } : {}), arch: environment.os.arch, ...(environment.wsl === true ? { wsl: true as const } : {}) };
}

/** "macOS 26", "Windows 11", "Ubuntu (WSL)". */
export function hostOsLabel(os: HostOs): string {
  return `${os.name}${os.version ? ` ${os.version}` : ''}${os.wsl ? ' (WSL)' : ''}`;
}
