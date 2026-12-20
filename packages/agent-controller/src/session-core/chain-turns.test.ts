import type { ProviderObservation, ProviderStreamItem } from '@orchardworks/agent-provider-sdk';
import { taskUpdateText, routineText, taskResultText, assistantMessageText, busyNoteText, joinTaskInputs, nativeSessionRefKey, restartedText, standingInstructionsText, withCutReplyNote } from '@orchardworks/agent-remote-protocol';
import { describe, expect, it, vi } from 'vitest';
import { TeamRequestRefused } from '@orchardworks/agent-session-runtime';

import { boundary, ScriptedSession } from '../test-utils/journal-scripted-session.js';
import { BotTools } from '../bot-tools.js';
import { inputCause, TurnCauses, watchChainTurns, YIELD_DEADLINE_MS, type PersonInput, type TurnReport } from './chain-turns.js';

let sequence = 0;
const event = (value: ProviderObservation['event'], delivery: 'live' | 'history' = 'live'): ProviderObservation => ({ type: 'observation', sourceKey: `fake:${++sequence}`, occurredAt: 0, delivery, event: value });
const input = (text: string, messageId?: string, delivery?: 'live' | 'history') => event({ type: 'timeline', provider: 'fake', item: { type: 'user_message', text, ...(messageId ? { messageId } : {}) } }, delivery);
const completed = (usage?: { tokenScope: 'turn' | 'session'; totalTokens: number; totalCostUsd?: number }) => event({ type: 'turn_completed', provider: 'fake', turnId: 't', ...(usage ? { usage } : {}) });
const ref = { controllerId: 'mac', providerId: 'fake', nativeSessionId: 'native' };

function watched() {
  const session = new ScriptedSession('fake', 'native', [boundary()]);
  const causes = new TurnCauses(), turns: TurnReport[] = [], items: ProviderStreamItem[] = [], written: PersonInput[] = [];
  void (async () => { for await (const item of watchChainTurns(session, ref, causes, turn => turns.push(turn), input => written.push(input)).observe()) items.push(item); })();
  const settle = () => new Promise(resolve => setTimeout(resolve, 0));
  return { session, causes, turns, items, written, settle };
}

describe('the causes and usage of a bot\'s turns', () => {
  it('binds terminal outcomes to the native turn across reattachment and isolates failed usage from the next turn', async () => {
    const calls: Array<{ reportId?: string; tokens?: number; outcome?: string }> = [];
    const attach = () => {
      const session = new ScriptedSession('fake', 'native', [boundary()]);
      const tools = new BotTools({ tasks: () => true, workerSeat: () => ({ teamId: 'sub', memberId: 'worker' }),
        request: async call => { if (call.action !== 'sub_turn_end') throw new Error('unexpected'); calls.push(call); return {}; } });
      void (async () => { for await (const _ of watchChainTurns(session, ref, new TurnCauses(),
        (turn, native) => tools.turnEnded(ref, { ...turn, native })).observe()) void _; })();
      session.push(input('Go.', 'u'));
      session.push(event({ type: 'usage_updated', provider: 'fake', turnId: 'a', usage: { tokenScope: 'session', totalTokens: 1234 } }));
      session.push(event({ type: 'turn_failed', provider: 'fake', turnId: 'a', error: 'Failed' }));
      return session;
    };
    attach();
    await new Promise(resolve => setTimeout(resolve, 0));
    const session = attach();
    session.push(event({ type: 'turn_canceled', provider: 'fake', turnId: 'b', reason: 'Stopped' }));
    session.push(event({ type: 'turn_completed', provider: 'fake', turnId: 'c', usage: { tokenScope: 'session', totalTokens: 1801 } }));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(calls.map(call => call.tokens)).toEqual([1234, 1234, 0, 567]);
    expect(calls.map(call => call.outcome)).toEqual(['failed', 'failed', 'interrupted', 'finished']);
    expect(calls[0]!.reportId).toMatch(/^[a-f0-9]{64}$/);
    expect(calls[1]!.reportId).toEqual(calls[0]!.reportId);
    expect(new Set(calls.map(call => call.reportId)).size).toBe(3);
  });

  it('reports the parts of a turn\'s usage with its model, each turn only what it used, and the provider\'s usage window once', async () => {
    const session = new ScriptedSession('fake', 'native', [boundary()]);
    const causes = new TurnCauses(), turns: TurnReport[] = [], limits: Array<number | undefined> = [], base = await session.runtimeInfo();
    session.runtimeInfo = async () => ({ ...base, model: 'claude-sonnet-4-5' });
    void (async () => { for await (const _ of watchChainTurns(session, ref, causes, turn => turns.push(turn), () => {}, undefined, resetsAt => limits.push(resetsAt)).observe()) void _; })();
    const settle = () => new Promise(resolve => setTimeout(resolve, 0));
    session.push(input('Go.', 'u1'));
    session.push(event({ type: 'turn_completed', provider: 'fake', turnId: 't', usage: { tokenScope: 'session', inputTokens: 100, cachedInputTokens: 900, cacheCreationInputTokens: 10, outputTokens: 20, totalTokens: 1030 } } as never));
    session.push(input('Again.', 'u2'));
    session.push(event({ type: 'turn_completed', provider: 'fake', turnId: 't', usage: { tokenScope: 'session', inputTokens: 160, cachedInputTokens: 1900, cacheCreationInputTokens: 10, outputTokens: 50, totalTokens: 2120 } } as never));
    await settle();
    expect(turns.map(turn => turn.usage)).toEqual([{ model: 'claude-sonnet-4-5', input: 100, cachedInput: 900, cacheCreation: 10, output: 20 }, { model: 'claude-sonnet-4-5', input: 60, cachedInput: 1000, cacheCreation: 0, output: 30 }].map(parts => expect.objectContaining(parts)));
    const info = await session.runtimeInfo();
    session.push(event({ type: 'runtime_updated', provider: 'fake', runtimeInfo: { ...info, usageLimit: { resetsAt: 5000 } }, activeTurnId: null } as never));
    session.push(event({ type: 'runtime_updated', provider: 'fake', runtimeInfo: { ...info, usageLimit: { resetsAt: 5000 } }, activeTurnId: null } as never));
    await settle();
    expect(limits).toEqual([5000]);
  });

  it('reports a failed or canceled turn with how it ended and the words it ended with, and a finished one without an outcome', async () => {
    const { session, turns, settle } = watched();
    session.push(input('Run the suite.', 'u1'));
    session.push(event({ type: 'turn_failed', provider: 'fake', turnId: 't', error: 'The runner is offline.' }));
    session.push(input('Again.', 'u2'));
    session.push(event({ type: 'turn_canceled', provider: 'fake', turnId: 't', reason: 'Interrupted by the person.' }));
    session.push(input('Once more.', 'u3'));
    session.push(completed());
    await settle();
    expect(turns).toEqual([
      { cause: { kind: 'person', messageId: 'u1' }, tokens: 0, tools: 0, outcome: 'failed', finalText: 'The runner is offline.' },
      { cause: { kind: 'person', messageId: 'u2' }, tokens: 0, tools: 0, outcome: 'interrupted', finalText: 'Interrupted by the person.' },
      { cause: { kind: 'person', messageId: 'u3' }, tokens: 0, tools: 0 }]);
  });

  it('names the person\'s input by its message, framed input as the Relay\'s, and passes every item on', async () => {
    const { session, causes, items, settle } = watched();
    session.push(input('Plan the release.', 'u1'));
    await settle();
    expect(causes.of(ref)).toEqual({ kind: 'person', messageId: 'u1' });
    session.push(input(assistantMessageText({ messageId: 'm0123456789ab', from: 'Tracker', body: 'Green.' })));
    await settle();
    expect(causes.of(ref)).toEqual({ kind: 'framed', answers: 'm0123456789ab' });
    // Old history replayed on attachment starts no turn.
    session.push(input('An old request.', 'u0', 'history'));
    await settle();
    expect(causes.of(ref)).toEqual({ kind: 'framed', answers: 'm0123456789ab' });
    expect(items).toHaveLength(4);
  });

  it('reports each ended turn with its cause and what its usage grew, for turn and session totals alike', async () => {
    const { session, turns, settle } = watched();
    session.push(input('First.', 'u1'));
    session.push(completed({ tokenScope: 'turn', totalTokens: 500, totalCostUsd: 0.01 }));
    session.push(input('Second.', 'u2'));
    session.push(completed({ tokenScope: 'turn', totalTokens: 300 }));
    await settle();
    expect(turns).toEqual([{ cause: { kind: 'person', messageId: 'u1' }, tokens: 500, tools: 0, costUsd: 0.01 }, { cause: { kind: 'person', messageId: 'u2' }, tokens: 300, tools: 0 }]);
    const other = watched();
    other.session.push(input('One.', 'a'));
    other.session.push(completed({ tokenScope: 'session', totalTokens: 1000 }));
    other.session.push(input('Two.', 'b'));
    other.session.push(completed({ tokenScope: 'session', totalTokens: 1400 }));
    await other.settle();
    expect(other.turns.map(turn => turn.tokens)).toEqual([1000, 400]);
  });

  it('reports no turn before any input it saw', async () => {
    const { session, turns, settle } = watched();
    session.push(completed({ tokenScope: 'turn', totalTokens: 10 }));
    await settle();
    expect(turns).toEqual([]);
  });
});

const said = (text: string, messageId?: string) => event({ type: 'timeline', provider: 'fake', item: { type: 'assistant_message', text, ...(messageId ? { messageId } : {}) } });
const tool = () => event({ type: 'timeline', provider: 'fake', item: { type: 'tool_call', callId: 'c', name: 'shell', detail: { type: 'unknown', input: null, output: null }, status: 'completed', error: null } as never });
const message = (messageId: string, replyTo?: string, final?: boolean) => assistantMessageText({ messageId, from: 'Tracker', ...(replyTo ? { replyTo } : {}), ...(final ? { final } : {}), body: 'Is it cut?' });

it('keeps result evidence only for the finished turn that took it, with completed tool names and no arguments', async () => {
  const { session, turns, settle } = watched();
  const frame = taskResultText({ taskId: 'local', outcome: 'finished', title: 'Local', summary: 'PASS' });
  session.push(input(frame));
  session.push(tool());
  session.push(said('Linux next.'));
  session.push(completed());
  session.push(completed());
  session.push(input(frame));
  session.push(input('Stop', 'stop'));
  session.push(completed());
  await settle();
  expect(turns.map(turn => turn.resultTurn)).toEqual([
    { results: [{ taskId: 'local', bodyHash: expect.stringMatching(/^[a-f0-9]{64}$/) }], completedTools: ['shell'], reply: 'Linux next.' },
    undefined, undefined,
  ]);
});

describe('which message a turn answers', () => {
  it('names the one message from another bot that started the turn, unless it is a reply or shares the turn with another input', () => {
    expect(inputCause({ text: message('m0123456789ab') })).toEqual({ kind: 'framed', answers: 'm0123456789ab' });
    // Standing instructions are not messages.
    expect(inputCause({ text: joinTaskInputs([standingInstructionsText('Review.'), message('m0123456789ab')]) })).toEqual({ kind: 'framed', answers: 'm0123456789ab' });
    // A message sent as a reply (a review request after the receiver's question) is a request like any other and earns its answer.
    expect(inputCause({ text: message('m0123456789ab', 'm0000000000aa') })).toEqual({ kind: 'framed', answers: 'm0123456789ab' });
    // The final answer of a turn ends the exchange, and several messages are answered one by one with reply_to.
    expect(inputCause({ text: message('m0123456789ab', 'm0000000000aa', true) })).toEqual({ kind: 'framed' });
    expect(inputCause({ text: joinTaskInputs([message('m0123456789ab'), message('m0123456789ac')]) })).toEqual({ kind: 'framed' });
    expect(inputCause({ text: standingInstructionsText('Review.') })).toEqual({ kind: 'framed' });
    expect(inputCause({ text: 'Please look.', messageId: 'u1' })).toEqual({ kind: 'person', messageId: 'u1' });
  });
  it('reads input that carries a cut reply\'s note by what its sender wrote (IM audit N26)', () => {
    expect(inputCause({ text: withCutReplyNote(restartedText({ since: '2026-12-16T01:24Z', turn: true, background: 0 }), 'The keeper') })).toEqual({ kind: 'framed' });
    expect(inputCause({ text: withCutReplyNote(message('m0123456789ab'), 'The keeper') })).toEqual({ kind: 'framed', answers: 'm0123456789ab' });
    expect(inputCause({ text: withCutReplyNote('Please continue.', 'The keeper'), messageId: 'u2' })).toEqual({ kind: 'person', messageId: 'u2' });
  });
});

describe('the final text of a turn', () => {
  it('is the last run of the bot\'s own text, reported with the ended turn and not carried into the next', async () => {
    const { session, turns, settle } = watched();
    session.push(input(message('m0123456789ab')));
    session.push(said('Let me check. ', 'a1'));
    session.push(tool());
    session.push(said('Yes, ', 'a2'));
    session.push(said('cut at noon.', 'a2'));
    session.push(completed({ tokenScope: 'turn', totalTokens: 5 }));
    session.push(input('Thanks.', 'u2'));
    session.push(completed({ tokenScope: 'turn', totalTokens: 3 }));
    await settle();
    expect(turns).toEqual([{ cause: { kind: 'framed', answers: 'm0123456789ab' }, tokens: 5, tools: 1, finalText: 'Yes, cut at noon.' }, { cause: { kind: 'person', messageId: 'u2' }, tokens: 3, tools: 0 }]);
  });

  it('reports how long the person waited for the first visible text of a turn they started; tool calls are no word, and framed input is not timed', async () => {
    const { session, turns, settle } = watched();
    const at = <T extends ProviderObservation>(observation: T, occurredAt: number): T => ({ ...observation, occurredAt });
    session.push(at(input('Why is the build red?', 'u1'), 10_000));
    session.push(at(tool(), 11_000));
    session.push(at(input(busyNoteText({ turnMs: 30_000, stepMs: 100 })), 11_100));
    session.push(at(said(''), 11_500));
    session.push(at(said('Checking the CI log.'), 13_400));
    session.push(at(said('It is a flaky test.'), 30_000));
    session.push(completed({ tokenScope: 'turn', totalTokens: 5 }));
    session.push(at(input(message('m0123456789ab')), 40_000));
    session.push(at(said('Yes.'), 41_000));
    session.push(completed({ tokenScope: 'turn', totalTokens: 3 }));
    session.push(at(input('Thanks.', 'u2'), 50_000));
    session.push(at(tool(), 51_000));
    session.push(completed({ tokenScope: 'turn', totalTokens: 2 }));
    await settle();
    expect(turns.map(turn => turn.firstReplyMs)).toEqual([3_400, undefined, undefined]);
  });

  it('is the text of the turn the person steered to, so the turn answers nothing', async () => {
    const { session, turns, settle } = watched();
    session.push(input(message('m0123456789ab')));
    session.push(said('Working.'));
    session.push(input('Also the notes.', 'u1'));
    session.push(said('Done.'));
    session.push(completed({ tokenScope: 'turn', totalTokens: 5 }));
    await settle();
    expect(turns).toEqual([{ cause: { kind: 'person', messageId: 'u1' }, tokens: 5, tools: 0, firstReplyMs: 0, finalText: 'Done.' }]);
  });
});

describe('what the person types into the session', () => {
  it('is reported with its message id, and neither input the Relay framed nor replayed history is', async () => {
    const { session, written, settle } = watched();
    session.push(input('  Skip the flaky test.  ', 'u1'));
    session.push(input(message('m0123456789ab')));
    session.push(input('An old request.', 'u0', 'history'));
    await settle();
    expect(written).toEqual([{ messageId: 'u1', text: 'Skip the flaky test.' }]);
  });
});

describe('standing approvals of a chain (bots plan 9d)', () => {
  const request = (requestId: string, toolName = 'Edit') => ({ kind: 'tool_approval' as const, requestId, toolCallId: `call-${requestId}`, toolName, summary: toolName, detail: { type: 'other' as const, description: toolName },
    allowedDecisions: ['allow' as const, 'deny' as const], allowScopes: ['once' as const] });
  const requested = (value: ReturnType<typeof request>) => event({ type: 'interaction_requested', provider: 'fake', request: value });
  const runtime = (cwd: string) => event({ type: 'runtime_updated', provider: 'fake', runtimeInfo: { providerId: 'fake', sessionId: 'native', status: 'idle', cwd, persistence: { providerId: 'fake', sessionId: 'native', opaque: '{}' } } });
  const chainChoice = (value: { policies?: Array<{ policyId: string }> } | undefined) => value?.policies?.some(policy => policy.policyId === 'chain-folder') === true;

  /** The Relay's side of it as the Host sees it: standing approvals by chain (the person's message) and folder, and the requests it was asked about. */
  function setup(options: { bot?: boolean; grant?: () => unknown; directory?: string | null } = {}) {
    const standing = new Set<string>(), asked: string[] = [], answered: Array<{ requestId: string; response: unknown }> = [], noted: unknown[] = [];
    const causes = new TurnCauses();
    const tools = new BotTools({ tasks: () => true, answer: async (_ref, requestId, response) => { answered.push({ requestId, response }); },
      request: async call => {
        if (call.action !== 'chain_approval') return {};
        const key = `${call.cause?.kind === 'person' ? call.cause.messageId : 'framed'}|${call.cwd}`;
        asked.push(key);
        if (call.grant) { if (options.grant) return options.grant(); standing.add(key); return { chain: key }; }
        return { allowed: standing.has(key) };
      }, approvalRefused: note => { noted.push(note); } });
    if (options.bot !== false) (tools as unknown as { bots: Map<string, unknown> }).bots.set(nativeSessionRefKey(ref), { mission: '', memory: [] });
    const session = new ScriptedSession('fake', 'native', [boundary()]), responses: unknown[] = [], items: ProviderStreamItem[] = [];
    session.respondToInteraction = async (_id, response) => { responses.push(response); };
    const watching = watchChainTurns(session, ref, tools.causes, () => {}, () => {}, tools.approvalsFor(ref));
    void (async () => { for await (const item of watching.observe()) items.push(item); })();
    const settle = () => new Promise(resolve => setTimeout(resolve, 0));
    const pending = (requestId: string) => items.map(item => item.type === 'observation' && item.event.type === 'interaction_requested' ? item.event.request : undefined).find(value => value?.requestId === requestId);
    void causes;
    return { session, watching, standing, asked, answered, responses, items, settle, pending, noted };
  }

  it('offers "for this chain in this folder" on a bot\'s tool approval, records the choice when the person makes it, and the adapter hears allow once', async () => {
    const f = setup();
    f.session.push(runtime('/repo')); f.session.push(input('Fix it.', 'u1')); f.session.push(requested(request('r1')));
    await f.settle();
    const shown = f.pending('r1') as { allowScopes: string[]; policies: Array<{ policyId: string }> };
    expect(chainChoice(shown)).toBe(true);
    expect(shown.allowScopes).toContain('policy');
    await f.watching.respondToInteraction('r1', { kind: 'tool_approval', decision: 'allow', scope: 'policy', policyId: 'chain-folder' });
    expect([...f.standing]).toEqual(['u1|/repo']);
    expect(f.responses).toEqual([{ kind: 'tool_approval', decision: 'allow', scope: 'once' }]);
    // The person's other answers pass through untouched.
    await f.watching.respondToInteraction('r1', { kind: 'tool_approval', decision: 'deny' });
    expect(f.responses.at(-1)).toEqual({ kind: 'tool_approval', decision: 'deny' });
  });

  it('answers allow, like the person, the next tool approval of any kind in the same folder of the same chain', async () => {
    const f = setup();
    f.standing.add('u1|/repo');
    f.session.push(runtime('/repo')); f.session.push(input('Fix it.', 'u1')); f.session.push(requested(request('r1')));
    await f.settle();
    f.session.push(requested(request('r2', 'Bash')));
    await f.settle();
    expect(f.answered).toEqual(['r1', 'r2'].map(requestId => ({ requestId, response: { kind: 'tool_approval', decision: 'allow', scope: 'once' } })));
  });

  it('asks the person for another folder, another chain and a revoked approval', async () => {
    const f = setup();
    f.standing.add('u1|/repo');
    f.session.push(runtime('/other')); f.session.push(input('Fix it.', 'u1')); f.session.push(requested(request('folder', 'Bash')));
    f.session.push(runtime('/repo')); f.session.push(input('Another thing.', 'u2')); f.session.push(requested(request('chain')));
    f.session.push(input('Back.', 'u1')); f.standing.delete('u1|/repo'); f.session.push(requested(request('revoked')));
    await f.settle();
    expect(f.answered).toEqual([]);
    expect(f.asked).toEqual(['u1|/other', 'u2|/repo', 'u1|/repo']);
  });

  it('offers nothing on a session that is no bot\'s, and on an approval that cannot be allowed once', async () => {
    const plain = setup({ bot: false });
    plain.session.push(runtime('/repo')); plain.session.push(input('Fix it.', 'u1')); plain.session.push(requested(request('r1')));
    await plain.settle();
    expect(chainChoice(plain.pending('r1'))).toBe(false);
    expect(plain.asked).toEqual([]);
    const sessionOnly = setup();
    sessionOnly.session.push(runtime('/repo')); sessionOnly.session.push(input('Fix it.', 'u1')); sessionOnly.session.push(requested({ ...request('r2'), allowScopes: ['session'] as never }));
    await sessionOnly.settle();
    expect(chainChoice(sessionOnly.pending('r2'))).toBe(false);
  });
});

describe('a choice for the chain that cannot be recorded', () => {
  const request = (requestId: string) => ({ kind: 'tool_approval' as const, requestId, toolCallId: `call-${requestId}`, toolName: 'Bash', summary: 'Bash', detail: { type: 'shell' as const, command: 'ls' },
    allowedDecisions: ['allow' as const, 'deny' as const], allowScopes: ['once' as const] });
  const requested = (value: ReturnType<typeof request>) => event({ type: 'interaction_requested', provider: 'fake', request: value });
  const runtime = (cwd: string) => event({ type: 'runtime_updated', provider: 'fake', runtimeInfo: { providerId: 'fake', sessionId: 'native', status: 'idle', cwd, persistence: { providerId: 'fake', sessionId: 'native', opaque: '{}' } } });
  const CHAIN = { kind: 'tool_approval', decision: 'allow', scope: 'policy', policyId: 'chain-folder' } as const;
  const chainChoice = (value: { policies?: Array<{ policyId: string }> } | undefined) => value?.policies?.some(policy => policy.policyId === 'chain-folder') === true;
  const settle = () => new Promise(resolve => setTimeout(resolve, 0));
  // The Relay's answers as the Host reads them, and the Host's own, by what the person's turn was.
  const bot = (grant: () => unknown) => {
    const noted: unknown[] = [];
    const tools = new BotTools({ tasks: () => true, answer: async () => undefined, request: async call => call.action === 'chain_approval' && call.grant ? grant() : { allowed: false }, approvalRefused: note => { noted.push(note); } });
    (tools as unknown as { bots: Map<string, unknown> }).bots.set(nativeSessionRefKey(ref), { mission: '', memory: [] });
    const session = new ScriptedSession('fake', 'native', [boundary()]), responses: unknown[] = [], items: ProviderStreamItem[] = [];
    session.respondToInteraction = async (_id, response) => { responses.push(response); };
    const watching = watchChainTurns(session, ref, tools.causes, () => {}, () => {}, tools.approvalsFor(ref));
    void (async () => { for await (const item of watching.observe()) items.push(item); })();
    const pending = (requestId: string) => items.map(item => item.type === 'observation' && item.event.type === 'interaction_requested' ? item.event.request : undefined).find(value => value?.requestId === requestId);
    return { session, watching, responses, noted, pending };
  };

  it('offers no chain choice on a turn whose input this Host did not see, because it has nothing to attach the choice to', async () => {
    const f = bot(() => ({ chain: 'c' }));
    f.session.push(runtime('/repo')); f.session.push(requested(request('r1')));
    await settle();
    expect(chainChoice(f.pending('r1'))).toBe(false);
  });

  it.each([
    ['the Relay refuses it', () => ({ refused: { code: 'chain_approval_limit', reason: 'This chain already holds the most standing approvals; revoke one first.' } }), 'chain_approval_limit', 'This chain already holds the most standing approvals; revoke one first.', true],
    ['the Relay finds no chain', () => ({ refused: { code: 'chain_unknown', reason: 'This turn belongs to no chain yet, so there is nothing to allow for.' } }), 'chain_unknown', 'This turn belongs to no chain yet, so there is nothing to allow for.', false],
    ['the Relay does not answer', () => { throw new Error('socket hang up at 10.0.0.2'); }, 'chain_approval_unreachable', 'The Relay did not answer, so the choice could not be recorded.', false],
    ['the Relay does not answer in time', () => { throw new Error('Team request timed out; query its operation before retrying.'); }, 'chain_approval_unreachable', 'The Relay did not answer, so the choice could not be recorded.', false],
    ['the Relay answers with an error', () => { throw new TeamRequestRefused(409, 'Invalid chains.'); }, 'chain_approval_relay_refused', 'Invalid chains.', false],
    ['the Relay fails with a server error and no words', () => { throw new TeamRequestRefused(500, ''); }, 'chain_approval_relay_refused', 'The Relay could not record the choice.', false],
  ])('refuses with its code and a reason when %s, leaves the request answerable, and notes it without content', async (_name, grant, code, reason, chainFound) => {
    const f = bot(grant);
    f.session.push(runtime('/repo')); f.session.push(input('Fix it.', 'u1')); f.session.push(requested(request('r1')));
    await settle();
    await expect(f.watching.respondToInteraction('r1', CHAIN)).rejects.toMatchObject({ name: 'AgentOperationRefusedError', code, message: reason });
    expect(f.responses).toEqual([]);
    expect(f.noted).toEqual([{ code, cause: 'person', chainFound, ref }]);
    await f.watching.respondToInteraction('r1', { kind: 'tool_approval', decision: 'allow', scope: 'once' });
    expect(f.responses).toEqual([{ kind: 'tool_approval', decision: 'allow', scope: 'once' }]);
  });

  it('offers no chain choice when the folder of the session is unknown', async () => {
    const f = bot(() => ({ chain: 'c' }));
    f.session.runtimeInfo = async () => { throw new Error('closed'); };
    f.session.push(input('Fix it.', 'u1')); f.session.push(requested(request('r1')));
    await settle();
    expect(chainChoice(f.pending('r1'))).toBe(false);
  });
});

describe('what a turn reports for the goal of its session', () => {
  const toolCall = (id: string) => event({ type: 'timeline', provider: 'fake', turnId: 't', item: { type: 'tool_call', callId: id, name: 'Bash', status: 'completed' } } as never);
  it('is how many tools it called, counted from zero in each turn', async () => {
    const { session, turns, settle } = watched();
    session.push(input('Go.', 'u1')); session.push(toolCall('a')); session.push(toolCall('b')); session.push(completed());
    session.push(input('Again.', 'u2')); session.push(completed());
    await settle();
    expect(turns.map(turn => turn.tools)).toEqual([2, 0]);
  });

  it('is where the CLI\'s own goal stands when the turn ends, and nothing for a session without one', async () => {
    const session = new ScriptedSession('fake', 'native', [boundary()]);
    const causes = new TurnCauses(), turns: TurnReport[] = [], base = await session.runtimeInfo();
    let goal: unknown = { objective: 'ship it', status: 'active', iterations: 2, tokensUsed: 900, tokenBudget: 5000, lastReason: 'two fail', actions: [{ kind: 'clear', commandId: 'goal', args: 'clear' }] };
    session.runtimeInfo = async () => ({ ...base, ...(goal ? { goal } : {}) } as never);
    void (async () => { for await (const _ of watchChainTurns(session, ref, causes, turn => turns.push(turn)).observe()) void _; })();
    session.push(input('Go.', 'u1')); session.push(completed());
    await new Promise(resolve => setTimeout(resolve, 0));
    goal = undefined;
    session.push(input('Again.', 'u2')); session.push(completed());
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(turns[0]!.goal).toEqual({ status: 'active', iterations: 2, tokensUsed: 900, tokenBudget: 5000, lastReason: 'two fail' });
    expect(turns[1]).not.toHaveProperty('goal');
  });
});

describe('a turn the agent started itself, and background work at a turn\'s end (coordination gaps design 5)', () => {
  const started = () => event({ type: 'turn_started', provider: 'fake', turnId: 'n' });
  function withBackground(count: { value: number }) {
    const session = new ScriptedSession('fake', 'native', [boundary()]);
    (session as unknown as { nativeEvidence: unknown }).nativeEvidence = { inspectReadiness: async () => ({ cwd: '/', idle: true, pendingInputs: 0, pendingInteractions: 0, activeChildren: count.value }) };
    const causes = new TurnCauses(), turns: TurnReport[] = [], ended: string[] = [], starts: number[] = [];
    let now = 0; const timers = new Map<number, { at: number; run: () => void }>(); let next = 0;
    const ports = { now: () => now, setTimeout: (run: () => void, ms: number) => { timers.set(++next, { at: now + ms, run }); return next; }, clearTimeout: (id: unknown) => { timers.delete(id as number); } };
    void (async () => { for await (const _ of watchChainTurns(session, ref, causes, turn => turns.push(turn), () => {}, undefined, () => {}, { ended: kind => ended.push(kind), started: () => starts.push(now), ports }).observe()) { /* drained */ } })();
    const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setTimeout(resolve, 0)); };
    const advance = async (ms: number) => { now += ms; for (const [id, timer] of [...timers]) if (timer.at <= now) { timers.delete(id); timer.run(); } await settle(); };
    return { session, turns, ended, starts, settle, advance, timers };
  }

  it('reports a turn without input with the framed cause of the last input, answering no message again', async () => {
    const count = { value: 0 };
    const { session, turns, settle } = withBackground(count);
    session.push(input(message('m0123456789ab')));
    session.push(completed({ tokenScope: 'turn', totalTokens: 5 }));
    session.push(started());
    session.push(said('The check passed.', 'a9'));
    session.push(completed({ tokenScope: 'turn', totalTokens: 2 }));
    await settle();
    expect(turns.map(turn => turn.cause)).toEqual([{ kind: 'framed', answers: 'm0123456789ab' }, { kind: 'framed' }]);
    expect(turns[1]).toMatchObject({ finalText: 'The check passed.' });
  });

  it('reports the background work a finished turn left running, and says quiet a minute after it ended with no turn', async () => {
    const count = { value: 2 };
    const { session, turns, ended, settle, advance } = withBackground(count);
    session.push(input('Run the suite in the background.', 'u1'));
    session.push(completed({ tokenScope: 'turn', totalTokens: 5 }));
    await settle();
    expect(turns[0]).toMatchObject({ background: 2 });
    await advance(15_000);
    count.value = 0;
    await advance(15_000); await advance(15_000); await advance(15_000); await advance(15_000);
    await advance(15_000);
    expect(ended).toEqual(['quiet']);
  });

  it('stops watching when the agent starts a turn itself, and reports no background when none runs', async () => {
    const count = { value: 1 };
    const { session, turns, ended, starts, settle, advance, timers } = withBackground(count);
    session.push(input('Start it.', 'u1'));
    session.push(completed({ tokenScope: 'turn', totalTokens: 5 }));
    await settle();
    count.value = 0;
    session.push(started());
    await settle();
    expect(timers.size).toBe(0);
    // The start is told, so a bot's main session records the turn a restart would end (R9).
    expect(starts).toHaveLength(1);
    session.push(completed({ tokenScope: 'turn', totalTokens: 1 }));
    await advance(10 * 60_000);
    expect(ended).toEqual([]);
    expect(turns[1]).not.toHaveProperty('background');
  });
});

describe('the person\'s message and an automatic turn (controller-session-core C42)', () => {
  const started = () => event({ type: 'turn_started', provider: 'fake', turnId: 'n' });
  const restart = restartedText({ since: '2026-12-14T02:45Z', turn: true, background: 0 });
  /** A session that stops a turn as Claude Code does: the stop ends it canceled, unless `stuck`. */
  function stoppable(stuck = false, steer = false) {
    const session = new ScriptedSession('fake', 'native', [boundary()]), log: string[] = [];
    Object.assign(session, { capabilities: { ...session.capabilities, cancel: true, steer }, cancel: async () => { log.push('stop'); if (!stuck) session.push(event({ type: 'turn_canceled', provider: 'fake', turnId: 'n', reason: 'stopped' })); } });
    session.sendMessage = async (text: string) => { log.push(`send ${text}`); };
    Object.assign(session, { sendMessageContent: async (parts: Array<{ type: string; text?: string }>) => { log.push(`content ${parts.map(part => part.text ?? part.type).join(' ')}`); } });
    const causes = new TurnCauses(), turns: TurnReport[] = [];
    const watchedSession = watchChainTurns(session, ref, causes, turn => turns.push(turn), undefined, undefined, undefined, { prioritizeInput: true, ended() {} });
    void (async () => { for await (const _ of watchedSession.observe()) { /* drained */ } })();
    const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setTimeout(resolve, 0)); };
    return { session, watchedSession, log, turns, settle };
  }

  it('passes the person through at once without canceling a steering main session', async () => {
    const { session, watchedSession, log, settle } = stoppable(true, true);
    session.push(started()); session.push(input(restart)); session.push(tool());
    await settle();
    await watchedSession.sendMessage('Progress?');
    expect(log).toEqual(['send Progress?']);
  });

  it('stops the bot\'s own turn after a restart, then sends the person\'s message, which starts its own turn', async () => {
    const { session, watchedSession, log, turns, settle } = stoppable();
    session.push(started()); session.push(input(restart));
    await settle();
    await watchedSession.sendMessage('What happened?');
    expect(log).toEqual(['stop', 'send What happened?']);
    expect(turns).toEqual([expect.objectContaining({ cause: { kind: 'framed' }, outcome: 'interrupted' })]);
  });

  it('stops a turn the agent started itself and a turn a bot\'s message started, for a message with images too', async () => {
    const { session, watchedSession, log, settle } = stoppable();
    session.push(input(message('m0123456789ab'))); session.push(completed({ tokenScope: 'turn', totalTokens: 1 }));
    session.push(started());
    await settle();
    await watchedSession.sendMessageContent!([{ type: 'text', text: 'Look at this.' }, { type: 'image', path: '/a.png', mediaType: 'image/png', sha256: 'x', label: 'a' }]);
    session.push(started()); session.push(input(message('m0123456789ac')));
    await settle();
    await watchedSession.sendMessage('And this.');
    expect(log).toEqual(['stop', 'content Look at this. image', 'stop', 'send And this.']);
  });

  it('leaves the person\'s own turn, an idle session, input for the next turn and framed input alone', async () => {
    const { session, watchedSession, log, settle } = stoppable();
    await watchedSession.sendMessage('Hello.');
    session.push(started()); session.push(input('Hello.', 'u1'));
    await settle();
    await watchedSession.sendMessage('One more thing.');
    session.push(completed()); session.push(started()); session.push(input(restart));
    await settle();
    await watchedSession.sendMessage('Later.', { delivery: 'next_turn' });
    await watchedSession.sendMessage(message('m0123456789ad'));
    expect(log).toEqual(['send Hello.', 'send One more thing.', 'send Later.', `send ${message('m0123456789ad')}`]);
  });

  it('sends the message at the deadline when the stopped turn does not end, never later', async () => {
    vi.useFakeTimers();
    try {
      const { session, watchedSession, log } = stoppable(true);
      session.push(started()); session.push(input(restart));
      await vi.advanceTimersByTimeAsync(0);
      const sending = watchedSession.sendMessage('Still there?');
      await vi.advanceTimersByTimeAsync(YIELD_DEADLINE_MS - 1);
      expect(log).toEqual(['stop']);
      await vi.advanceTimersByTimeAsync(1);
      await sending;
      expect(log).toEqual(['stop', 'send Still there?']);
    } finally { vi.useRealTimers(); }
  });
});

it('correlates only a single live Codex routine echo and its matching native end', async () => {
  const session = new ScriptedSession('codex', 'native', [boundary()]), turns: TurnReport[] = [];
  void (async () => { for await (const _ of watchChainTurns(session, { ...ref, providerId: 'codex' }, new TurnCauses(), turn => turns.push(turn)).observe()) void _; })();
  const text = routineText({ name: 'Inspection', detail: 'run 1', quiet: true });
  const echo = (turnId: string, delivery: 'live' | 'history' = 'live') => event({ type: 'timeline', provider: 'codex', turnId,
    item: { type: 'user_message', text, clientMessageId: 'original' } }, delivery);
  const end = (turnId: string) => event({ type: 'turn_completed', provider: 'codex', turnId });
  session.push(echo('one')); session.push(end('one'));
  session.push(echo('two')); session.push(end('different'));
  session.push(echo('three')); session.push(input('Unrelated', 'person')); session.push(end('three'));
  session.push(echo('four', 'history')); session.push(end('four'));
  session.push(echo('five'));
  session.push(event({ type: 'usage_updated', provider: 'codex', turnId: 'five', usage: { tokenScope: 'session', totalTokens: 42 } }));
  session.push(event({ type: 'turn_canceled', provider: 'codex', turnId: 'five', reason: 'interrupted' }));
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(turns.map(turn => turn.routineEnd?.turnId)).toEqual(['one', undefined, undefined, undefined, 'five']);
  expect(turns[0]?.routineEnd?.inputId).toBe('original');
  expect(turns[4]).toMatchObject({ outcome: 'interrupted', tokens: 42 });
});

it.each(['progress', 'blocked', 'person'] as const)('keeps the initiating input for a same-turn %s steer only', async kind => {
  const session = new ScriptedSession('codex', 'native', [boundary()]), turns: TurnReport[] = [], written: PersonInput[] = [];
  void (async () => { for await (const _ of watchChainTurns(session, { ...ref, providerId: 'codex' }, new TurnCauses(), turn => turns.push(turn),
    message => written.push(message)).observe()) void _; })();
  const routine = routineText({ name: 'Review', detail: 'run 1', quiet: true });
  const steer = kind === 'person' ? 'Check the agenda too.' : taskUpdateText({ taskId: 'task', kind, label: 'Review', body: 'Update' });
  const say = (turnId: string, text: string, clientMessageId: string) => session.push(event({ type: 'timeline', provider: 'codex', turnId,
    item: { type: 'user_message', text, clientMessageId } }));
  const finish = (turnId: string) => session.push(event({ type: 'turn_completed', provider: 'codex', turnId, usage: { tokenScope: 'turn', totalTokens: 42 } }));
  say('one', routine, 'original'); say('one', steer, 'steer'); finish('one');
  say('two', steer, 'later'); finish('two');
  say('three', routine, 'another'); say('different', steer, 'other'); finish('three');
  say('four', routine, 'first'); say('four', routine, 'second'); finish('four');
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(turns.map(turn => turn.routineEnd?.inputId)).toEqual(['original', undefined, undefined, undefined]);
  expect(turns[0]).toMatchObject({ tokens: 42, cause: { kind: kind === 'person' ? 'person' : 'framed' }, routineEnd: { turnId: 'one' } });
  if (kind === 'person') expect(written[0]).toMatchObject({ messageId: 'steer', text: steer });
});
