// Test support: the shared protocol fixture of session incidents, read as the page receives it.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RelayRequestLeg, SessionIncident, SessionIncidentReport, SessionIncidentStats, SessionIncidentSummary } from '@orchardworks/agent-remote-protocol';

interface IncidentFixture { incident: SessionIncident; summary: SessionIncidentSummary; stats: SessionIncidentStats; leg: RelayRequestLeg; report: SessionIncidentReport }
export const incidentFixture: IncidentFixture = JSON.parse(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../../../agent-remote-protocol/src/fixtures/session-incident.v1.json'), 'utf8'));
