import { describe, expect, it } from 'vitest';
import { defaultPriority, type PriorityFacts } from './message-default-priority.js';

const none: PriorityFacts = { senderIsChief: false, itemForReceiver: false, answersRequest: false };

describe('the priority of a message whose sender names none', () => {
  it.each([
    ['a plain message', {}, 'normal'],
    ['a question the sender waits on', { status: 'needs_input' }, 'urgent'],
    ['a result', { status: 'done' }, 'urgent'],
    ['a failure', { status: 'failed' }, 'urgent'],
    ['progress', { status: 'progress' }, 'normal'],
    ['a message about an item the receiver does', { itemForReceiver: true }, 'urgent'],
    ['an answer to a request the receiver waits on', { answersRequest: true }, 'urgent'],
    ['a message from the receiver\'s chief', { senderIsChief: true }, 'urgent'],
  ] as const)('%s goes %s', (_, facts, priority) => {
    expect(defaultPriority({ ...none, ...facts })).toBe(priority);
  });

  it('never makes an ack urgent, whoever sends it and whatever it names', () => {
    expect(defaultPriority({ status: 'ack', senderIsChief: true, itemForReceiver: true, answersRequest: true })).toBeUndefined();
  });
});
