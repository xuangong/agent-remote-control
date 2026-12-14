import { createContext } from 'react';
import type { ConnectionView } from './connection-title.js';

/** This device's link to the service while it is down: the words a sidebar says and what it offers. */
export interface DeviceLinkNotice {
  readonly state: 'sign_in' | 'offline';
  readonly signIn: { readonly href: string; onClick(): void };
  retry(): void;
}
/**
 * The page's one connection indicator (design decision 5). The gateway knows the link; a sidebar on screen claims the
 * indicator for its foot, and a page with no sidebar on screen shows it at its top instead.
 */
export interface DeviceLink {
  readonly notice?: DeviceLinkNotice;
  /** Claims the indicator while `shown`; returns the release. */
  claim(shown: boolean): () => void;
  /** The connection state the title of every screen shows within about a second, while the link is down (`connection-title.ts`). */
  readonly connection?: ConnectionView;
  /**
   * The page has not been live since it loaded: its activity channel has not opened yet, with a network and no sign-in asked for. What it shows
   * of a Host or a session comes from reads no live link confirmed, so a top bar says "Connecting…" rather than an offline word (connection-title T13).
   */
  readonly opening?: true;
  /** A top bar on screen claims the connection title for its own title while `shown`; the gateway shows it over the page otherwise. */
  claimTitle(shown: boolean): () => void;
}
export const DeviceLinkContext = createContext<DeviceLink | undefined>(undefined);
