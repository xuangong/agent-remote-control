import type { DiagnosticsBundle, HostActionEntry, MachineStatus } from '@orchardworks/agent-remote-protocol';
import fixture from '../../../../agent-remote-protocol/src/fixtures/host-maintenance.v1.json';

/** The frozen maintenance records of the protocol, typed, for the page's tests and fixture pages. */
export const maintenanceFixture = fixture as unknown as { status: MachineStatus; history: { entries: HostActionEntry[] }; bundle: DiagnosticsBundle; restartAccepted: { operationId: string; supervisor: 'launchd'; startedAt: number } };
export const lowMemoryStatus = (): MachineStatus => ({ ...maintenanceFixture.status, memory: { total: 16_000_000_000, used: 15_200_000_000, free: 800_000_000 } });
