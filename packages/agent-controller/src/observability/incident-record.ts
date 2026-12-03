import { cleanSessionIncident, isSessionIncident, SESSION_INCIDENT_MAX_BYTES, type SessionIncident, type PendingWaitRecord, type SessionStageRecord } from '@orchardworks/agent-remote-protocol';

/**
 * Incident record: the facts of a failed or hung request, put into the one shape the protocol allows.
 *
 * Contract.
 * - R1 A record holds the fields of `SessionIncident` and nothing else: every field is copied by name from what the Controller gathered, and what is not
 *   in the schema (a prompt, a message, a tool's input or output, an environment value, a credential, an argument list) is dropped, whatever the
 *   gatherer put there.
 * - R2 A string is cut to 200 characters (a path to 400) and a list to its bound, so a record is always valid.
 * - R3 A record is at most `SESSION_INCIDENT_MAX_BYTES`: past it the timeline is cut, then the optional facts one at a time, the biggest first.
 */
export type IncidentDraft = Omit<SessionIncident, 'version' | 'repeats' | 'stages' | 'timeline' | 'pendingWaits' | 'uplinkDisconnects'> & {
  stages?: readonly SessionStageRecord[]; timeline?: SessionIncident['timeline']; pendingWaits?: readonly PendingWaitRecord[]; uplinkDisconnects?: SessionIncident['uplinkDisconnects'];
};

const cutStrings = (value: unknown, key?: string): unknown => {
  if (typeof value === 'string') return value.length > (key === 'path' ? 400 : 200) ? value.slice(0, key === 'path' ? 400 : 200) : value;
  if (Array.isArray(value)) return value.map(item => cutStrings(item));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, cutStrings(item, name)]));
  return value;
};
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
const OPTIONAL = ['otherWriters', 'extensions', 'nativeProcess', 'session', 'provider'] as const;

export function buildIncident(draft: IncidentDraft): SessionIncident {
  const raw = { version: 1 as const, repeats: 0, stages: [], timeline: [], pendingWaits: [], uplinkDisconnects: [], ...draft };
  let record = cutStrings(cleanSessionIncident(raw)) as SessionIncident;
  const bound = (list: unknown[] | undefined, max: number) => list?.slice(0, max) ?? [];
  record = { ...record, stages: bound(record.stages, 24) as SessionIncident['stages'], timeline: bound(record.timeline, 40) as SessionIncident['timeline'],
    pendingWaits: bound(record.pendingWaits, 20) as SessionIncident['pendingWaits'], uplinkDisconnects: bound(record.uplinkDisconnects, 20) as SessionIncident['uplinkDisconnects'] };
  const valid = (value: SessionIncident) => isSessionIncident(value) && bytes(value) <= SESSION_INCIDENT_MAX_BYTES;
  if (valid(record)) return record;
  record = { ...record, timeline: [] };
  for (const name of [...OPTIONAL].sort((a, b) => bytes(record[b] ?? 0) - bytes(record[a] ?? 0))) {
    if (valid(record)) return record;
    const { [name]: _dropped, ...rest } = record; record = rest as SessionIncident;
  }
  if (valid(record)) return record;
  throw new Error('An incident record could not be made valid.');
}
