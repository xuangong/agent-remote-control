import type { ProviderObservation, ProviderStreamItem } from '@orchardworks/agent-provider-sdk';
import { joinTaskInputs, nativeSessionRefKey } from '@orchardworks/agent-remote-protocol';
import { describe, expect, it } from 'vitest';

import { boundary, ScriptedSession } from '../test-utils/journal-scripted-session.js';
import { BotTools } from '../bot-tools.js';
import { watchChainTurns } from './chain-turns.js';

// A sub-session's own session: the chain choice is offered as the sub-session's, and a worktree sub-session's own work is answered
// without asking. The Relay is a stub that records what it was asked; the stream watcher and the bot tools are real.
let sequence = 0;
const event = (value: ProviderObservation['event']): ProviderObservation => ({ type: 'observation', sourceKey: `fake:${++sequence}`, occurredAt: 0, delivery: 'live', event: value });
const framedInput = (text: string) => event({ type: 'timeline', provider: 'fake', item: { type: 'user_message', text: joinTaskInputs([{ kind: 'message', from: 'Chief', body: text }] as never) } });
const runtime = (cwd: string) => event({ type: 'runtime_updated', provider: 'fake', runtimeInfo: { providerId: 'fake', sessionId: 'native', status: 'idle', cwd, persistence: { providerId: 'fake', sessionId: 'native', opaque: '{}' } } });
const ref = { controllerId: 'mac', providerId: 'fake', nativeSessionId: 'native' };
const WORKTREE = '/repo/.agent-remote/worktrees/s/w';
type Detail = { type: 'shell'; command: string } | { type: 'edit'; filePath: string };
const request = (requestId: string, detail: Detail) => ({ kind: 'tool_approval' as const, requestId, toolCallId: `call-${requestId}`, toolName: detail.type === 'shell' ? 'Bash' : 'Edit', summary: '', detail,
  allowedDecisions: ['allow' as const, 'deny' as const], allowScopes: ['once' as const] });
const ALLOW_ONCE = { kind: 'tool_approval', decision: 'allow', scope: 'once' };

function setup(sub: { worktree?: string } | undefined) {
  const asked: Array<{ cwd: string; grant?: true }> = [], answered: string[] = [];
  const tools = new BotTools({ tasks: () => true, answer: async (_ref, requestId) => { answered.push(requestId); },
    request: async call => { if (call.action !== 'chain_approval') return {}; asked.push({ cwd: call.cwd, ...(call.grant ? { grant: call.grant } : {}) }); return call.grant ? { chain: 'c' } : { allowed: false }; },
    ...(sub ? { workerSeat: () => ({ teamId: 't', memberId: 'w' }), ownWorktree: () => sub.worktree } : {}) });
  if (!sub) (tools as unknown as { bots: Map<string, unknown> }).bots.set(nativeSessionRefKey(ref), { mission: '', memory: [] });
  const session = new ScriptedSession('fake', 'native', [boundary()]), responses: unknown[] = [], items: ProviderStreamItem[] = [];
  session.respondToInteraction = async (_id, response) => { responses.push(response); };
  const watching = watchChainTurns(session, ref, tools.causes, () => {}, () => {}, tools.approvalsFor(ref));
  void (async () => { for await (const item of watching.observe()) items.push(item); })();
  const settle = () => new Promise(resolve => setTimeout(resolve, 0));
  const policies = (requestId: string) => items.flatMap(item => item.type === 'observation' && item.event.type === 'interaction_requested' && item.event.request.requestId === requestId
    && item.event.request.kind === 'tool_approval' ? (item.event.request.policies ?? []).map(policy => policy.policyId) : []);
  const ask = (requestId: string, detail: Detail) => session.push(event({ type: 'interaction_requested', provider: 'fake', request: request(requestId, detail) }));
  return { session, watching, asked, answered, responses, settle, policies, ask };
}

describe('approvals in a sub-session', () => {
  it('offers the choice as the sub-session\'s, and records it like the chain\'s', async () => {
    const f = setup({});
    f.session.push(runtime('/repo')); f.session.push(framedInput('Fix it.')); f.ask('r1', { type: 'shell', command: 'rm -rf build' });
    await f.settle();
    expect(f.policies('r1')).toEqual(['sub-session-folder']);
    await f.watching.respondToInteraction('r1', { kind: 'tool_approval', decision: 'allow', scope: 'policy', policyId: 'sub-session-folder' });
    expect(f.asked.at(-1)).toEqual({ cwd: '/repo', grant: true });
    expect(f.responses).toEqual([ALLOW_ONCE]);
  });

  it('offers the chain\'s choice on a standing bot\'s session', async () => {
    const f = setup(undefined);
    f.session.push(runtime('/repo')); f.session.push(framedInput('Fix it.')); f.ask('r1', { type: 'shell', command: 'rm -rf build' });
    await f.settle();
    expect(f.policies('r1')).toEqual(['chain-folder']);
  });

  it('answers a worktree sub-session\'s own edits, tests and git in its worktree at once, and asks for anything else', async () => {
    const f = setup({ worktree: WORKTREE });
    f.session.push(runtime(WORKTREE)); f.session.push(framedInput('Fix it.'));
    f.ask('edit', { type: 'edit', filePath: `${WORKTREE}/src/a.ts` });
    f.ask('test', { type: 'shell', command: 'pnpm test:unit agent-relay-core' });
    f.ask('git', { type: 'shell', command: 'git commit -m "Fix" -- src/a.ts' });
    f.ask('push', { type: 'shell', command: 'git push' });
    f.ask('outside', { type: 'edit', filePath: '/repo/src/a.ts' });
    await f.settle(); await f.settle();
    expect(f.answered).toEqual(['edit', 'test', 'git']);
    // What is not answered asks the person, with the sub-session's choice, and the Relay's standing approvals.
    expect(f.policies('push')).toEqual(['sub-session-folder']);
    expect(f.asked.map(item => item.cwd)).toEqual([WORKTREE, WORKTREE]);
  });

  it('answers nothing by default once the worktree is gone, or in a sub-session that works in its bot\'s folder', async () => {
    for (const sub of [{}, { worktree: undefined }]) {
      const f = setup(sub);
      f.session.push(runtime(WORKTREE)); f.session.push(framedInput('Fix it.')); f.ask('edit', { type: 'edit', filePath: `${WORKTREE}/src/a.ts` });
      await f.settle(); await f.settle();
      expect(f.answered).toEqual([]);
    }
  });
});
