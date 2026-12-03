import { describe, expect, it } from 'vitest';
import { isSessionIncident, SESSION_INCIDENT_MAX_BYTES } from '@orchardworks/agent-remote-protocol';
import { buildIncident, type IncidentDraft } from './incident-record.js';

const base: IncidentDraft = { id: 'inc-m1abc2de-7f3a', trigger: 'open_failed', capturedAt: 1_796_300_000_000, code: 'resume_rejected', sessionRef: '9f86d081884c7d65',
  controller: { version: '0.3.26' }, machine: { loadAverage: [1, 1, 1], freeMemoryRatio: 0.2, controllerRssBytes: 1 } };

describe('incident record', () => {
  it('copies only the fields of the record and drops content a gatherer put beside them (R1)', () => {
    const draft = { ...base, prompt: 'SECRET PROMPT', toolInput: { command: 'rm -rf' }, env: { API_KEY: 'sk-123' }, credentials: 'token',
      session: { pendingInteractionIds: ['q1'], messages: ['hello'], env: { A: 'b' } },
      nativeProcess: { alive: true, pid: 7, children: [{ pid: 8, command: 'node', args: ['--token', 'x'] }], args: ['--secret'], env: { K: 'v' } } } as unknown as IncidentDraft;
    const record = buildIncident(draft);
    const text = JSON.stringify(record);
    for (const leaked of ['SECRET PROMPT', 'rm -rf', 'sk-123', 'token', '--secret', 'hello', '"env"', '"args"', 'prompt', 'toolInput', 'credentials', 'messages']) expect(text).not.toContain(leaked);
    expect(isSessionIncident(record)).toBe(true);
    expect(record.nativeProcess?.children).toEqual([{ pid: 8, command: 'node' }]);
  });
  it('cuts strings to 200 characters and lists to their bounds (R2)', () => {
    const record = buildIncident({ ...base, timeline: Array.from({ length: 80 }, (_, index) => ({ atMs: index, event: 'e'.repeat(500) })),
      uplinkDisconnects: Array.from({ length: 30 }, (_, index) => ({ at: index, reason: 'r' })), provider: { path: `/${'p'.repeat(900)}`, version: 'v'.repeat(300) } });
    expect(record.timeline).toHaveLength(40); expect(record.timeline[0]!.event).toHaveLength(200);
    expect(record.uplinkDisconnects).toHaveLength(20);
    expect(record.provider!.path).toHaveLength(400); expect(record.provider!.version).toHaveLength(200);
  });
  it('stays within the size cap by cutting the timeline and then the largest optional facts (R3)', () => {
    const children = Array.from({ length: 20 }, (_, index) => ({ pid: index + 1, command: 'c'.repeat(200) }));
    const writers = Array.from({ length: 20 }, (_, index) => ({ pid: index + 1, command: 'w'.repeat(200) }));
    const record = buildIncident({ ...base, timeline: Array.from({ length: 40 }, () => ({ atMs: 1, event: 'e'.repeat(200) })),
      pendingWaits: Array.from({ length: 20 }, () => ({ label: 'resume', startedAtMs: 1, ageMs: 1 })), nativeProcess: { alive: true, children }, otherWriters: writers,
      stages: Array.from({ length: 24 }, (_, index) => ({ name: `s${index}`, startedAtMs: 1, durationMs: 1, outcome: 'ok' as const })) });
    expect(Buffer.byteLength(JSON.stringify(record))).toBeLessThanOrEqual(SESSION_INCIDENT_MAX_BYTES);
    expect(record.code).toBe('resume_rejected');
    expect(isSessionIncident(record)).toBe(true);
  });
});
