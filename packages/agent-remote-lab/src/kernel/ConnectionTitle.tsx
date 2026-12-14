import { useContext, useLayoutEffect } from 'react';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import { DeviceLinkContext } from './device-link.js';
import type { ConnectionView } from './connection-title.js';

/**
 * The one top-bar indicator of the connection: "Waiting for network…" or "Connecting…" with a turning mark, in the title of the
 * screen on screen. A top bar that claims it shows it in its own title; otherwise the gateway shows it over the top of the page.
 */
export function ConnectionTitle({ connection }: { connection: Pick<ConnectionView, 'state'> }) {
  const t = useTranslate();
  return <span className="lab-connection-title" role="status" data-connection={connection.state}>
    <span className="lab-connection-mark" aria-hidden="true" />
    {connectionWords(connection.state, t)}
  </span>;
}

/** The only words the page has for its connection being down; every surface that names it says these. */
export function connectionWords(state: ConnectionView['state'] | undefined, t: ReturnType<typeof useTranslate>): string {
  return t(state === 'waiting_network' ? 'connection.waitingForNetwork' : 'connection.connecting');
}

/** Claims the connection title for a top bar while it is on screen; returns the connection while it is down. */
export function useConnectionTitle(shown = true): ConnectionView | undefined {
  const link = useContext(DeviceLinkContext);
  useLayoutEffect(() => link?.claimTitle(shown), [link?.claimTitle, shown]);
  return link?.connection;
}

/** The page's one connection source, read by a surface that shows a live status without showing the connection itself; empty while the link is up. */
export function useConnection(): ConnectionView | undefined {
  return useContext(DeviceLinkContext)?.connection;
}

/** Whether the page has not been live since it loaded (`DeviceLink.opening`), for a top bar that would otherwise say an offline word. */
export function useLinkOpening(): boolean {
  return useContext(DeviceLinkContext)?.opening === true;
}
