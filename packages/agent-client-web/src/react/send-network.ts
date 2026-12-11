import { createContext } from 'react';
import type { sendState } from '@orchardworks/agent-client';

/** Whether this device can reach the Relay now, from the page's one connection state: a send waiting for it says so. */
export const SendNetworkContext = createContext<sendState.SendNetwork>('online');
