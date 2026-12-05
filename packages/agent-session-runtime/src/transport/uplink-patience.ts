/**
 * How long the Controller's uplink waits before it calls a connection dead.
 *
 * A loaded machine answers late, not never: a handshake that takes ten seconds and a heartbeat that sits behind a stalled event loop
 * are slow connections, and ending them only makes the Host flap. Real failure detection stays bounded: a Relay that went silent is
 * dropped after two heartbeat intervals and one acknowledgement timeout (75 s at the Relay's 30 s and 15 s), a registration that
 * never completes after at most 60 s.
 *
 * Contract:
 * - `registrationTimeoutFor(base, failures)` is the time the handshake and registration of the next connection may take: `base`
 *   for a first attempt, doubled for each consecutive failed attempt, at most four times `base` and never over 60 s. A registered
 *   connection resets `failures` to zero, which is the caller's counter.
 * - `heartbeatSilenceMs(heartbeat)` is how long the Relay may go without a heartbeat: one beat may be missed.
 * - `lateTimer` says a timer fired so long after its due time that the event loop was stalled meanwhile, so what the Relay sent is still
 *   waiting to be read and the silence is not evidence.
 */
export const REGISTRATION_TIMEOUT_MS = 15_000;
export const REGISTRATION_TIMEOUT_CAP_MS = 60_000;
/** A timer this late means the process did not run for that long. */
export const STALL_TOLERANCE_MS = 2_000;

export function registrationTimeoutFor(base: number, failures: number): number {
  return Math.min(REGISTRATION_TIMEOUT_CAP_MS, base * 2 ** Math.min(Math.max(0, failures), 2));
}

export function heartbeatSilenceMs(heartbeat: { intervalMs: number; timeoutMs: number }): number {
  return heartbeat.intervalMs * 2 + heartbeat.timeoutMs;
}

export function lateTimer(dueAt: number, firedAt: number): boolean {
  return firedAt - dueAt > STALL_TOLERANCE_MS;
}
