import { readFileSync } from 'node:fs';
import { Type } from '@sinclair/typebox';
import { expect, it } from 'vitest';
import { decodeClientMessage, decodeServerMessage, decodeSessionChannelServerMessage, decodeSessionChannelServerMessageStrictly } from './codec.js';
import { sessionStateWithBackground } from './session-states.js';
import { activityAcceptedAt0356, statesFrameAcceptedAt0358 } from './testing/old-readers.js';
import { checkTolerant, dropUnknown, withFallback } from './tolerant-read.js';

// Enumerated values (protocol.md): a page reads a value a newer Relay added to a closed set as the set's declared fallback, and never refuses the frame.
const states = (state: string) => ({ protocolVersion: '1.8.0', type: 'session_states', states: [{ hostId: 'h', providerId: 'codex', nativeSessionId: 's', state, ageMs: 0 }] });
const activity = (status: string, extra: Record<string, unknown> = {}) => ({ protocolVersion: '1.8.0', type: 'message', subscriptionId: 1,
  message: { protocolVersion: '1.8.0', type: 'agent_activity', payload: { agentId: 'a', status, ...extra } } });

it('reads a session state a later Relay adds as idle, and keeps the frame', () => {
  expect(decodeSessionChannelServerMessage(JSON.stringify(states('hibernating')))).toMatchObject({ status: 'ok', value: { states: [{ state: 'idle' }] } });
  expect(decodeSessionChannelServerMessage(JSON.stringify(states('background')))).toMatchObject({ status: 'ok', value: { states: [{ state: 'background' }] } });
  // A value of the set stays as it is; anything that is not a short string is still refused.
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
