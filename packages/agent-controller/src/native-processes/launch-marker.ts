import { createHash } from 'node:crypto';

/**
 * Launch marker: the environment variable every native session CLI this Controller spawns carries, so a later pass can tell its own children, and the
 * children an earlier run of the same Controller left behind, from every other process, by parent pid and marker and never by name.
 *
 * Contract.
 * - M1 The value is `<controller>:<launch>`: `controller` names the Controller's state directory (the same on every run of one installation, different
 *   for two Controllers on one machine), `launch` names this run. Both are short, URL-safe and hold no path or secret.
 * - M2 `parseLaunchMarker` reads a value back and gives undefined for anything else, so a foreign or malformed value is never taken for ours.
 * - M3 The variable's name has no `AGENT_HOST_` or `AGENT_REMOTE_` prefix, which the native environment sanitizer removes.
 *
 * Pure apart from `launchMarkerFor`, which reads the clock and the pid it is given.
 */
export const NATIVE_LAUNCH_VARIABLE = 'ORCHARD_NATIVE_LAUNCH';
/** The Controller's own environment carries the marker to the provider registrations under this name; the sanitizer keeps it from every child. */
export const NATIVE_LAUNCH_SETTING = 'AGENT_HOST_NATIVE_LAUNCH';

export interface LaunchMarker { controller: string; launch: string }

const PART = /^[a-z0-9.-]{1,40}$/;

export function formatLaunchMarker(marker: LaunchMarker): string { return `${marker.controller}:${marker.launch}`; }

export function parseLaunchMarker(value: string | undefined): LaunchMarker | undefined {
  if (!value) return undefined;
  const [controller, launch, extra] = value.split(':');
  return extra === undefined && controller && launch && PART.test(controller) && PART.test(launch) ? { controller, launch } : undefined;
}

/** M1: the marker of a Controller run, from its state directory, its pid and its start time. */
export function launchMarkerFor(stateDirectory: string, pid: number, startedAt: number): LaunchMarker {
  return { controller: createHash('sha256').update(stateDirectory).digest('hex').slice(0, 12), launch: `${pid}.${startedAt.toString(36)}` };
}
