import { nativeSessionRefKey } from '@orchardworks/agent-remote-protocol';
import type { ProviderObservation } from '@orchardworks/agent-provider-sdk';
import { describe, expect, it } from 'vitest';

import { BotTools } from '../bot-tools.js';
import { attachScripted, boundary, ScriptedSession } from '../test-utils/journal-scripted-session.js';
import { watchChainTurns } from './chain-turns.js';

/**
 * Seam: a bot's tool approval, answered through the session's manager. The person's choice "for this chain in this folder" is recorded on the Relay
 * before the adapter hears the ordinary allow once. When that record cannot be made, nothing reached the adapter, so the request must stay answerable.
 */
const ref = { controllerId: 'mac', providerId: 'fake', nativeSessionId: 'native' };
const REQUEST = 'turn-1:approval-0';
const observation = (event: ProviderObservation['event'], key: string): ProviderObservation => ({ type: 'observation', sourceKey: key, occurredAt: 1_725_000_000_000, delivery: 'live', event });
const approval = observation({ type: 'interaction_requested', provider: 'fake', turnId: 'turn-1', request: { kind: 'tool_approval', requestId: REQUEST, toolCallId: 'call-1', toolName: 'Bash',
  summary: 'Run a command', detail: { type: 'shell', command: 'echo $HOME' }, allowedDecisions: ['allow', 'deny'], allowScopes: ['once'] } }, 'approval');
const runtime = observation({ type: 'runtime_updated', provider: 'fake', runtimeInfo: { providerId: 'fake', sessionId: 'native', status: 'idle', cwd: '/repo', persistence: { providerId: 'fake', sessionId: 'native', opaque: '{}' } } }, 'runtime');
const person = observation({ type: 'timeline', provider: 'fake', item: { type: 'user_message', text: 'Fix it.', messageId: 'u1' } }, 'person');
const CHAIN = { kind: 'tool_approval', decision: 'allow', scope: 'policy', policyId: 'chain-folder' } as const;
const ONCE = { kind: 'tool_approval', decision: 'allow', scope: 'once' } as const;
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

async function botApproval(relay: { grantFails: boolean }) {
  const tools = new BotTools({ tasks: () => true, answer: async () => undefined,
    request: async call => { if (call.action === 'chain_approval' && call.grant && relay.grantFails) throw new Error('The Relay did not answer.'); return { allowed: false }; } });
  (tools as unknown as { bots: Map<string, unknown> }).bots.set(nativeSessionRefKey(ref), { mission: '', memory: [] });
  const session = new ScriptedSession('fake', 'native', [boundary()]);
  const watched = watchChainTurns(session, ref, tools.causes, () => {}, () => {}, tools.approvalsFor(ref));
  const manager = await attachScripted(Object.assign(Object.create(watched), { observe: watched.observe.bind(watched) }) as ScriptedSession);
  session.push(runtime); session.push(person); session.push(approval);
  await settle(); await settle();
  return { manager, session };
}

describe('answering a bot\'s tool approval when the chain choice cannot be recorded', () => {
  it('leaves the request answerable: the next click reaches the adapter, and no click is refused as stale', async () => {
    const relay = { grantFails: true };
    const { manager, session } = await botApproval(relay);
    expect(manager.snapshot().payload.pendingInteractions.map(request => request.requestId)).toEqual([REQUEST]);

    await expect(manager.respondToInteraction(REQUEST, CHAIN)).rejects.toMatchObject({ code: 'chain_approval_unreachable', message: 'The Relay did not answer, so the choice could not be recorded.' });
    expect(session.answers).toEqual([]);

    await expect(manager.respondToInteraction(REQUEST, ONCE)).resolves.toBeUndefined();
    expect(session.answers).toEqual([{ requestId: REQUEST, response: ONCE }]);
  });
});
