import { Value } from '@sinclair/typebox/value';
import { describe, expect, it } from 'vitest';
import { assistantMessageText, BotMessageResult, isTeamHostCall, parseTaskInputs, TeamMessage } from './index.js';

const owner = { providerId: 'claude', nativeSessionId: 'main' };
describe('message priority on the wire', () => {
  it('lets a bot send a message urgent or normal, and nothing else', () => {
    for (const priority of ['urgent', 'normal']) expect(isTeamHostCall({ action: 'bot_message', owner, operationId: 'op', to: 'Tracker', text: 'Hi.', priority })).toBe(true);
    expect(isTeamHostCall({ action: 'bot_message', owner, operationId: 'op', to: 'Tracker', text: 'Hi.' })).toBe(true);
    expect(isTeamHostCall({ action: 'bot_message', owner, operationId: 'op', to: 'Tracker', text: 'Hi.', priority: 'now' })).toBe(false);
  });
  it('keeps the priority on the queued message and says in the result what a message was sent as', () => {
    expect(Value.Check(TeamMessage, { id: 'x', from: 'a', to: 'b', text: 't', status: 'queued', createdAt: 1, priority: 'normal' })).toBe(true);
    expect(Value.Check(TeamMessage, { id: 'x', from: 'a', to: 'b', text: 't', status: 'queued', createdAt: 1, priority: 'low' })).toBe(false);
    expect(Value.Check(BotMessageResult, { outcome: 'delivered', priority: 'normal', reason: 'urgent limit' })).toBe(true);
  });
  it('marks an urgent message in its frame, which parses back', () => {
    const text = assistantMessageText({ messageId: 'm0123456789ab', from: 'Chief', body: 'Stop the deploy.', urgent: true, replyTo: 'm0123456789ac' });
    expect(text.split('\n')[0]).toBe('[Message from Chief · m0123456789ab · reply to m0123456789ac · urgent]');
    expect(parseTaskInputs(text)).toEqual([expect.objectContaining({ kind: 'assistant', urgent: true, replyTo: 'm0123456789ac', body: 'Stop the deploy.' })]);
    expect(parseTaskInputs(assistantMessageText({ messageId: 'm0123456789ab', from: 'Chief', body: 'FYI.' }))![0]).not.toHaveProperty('urgent');
  });
});
