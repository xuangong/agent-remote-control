import { describe, expect, it } from 'vitest';
import { isRelayRequestLeg } from '@orchardworks/agent-remote-protocol';

import { createRequestLegs, requestKind } from './request-legs.js';

const setup = () => {
  let clock = 1_000;
  const legs = createRequestLegs({ now: () => clock });
  return { legs, advance: (ms: number) => { clock += ms; } };
};

describe('the Relay leg of a request', () => {
  it('records the request sent and how the Host answered, with times relative to the start', () => {
    const run = setup();
    run.legs.sent('h1', 'req-1', '/remote/attach');
    run.advance(40);
    run.legs.answered('h1', 'req-1', 409, '{"code":"session_in_use","error":"text"}');
    const leg = run.legs.get('h1', 'req-1');
    expect(leg).toEqual({ requestId: 'req-1', hostId: 'h1', kind: 'attach', startedAt: 1_000, outcome: 'answered',
      events: [{ atMs: 0, event: 'rpc_sent' }, { atMs: 40, event: 'rpc_answered', status: 409, code: 'session_in_use' }] });
    expect(isRelayRequestLeg(leg)).toBe(true);
  });

  it('keeps no body and drops a code that is not a plain label', () => {
    const run = setup();
    run.legs.sent('h1', 'req-1', '/remote/create');
    run.legs.answered('h1', 'req-1', 200, '{"agentId":"secret text","code":"Not A Label"}');
    expect(JSON.stringify(run.legs.get('h1', 'req-1'))).not.toContain('secret');
    expect(run.legs.get('h1', 'req-1')!.events[1]).toEqual({ atMs: 0, event: 'rpc_answered', status: 200 });
    run.legs.sent('h1', 'req-2', '/remote/create'); run.legs.answered('h1', 'req-2', 502, 'not json');
    expect(run.legs.get('h1', 'req-2')!.events[1]).toEqual({ atMs: 0, event: 'rpc_answered', status: 502 });
  });

  it.each([
    ['timeout', 'rpc_timeout'], ['failed', 'rpc_failed'], ['host_disconnected', 'host_disconnected'],
  ] as const)('ends as %s', (outcome, event) => {
    const run = setup();
    run.legs.sent('h1', 'req-1', '/remote/child/attach');
    run.advance(30_000);
    run.legs.ended('h1', 'req-1', outcome);
    expect(run.legs.get('h1', 'req-1')).toMatchObject({ kind: 'child_attach', outcome, events: [{ atMs: 0, event: 'rpc_sent' }, { atMs: 30_000, event }] });
  });

  it('is pending until it ends, and a second ending does not rewrite the first', () => {
    const run = setup();
    run.legs.sent('h1', 'req-1', '/remote/attach');
    expect(run.legs.get('h1', 'req-1')!.outcome).toBe('pending');
    run.legs.ended('h1', 'req-1', 'timeout'); run.legs.ended('h1', 'req-1', 'host_disconnected');
    expect(run.legs.get('h1', 'req-1')).toMatchObject({ outcome: 'timeout' });
    expect(run.legs.get('h1', 'req-1')!.events).toHaveLength(2);
  });

  it('keeps the last 200 requests of each Host', () => {
    const run = setup();
    for (let index = 0; index < 205; index++) run.legs.sent('h1', `req-${index}`, '/remote/attach');
    run.legs.sent('h2', 'req-0', '/remote/attach');
    expect(run.legs.get('h1', 'req-0')).toBeUndefined();
    expect(run.legs.get('h1', 'req-4')).toBeUndefined();
    expect(run.legs.get('h1', 'req-5')).toBeDefined();
    expect(run.legs.get('h1', 'req-204')).toBeDefined();
    expect(run.legs.get('h2', 'req-0')).toBeDefined();
  });

  it('forgets a request after 24 hours', () => {
    const run = setup();
    run.legs.sent('h1', 'req-1', '/remote/attach');
    run.advance(24 * 3_600_000 - 1);
    expect(run.legs.get('h1', 'req-1')).toBeDefined();
    run.advance(1);
    expect(run.legs.get('h1', 'req-1')).toBeUndefined();
  });

  it('ignores an ending for a request it never saw, and forgets a Host', () => {
    const run = setup();
    run.legs.ended('h1', 'ghost', 'failed'); run.legs.answered('h1', 'ghost', 200, '{}');
    expect(run.legs.get('h1', 'ghost')).toBeUndefined();
    run.legs.sent('h1', 'req-1', '/remote/attach'); run.legs.forget('h1');
    expect(run.legs.get('h1', 'req-1')).toBeUndefined();
  });

  it('names the kind of a path', () => {
    expect([ '/remote/attach', '/remote/child/attach', '/remote/create', '/remote/catalog?x=1', '/remote/catalog/revision', '/remote/models', '/v1/sessions/a/send' ].map(requestKind))
      .toEqual(['attach', 'child_attach', 'create', 'catalog', 'catalog', 'other', 'other']);
  });
});
