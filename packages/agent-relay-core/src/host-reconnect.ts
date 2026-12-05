import type { Host } from './broker-types.js';

/**
 * Whether a Host that lost its uplink is still expected back.
 *
 * Contract: a Host whose connection just ended carries `reconnectUntil`, the end of its grace (`RECONNECT_GRACE_MS` after the end,
 * unless its access ended or its credential was refused, which give none). It is `reconnecting` from then until it registers again
 * or the grace passes; after that it is plainly offline. A connected Host and an uninstalled one are never reconnecting. The rule
 * reads the clock only through its argument, so no timer is needed to end the grace.
 */
export const RECONNECT_GRACE_MS = 30_000;
/** How long a request that needs a reconnecting Host waits for it before it answers `host_reconnecting`. */
export const RECONNECT_WAIT_MS = 5_000;

export function isReconnecting(host: Pick<Host, 'reconnectUntil' | 'ready' | 'uninstalledAt'>, at: number): boolean {
  return host.ready !== true && host.uninstalledAt === undefined && host.reconnectUntil !== undefined && at < host.reconnectUntil;
}
