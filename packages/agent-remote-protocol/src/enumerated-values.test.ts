import { readFileSync } from 'node:fs';
import { Type } from '@sinclair/typebox';
import { expect, it } from 'vitest';
import { decodeClientMessage, decodeServerMessage, decodeSessionChannelServerMessage, decodeSessionChannelServerMessageStrictly } from './codec.js';
import { sessionStateWithBackground } from './session-states.js';
import { activityAcceptedAt0356, statesFrameAcceptedAt0358 } from './testing/old-readers.js';
import { checkTolerant, dropUnknown, ENUM_VALUE_MAX_LENGTH, UNSUPPORTED, withFallback } from './tolerant-read.js';
import { UNKNOWN_SCOPE_DENIAL } from './interactions.js';
import { decodeRemoteHostUplinkMessage, encodeRemoteHostUplinkMessage, RemoteHostHeartbeat } from './remote-host-uplink.js';
import { frameWith, objectAtMark, sampleAt, valueAtMark, WIRE_READERS, wireEnums } from './testing/wire-enums.js';
import { SessionSuccessionReplay } from './session-succession-replay.js';
import { SuccessionRecord } from './session-succession.js';

// Enumerated values (protocol.md): a reader reads a value a newer sender added to a closed set as the set's declared fallback, and never refuses the frame.
const states = (state: string) => ({ protocolVersion: '1.8.0', type: 'session_states', states: [{ hostId: 'h', providerId: 'codex', nativeSessionId: 's', state, ageMs: 0 }] });
const activity = (status: string, extra: Record<string, unknown> = {}) => ({ protocolVersion: '1.8.0', type: 'message', subscriptionId: 1,
  message: { protocolVersion: '1.8.0', type: 'agent_activity', payload: { agentId: 'a', status, ...extra } } });

it('reads a session state a later Relay adds as idle, and keeps the frame', () => {
  expect(decodeSessionChannelServerMessage(JSON.stringify(states('hibernating')))).toMatchObject({ status: 'ok', value: { states: [{ state: 'idle' }] } });
  expect(decodeSessionChannelServerMessage(JSON.stringify(states('background')))).toMatchObject({ status: 'ok', value: { states: [{ state: 'background' }] } });
  // A value of the set stays as it is; anything that is not a non-empty string is still refused.
  expect(decodeSessionChannelServerMessage(JSON.stringify(states('waiting')))).toMatchObject({ status: 'ok', value: { states: [{ state: 'waiting' }] } });
  expect(decodeSessionChannelServerMessage(JSON.stringify(states(''))).status).toBe('rejected');
  expect(decodeSessionChannelServerMessage(JSON.stringify({ ...states('x'), states: [{ ...states('x').states[0], state: 7 }] })).status).toBe('rejected');
  // The Relay checks the records it keeps strictly: an unknown state there is a fault, not a fallback.
  expect(decodeSessionChannelServerMessageStrictly(JSON.stringify(states('hibernating'))).status).toBe('rejected');
});

it('reads an agent status a later sender adds as idle, and keeps the frame', () => {
  expect(decodeSessionChannelServerMessage(JSON.stringify(activity('sleeping')))).toMatchObject({ status: 'ok', value: { message: { payload: { status: 'idle' } } } });
});

it('takes the fallback from the set itself, and refuses a fallback the set does not hold', () => {
  const set = withFallback(Type.Union([Type.Literal('a'), Type.Literal('b')]), 'b');
  const schema = Type.Object({ value: set }, { additionalProperties: false });
  expect(checkTolerant(schema, { value: 'c' })).toBe(true);
  expect(dropUnknown(schema, { value: 'c' })).toEqual({ value: 'b' });
  expect(dropUnknown(schema, { value: 'a' })).toEqual({ value: 'a' });
  expect(() => withFallback(Type.Union([Type.Literal('a')]), 'z')).toThrow();
});

it('reads a value as unknown only when no variant names it for that field: one another variant names refuses the frame', () => {
  const respond = (response: Record<string, unknown>) => JSON.stringify({ protocolVersion: '1.8.0', type: 'interaction_response',
    payload: { agentId: 'a', requestId: 'r', submissionId: 's', operationId: '00000000-0000-4000-8000-000000000002', response } });
  // No response names `navigate`: a later page's action, read as the most cautious one.
  expect(decodeClientMessage(respond({ kind: 'external_action', action: 'navigate' }))).toMatchObject({ status: 'ok', value: { payload: { response: { kind: 'external_action', action: 'decline' } } } });
  expect(decodeClientMessage(respond({ kind: 'plan_approval', action: 'approve_with_edits' }))).toMatchObject({ status: 'ok', value: { payload: { response: { kind: 'plan_approval', action: 'reject' } } } });
  // A form names `submit`, and an allow without its scope is an allow: neither is read as a decline or a deny.
  expect(decodeClientMessage(respond({ kind: 'external_action', action: 'submit' })).status).toBe('rejected');
  expect(decodeClientMessage(respond({ kind: 'tool_approval', decision: 'allow' })).status).toBe('rejected');
});

// Fallbacks fail closed (protocol.md, "Enumerated values"): an unknown term of a grant refuses the grant, an unknown action or method reads as
// UNSUPPORTED, which its reader refuses, and an unknown state never reads as success.
const respondWith = (response: Record<string, unknown>) => JSON.stringify({ protocolVersion: '1.8.0', type: 'interaction_response',
  payload: { agentId: 'a', requestId: 'r', submissionId: 's', operationId: '00000000-0000-4000-8000-000000000002', response } });
it('reads an approval whose scope it does not know as a denial that says why, never as a narrower approval', () => {
  expect(decodeClientMessage(respondWith({ kind: 'tool_approval', decision: 'allow', scope: 'forever' }))).toMatchObject({ status: 'ok',
    value: { payload: { response: { kind: 'tool_approval', decision: 'deny', message: UNKNOWN_SCOPE_DENIAL } } } });
  expect(decodeClientMessage(respondWith({ kind: 'permission_approval', decision: 'allow', scope: 'workspace' }))).toMatchObject({ status: 'ok',
    value: { payload: { response: { kind: 'permission_approval', decision: 'deny' } } } });
  // A known scope still allows.
  expect(decodeClientMessage(respondWith({ kind: 'tool_approval', decision: 'allow', scope: 'session' }))).toMatchObject({ status: 'ok',
    value: { payload: { response: { kind: 'tool_approval', decision: 'allow', scope: 'session' } } } });
});
it('reads an action or method it does not know as unsupported, never as another one', () => {
  const control = { protocolVersion: '1.8.0', type: 'session_control_request', payload: { agentId: 'a', requestId: 'r', revision: 'v', action: 'release' } };
  expect(decodeClientMessage(JSON.stringify(control))).toMatchObject({ status: 'ok', value: { payload: { action: UNSUPPORTED } } });
  const rpc = { uplinkVersion: 2, type: 'rpc_request', requestId: 'r', method: 'DELETE', path: '/remote/session/rename', body: '{}' };
  expect(decodeRemoteHostUplinkMessage(JSON.stringify(rpc))).toMatchObject({ status: 'ok', value: { method: UNSUPPORTED } });
  expect(encodeRemoteHostUplinkMessage({ ...rpc, method: UNSUPPORTED } as never).status).toBe('rejected');
});
it('treats a value longer than the cap as unknown, and keeps only its fallback', () => {
  const huge = `hibernating-${'x'.repeat(ENUM_VALUE_MAX_LENGTH * 512)}`;
  const read = decodeSessionChannelServerMessage(JSON.stringify(states(huge)));
  expect(read).toMatchObject({ status: 'ok', value: { states: [{ state: 'idle' }] } });
  expect(JSON.stringify(read).length).toBeLessThan(1000);
});

it('a page built before the background state refuses it, which is why only pages that ask for it get it (old readers)', () => {
  expect(statesFrameAcceptedAt0358(states('idle'))).toBe(true);
  expect(statesFrameAcceptedAt0358(states('background'))).toBe(false);
  expect(activityAcceptedAt0356(activity('idle').message)).toBe(true);
  expect(activityAcceptedAt0356(activity('idle', { backgroundTasks: 1 }).message)).toBe(false);
});

// The shared fixture of the activity frame's count (conversation-column V28): the Relay's journal stream and the Controller's session wire produce these
// payloads from these runtimes, and the page reads them as these activities (relay-core `journal-session-stream.test.ts`, agent-session-runtime
// `session-wire.test.ts`, agent-client `remote-activity-client.test.ts`).
const backgroundFixture = JSON.parse(readFileSync(new URL('./fixtures/agent-activity-background.v1.json', import.meta.url), 'utf8')) as {
  negotiate: Record<string, unknown>; sequence: Array<{ name: string; payload: { status: string; backgroundTasks?: number }; activity: string }>; invalid: Array<Record<string, unknown>>;
};
const activityMessage = (payload: Record<string, unknown>) => JSON.stringify({ protocolVersion: '1.8.0', type: 'agent_activity', payload: { agentId: 'a', ...payload } });

it('decodes the activity frame with its count of background tasks, and reads each as the fixture says, 2 to 1 to none included', () => {
  expect(decodeClientMessage(JSON.stringify(backgroundFixture.negotiate)).status).toBe('ok');
  for (const step of backgroundFixture.sequence) {
    const decoded = decodeServerMessage(activityMessage(step.payload));
    expect(decoded, step.name).toMatchObject({ status: 'ok', value: { payload: step.payload } });
    expect(sessionStateWithBackground(step.payload.status, step.payload.backgroundTasks), step.name).toBe(step.activity);
  }
});

it('refuses a count that is not a whole number from 1 to 1000', () => {
  for (const payload of backgroundFixture.invalid) expect(decodeServerMessage(activityMessage(payload)).status, JSON.stringify(payload)).toBe('rejected');
});

// Every closed set of strings in every frame a page, the Relay or a Controller reads declares a fallback, and its reader reads a value the set
// does not name, short or long, as that fallback and keeps the frame (protocol.md, "Enumerated values").
// Values a sample cannot take from the schema alone, because their fields must agree: a heartbeat times out before its next beat, and a committed
// succession's replay is checked whole (session-succession-replay.ts).
const ref = (nativeSessionId: string) => ({ controllerId: 'installation', providerId: 'fixture', nativeSessionId });
const workspace = { controllerId: 'installation', canonicalCwd: '/workspace' };
const request = { operationId: 'op', roleId: 'role', expectedRevision: 1, from: ref('A') };
const committedReplay = { version: 1, projection: { version: 1, role: { id: 'role', revision: 2, origin: ref('A'), current: ref('B'), workspace },
  receipt: { ...request, to: ref('B'), phase: 'committed', committedRevision: 2, startedAt: 'now', updatedAt: 'now',
    prepared: { ...request, to: ref('B'), workspace, associationRevision: 1, participants: [{ relationId: 'r', kind: 'side', before: ref('S'), after: ref('T') }],
      capture: { epoch: 'e', seq: 1, capturedAt: 'now' } } } },
  from: { hostId: 'host', providerId: 'fixture', nativeSessionId: 'A' }, to: { hostId: 'host', providerId: 'fixture', nativeSessionId: 'B' } };
const SAMPLES = new Map<object, unknown>([[RemoteHostHeartbeat, { intervalMs: 30_000, timeoutMs: 10_000 }], [SessionSuccessionReplay, committedReplay]]);
// A committed succession is evidence its reader checks by meaning: its receipt's phase is `committed` and it holds no `resumePhase`, so any
// other value there, known or not, refuses the frame for what it says, not for its set. Its other sets read as every set does.
const CHECKED_BY_MEANING = new Set<object>([SuccessionRecord.properties.phase, SuccessionRecord.properties.resumePhase]);
const LATER_VALUE = 'value-a-later-sender-added';
const LONG_VALUE = `long-${'x'.repeat(995)}`, HUGE_VALUE = `huge-${'x'.repeat(65_531)}`;
for (const reader of WIRE_READERS) {
  it(`reads every closed set of ${reader.name} with its fallback, keeping the frame`, () => {
    const faults: string[] = [];
    for (const entry of wireEnums(reader.schema)) {
      const where = `${entry.values.join('|')} at /${entry.path.join('/')}`;
      if (entry.fallback === undefined) { faults.push(`${where}: no fallback`); continue; }
      if (CHECKED_BY_MEANING.has(entry.set)) continue;
      const frame = sampleAt(reader.schema, entry.path, SAMPLES);
      if (frame === undefined) { faults.push(`${where}: no sample frame`); continue; }
      for (const value of entry.values) {
        const read = reader.decode(frameWith(frame, value));
        if (read.status !== 'ok') { faults.push(`${where}: the known value ${value} is refused: ${JSON.stringify(read.issues[0])}`); continue; }
        if (valueAtMark(frame, read.value) !== value) faults.push(`${where}: the known value ${value} reads as ${String(valueAtMark(frame, read.value))}`);
      }
      for (const value of [LATER_VALUE, LONG_VALUE, HUGE_VALUE]) {
        const read = reader.decode(frameWith(frame, value));
        if (read.status !== 'ok') faults.push(`${where}: an unknown value of ${value.length} characters is refused`);
        else if (entry.refusal) {
          if (JSON.stringify(objectAtMark(frame, read.value)) !== JSON.stringify(entry.refusal({}))) faults.push(`${where}: an unknown value of ${value.length} characters reads as ${JSON.stringify(objectAtMark(frame, read.value))}, not its refusal`);
        } else if (valueAtMark(frame, read.value) !== entry.fallback) faults.push(`${where}: an unknown value of ${value.length} characters reads as ${String(valueAtMark(frame, read.value))}, not ${entry.fallback}`);
      }
    }
    expect(faults).toEqual([]);
  });
}
