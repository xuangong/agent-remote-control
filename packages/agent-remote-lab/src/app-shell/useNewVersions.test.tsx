import { act } from 'react';
import { render, unmount } from '../test/setup.js';
import { renderHook } from '../test/render-hook.js';
import { afterEach, expect, it, vi } from 'vitest';
import type { RemoteProtocolObservation, RemoteTransportDiagnostic } from '@orchardworks/agent-client';
import { PROTOCOL_VERSION } from '@orchardworks/agent-remote-protocol';
import { useNewVersions } from './useNewVersions.js';
import { UpdateNotice, UPDATE_NOTICE_MS } from './UpdateNotice.js';

const lent = vi.hoisted(() => ({ state: undefined as undefined | { writesInFlight(): number; saveState(): void }, demands: 0 }));
vi.mock('./register.js', () => ({
  lendWorkbenchState: (state: typeof lent.state) => { lent.state = state; return () => { lent.state = undefined; }; },
  demandNewVersion: () => { lent.demands += 1; },
}));
afterEach(() => { lent.demands = 0; vi.useRealTimers(); });

function transport() {
  const diagnostics = new Set<(diagnostic: RemoteTransportDiagnostic) => void>();
  const observations = new Set<(observation: RemoteProtocolObservation) => void>();
  return {
    onDiagnostic: (listener: (diagnostic: RemoteTransportDiagnostic) => void) => { diagnostics.add(listener); return () => { diagnostics.delete(listener); }; },
    onProtocolMessage: (listener: (observation: RemoteProtocolObservation) => void) => { observations.add(listener); return () => { observations.delete(listener); }; },
    diagnose: (code: string) => { for (const listener of diagnostics) listener({ source: 'websocket', code, message: code, recoverable: true }); },
    refuse: (code: string, direction: 'inbound' | 'outbound' = 'inbound') => {
      for (const listener of observations) listener({ direction, channel: 'http', message: { protocolVersion: PROTOCOL_VERSION, type: 'protocol_error', payload: { code, message: code, recoverable: false } } as RemoteProtocolObservation['message'] });
    },
  };
}

it('lends the workbench\'s writes and records while it runs, and demands the new build when the Relay answers in a protocol it cannot read', async () => {
  const relay = transport();
  await renderHook(() => useNewVersions(relay));
  expect(lent.state?.writesInFlight()).toBe(0);
  relay.diagnose('connection_failed');
  relay.refuse('session_not_found');
  relay.refuse('incompatible_protocol_version', 'outbound');
  expect(lent.demands).toBe(0);
  relay.diagnose('invalid_wire_body');
  relay.diagnose('incompatible_protocol_version');
  relay.refuse('incompatible_protocol_version');
  expect(lent.demands).toBe(3);
  await unmount(document.body.lastElementChild as HTMLDivElement);
  expect(lent.state).toBeUndefined();
  relay.diagnose('invalid_wire_body');
  expect(lent.demands).toBe(3);
});

it('says in one line that a demanded update kept the drafts, and leaves; a quiet update or a launch says nothing', async () => {
  vi.useFakeTimers();
  const demanded = await render(<UpdateNotice reason="demanded" />);
  expect(demanded.querySelector('[role="status"]')?.textContent).toMatch(/new version|新版本/);
  await act(async () => { vi.advanceTimersByTime(UPDATE_NOTICE_MS); });
  expect(demanded.querySelector('[role="status"]')).toBeNull();
  expect((await render(<UpdateNotice reason="quiet" />)).textContent).toBe('');
  expect((await render(<UpdateNotice reason={undefined} />)).textContent).toBe('');
});
