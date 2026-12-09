/**
 * The priority of a bot's message whose sender named none (coordination gaps design 4). Work someone waits on goes urgent without the
 * sender having to remember it: a question or a result, a message from the receiver's chief, a message about an item the receiver does,
 * and an answer to a request the receiver sent. Anything else goes normal. An ack has no priority: it waits for the receiver's next input.
 */
import type { MessagePriority } from '@orchardworks/agent-remote-protocol';

export interface PriorityFacts {
  /** The status the sender gave the message, if any. */
  status?: string;
  /** The sender is the receiver's chief. */
  senderIsChief: boolean;
  /** The message names a board item that the receiver is the assignee of, or the receiver is the sender's staff. */
  itemForReceiver: boolean;
  /** The message answers (reply_to) a message of the receiver that went urgent: a request, a handoff or a question it waits on. */
  answersRequest: boolean;
}

export function defaultPriority(facts: PriorityFacts): MessagePriority | undefined {
  if (facts.status === 'ack') return undefined;
  if (facts.status === 'needs_input' || facts.status === 'done' || facts.status === 'failed') return 'urgent';
  return facts.senderIsChief || facts.itemForReceiver || facts.answersRequest ? 'urgent' : 'normal';
}
