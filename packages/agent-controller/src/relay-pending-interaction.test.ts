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

const RESOLVED = { type: 'observation' as const, sourceKey: 'approval:resolved', occurredAt: 1_725_000_000_200, delivery: 'live' as const,
  event: { type: 'interaction_resolved' as const, provider: 'fake', turnId: 'turn-1', requestId: REQUEST, response: { kind: 'tool_approval' as const, decision: 'allow' as const, scope: 'once' as const } },
  /** As the providers write a resolved request: a live-only item keyed by the request, so a journal-served page hears it end. */
  itemIdentity: { key: `interaction:${REQUEST}`, completes: true as const, liveOnly: true as const } };
/** A page has heard the request end: as its own frame, or, for a journal-served session, as the next update without it. */
const heardEnd = (page: Awaited<ReturnType<Relay['openPage']>>) => page.frames.some((frame: Wire) => (frame.type === 'interaction_resolved' && frame.payload.requestId === REQUEST)
  || (frame.type === 'agent_update' && !frame.payload.pendingInteractions.some((request: { requestId: string }) => request.requestId === REQUEST))) ? true : undefined;
/** Waits until the Relay shows the request to a page that opens now. */
const shownByRelay = (r: Relay) => until(async () => (await pendingOn(await r.openPage())).length ? true : undefined, 'the Relay to show the request');
const answer = (r: Awaited<ReturnType<typeof startRelayAndController>>, id: string) => ({ type: 'interaction_response', payload: { agentId: r.agentId, requestId: REQUEST, submissionId: `submission-${id}`,
  operationId: `00000000-0000-4000-8000-0000000000${id}`, response: { kind: 'tool_approval', decision: 'allow', scope: 'once' } } });

describe.each([['journal-served', true], ['crude', false]] as const)('an approval pending in a %s session that several pages show', (_mode, journalServed) => {
  it('stays answerable after a page closes and opens again, and every page hears it end', async () => {
    const r = await startRelayAndController({ journalServed });
    started.push(r);
    r.sessions.at(-1)!.push(approval);
    await shownByRelay(r);
    const first = await r.openPage();
    expect(await pendingOn(first)).toEqual([REQUEST]);
    first.close();
    const second = await r.openPage(), third = await r.openPage();
    expect(await pendingOn(second)).toEqual([REQUEST]);
    expect(await pendingOn(third)).toEqual([REQUEST]);
    const token = await second.controlled();
    second.send({ ...answer(r, '11'), controlToken: token });
    expect((await second.take((frame: Wire) => frame.payload?.requestId === 'submission-11' && (frame.type === 'command_acknowledged' || frame.type === 'protocol_error'), 'the answer')).type).toBe('command_acknowledged');
    r.sessions.at(-1)!.push(RESOLVED);
    for (const page of [second, third]) await until(() => heardEnd(page), 'the end of the request');
  });

  it('is refused as no longer pending, with its code, when a page answers a request that already ended', async () => {
    const r = await startRelayAndController({ journalServed });
    started.push(r);
    const session = r.sessions.at(-1)!;
    session.push(approval);
    await shownByRelay(r);
    const early = await r.openPage(), late = await r.openPage();
    expect(await pendingOn(early)).toEqual([REQUEST]);
    expect(await pendingOn(late)).toEqual([REQUEST]);
    const token = await late.controlled();
    session.push(RESOLVED);
    await until(() => heardEnd(late), 'the end of the request');
    late.send({ ...answer(r, '12'), controlToken: token });
    const refusal = await late.take((frame: Wire) => frame.payload?.requestId === 'submission-12' && frame.type === 'protocol_error', 'the refusal');
    expect(refusal.payload.code).toBe('stale_interaction');
    expect(session.answers).toEqual([]);
  });

  it('is withdrawn from every open page when it is invalidated, as when the subagent that asked ends, and a later answer is refused', async () => {
    const r = await startRelayAndController({ journalServed });
    started.push(r);
    const session = r.sessions.at(-1)!;
    session.push(approval);
    await shownByRelay(r);
    const page = await r.openPage();
    expect(await pendingOn(page)).toEqual([REQUEST]);
    const token = await page.controlled();
    session.push({ type: 'observation', sourceKey: 'approval:invalidated', occurredAt: 1_725_000_000_300, delivery: 'live',
      event: { type: 'interaction_invalidated', provider: 'fake', turnId: 'turn-1', requestId: REQUEST, reason: 'The subagent that asked has ended.' },
      itemIdentity: { key: `interaction:${REQUEST}`, completes: true, liveOnly: true } });
    await until(() => page.frames.some((frame: Wire) => (frame.type === 'interaction_invalidated' && frame.payload.requestId === REQUEST)
      || (frame.type === 'agent_update' && frame.payload.pendingInteractions.length === 0)) ? true : undefined, 'the request to be withdrawn');
    page.send({ ...answer(r, '13'), controlToken: token });
    const refusal = await page.take((frame: Wire) => frame.payload?.requestId === 'submission-13' && frame.type === 'protocol_error', 'the refusal');
    expect(refusal.payload.code).toBe('stale_interaction');
  });
});
