import { afterEach, describe, expect, it } from 'vitest';

import { startRelayAndController, until, type Relay, type Wire } from './test-utils/relay-session-harness.js';

const started: Relay[] = [];
afterEach(async () => { for (const relay of started.splice(0)) await relay.dispose(); });

const REQUEST = 'turn-1:approval-0';
const approval = { type: 'observation' as const, sourceKey: 'approval:requested', occurredAt: 1_725_000_000_100, delivery: 'live' as const,
  event: { type: 'interaction_requested' as const, provider: 'fake', turnId: 'turn-1', request: { kind: 'tool_approval' as const, requestId: REQUEST, toolCallId: 'call-1', toolName: 'command',
    summary: 'Run the tests', detail: { type: 'shell' as const, command: 'pnpm test' }, allowedDecisions: ['allow', 'deny'] as Array<'allow' | 'deny'>, allowScopes: ['once' as const] } } };

/** The pending requests the page's replica would hold, from the Snapshot the stream answers with. */
async function pendingOn(page: Awaited<ReturnType<Relay['openPage']>>): Promise<string[]> {
  page.send({ type: 'negotiate' });
  const snapshot = await page.take((frame: Wire) => frame.type === 'agent_snapshot', 'the Snapshot');
  return snapshot.payload.pendingInteractions.map((request: { requestId: string }) => request.requestId);
}

describe.each([['journal-served', true], ['crude', false]] as const)('an approval pending in a %s session when the uplink drops', (_mode, journalServed) => {
  it('is shown again by the Relay once the Controller registers, and its answer reaches the CLI', async () => {
    const r = await startRelayAndController({ journalServed });
    started.push(r);
    const session = r.sessions.at(-1)!;
    session.push(approval);
    const before = await r.openPage();
    expect(await pendingOn(before)).toEqual([REQUEST]);
    before.close();

    await r.dropUplink();

    const after = await r.openPage();
    expect(await pendingOn(after)).toEqual([REQUEST]);
    const token = await after.controlled();
    after.send({ type: 'interaction_response', controlToken: token, payload: { agentId: r.agentId, requestId: REQUEST, submissionId: 'submission-1', operationId: '00000000-0000-4000-8000-000000000099',
      response: { kind: 'tool_approval', decision: 'allow', scope: 'once' } } });
    const answer = await after.take((frame: Wire) => frame.payload?.requestId === 'submission-1' && (frame.type === 'command_acknowledged' || frame.type === 'protocol_error'), 'the answer');
    expect(answer.type).toBe('command_acknowledged');
    await until(() => r.sessions.flatMap(candidate => candidate.answers).length === 1 ? true : undefined, 'the answer at the CLI');
    expect(r.sessions.flatMap(candidate => candidate.answers)).toEqual([{ requestId: REQUEST, response: { kind: 'tool_approval', decision: 'allow', scope: 'once' } }]);
  });

  it('is withdrawn from the Relay and from an open page when the runtime ends under it, so no card stays clickable', async () => {
    const r = await startRelayAndController({ journalServed });
    started.push(r);
    r.sessions.at(-1)!.push(approval);
    // The request reaches the Relay through the uplink: wait until a page sees it, then open the page that watches the withdrawal.
    await until(async () => (await pendingOn(await r.openPage())).length ? true : undefined, 'the request on a page');
    const open = await r.openPage();
    expect(await pendingOn(open)).toEqual([REQUEST]);
    const seen = open.frames.length;

    await r.sessions.at(-1)!.dispose();

    const fresh = await r.openPage();
    await until(async () => { const read = await pendingOn(await r.openPage()); return read.length === 0 ? true : undefined; }, 'the Relay to stop showing the request');
    expect(await pendingOn(fresh)).toEqual([]);
    if (journalServed) {
      const updates = open.frames.slice(seen).filter((frame: Wire) => frame.type === 'agent_update');
      expect(updates.at(-1)?.payload.pendingInteractions).toEqual([]);
    }
  });
});
