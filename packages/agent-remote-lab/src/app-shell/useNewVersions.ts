/**
 * The running workbench's part in moving to a new build (new-version.ts): it lends its writes in flight and its recovery records, and
 * a Relay answer this page cannot read demands the update.
 */
import { useEffect } from 'react';
import type { RemoteAgentTransport, RemoteProtocolObservation, RemoteTransportDiagnostic } from '@orchardworks/agent-client';
import { flushRecoveryWrites } from '../kernel/recovery-writes.js';
import { workspaceWritesInFlight } from '../kernel/workspace-access.js';
import { demandNewVersion, lendWorkbenchState } from './register.js';

/** A Relay answer that says this page is behind: one the public protocol rejects, or one naming another protocol version. */
export function relayIsAhead(diagnostic: RemoteTransportDiagnostic): boolean {
  return diagnostic.code === 'invalid_wire_body' || diagnostic.code === 'incompatible_protocol_version';
}
export function relayRefusesVersion(observation: RemoteProtocolObservation): boolean {
  const message = observation.message;
  return observation.direction === 'inbound' && message.type === 'protocol_error' && message.payload.code === 'incompatible_protocol_version';
}

export function useNewVersions(transport: Pick<RemoteAgentTransport, 'onDiagnostic' | 'onProtocolMessage'>): void {
  useEffect(() => lendWorkbenchState({ writesInFlight: workspaceWritesInFlight, saveState: () => flushRecoveryWrites() }), []);
  useEffect(() => {
    const stops = [
      transport.onDiagnostic?.(diagnostic => { if (relayIsAhead(diagnostic)) demandNewVersion(); }),
      transport.onProtocolMessage?.(observation => { if (relayRefusesVersion(observation)) demandNewVersion(); }),
    ];
    return () => { for (const stop of stops) stop?.(); };
  }, [transport]);
}
