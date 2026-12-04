// Test support: the shared protocol fixture of the maintenance records, read as the page receives them.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DiagnosticsBundle, HostActionEntry, MachineStatus } from '@orchardworks/agent-remote-protocol';

interface MaintenanceFixture { status: MachineStatus; history: { entries: HostActionEntry[] }; bundle: DiagnosticsBundle; restartAccepted: { operationId: string; supervisor: 'launchd'; startedAt: number } }
export const maintenanceFixture: MaintenanceFixture = JSON.parse(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../../../agent-remote-protocol/src/fixtures/host-maintenance.v1.json'), 'utf8'));
export const lowMemoryStatus = (): MachineStatus => ({ ...maintenanceFixture.status, memory: { total: 16_000_000_000, used: 15_200_000_000, free: 800_000_000 },
  others: { ...maintenanceFixture.status.others, rss: 9_290_000_000 } });
