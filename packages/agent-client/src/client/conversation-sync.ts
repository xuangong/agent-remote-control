import type { AgentReplicaState } from '../replica/types.js';

/**
 * Whether the conversation on screen is behind the Relay, as a person should hear it.
 *
 * - `syncing`: the rows are this device's copy of an earlier read (or a replacement epoch is known and not yet read); the first page of the
 *   connection confirms or replaces them, and the state ends with it.
 * - `offline_saved`: the same, while the device has no network; the copy is all there is until the network answers.
 *
 * - `host_offline`: the same, while the computer is not connected: no page will come until it is, unless the Relay holds the conversation itself.
 * - `preparing`: the conversation is read and the Controller is starting the session's runtime; a message sent now waits for it.
 *
 * A replica that has read from the Relay, and one with no rows, are not behind.
 */
export type ConversationSync = 'syncing' | 'offline_saved' | 'host_offline' | 'preparing';

export function conversationSync(replica: AgentReplicaState | undefined, facts: { readonly online: boolean; readonly hostOnline?: boolean }): ConversationSync | undefined {
  const timeline = replica?.timeline;
  if (!replica?.agent || !timeline?.initialized) return undefined;
  const behind = timeline.restoredFromDevice === true || timeline.pendingEpoch !== undefined;
  if (!behind) return facts.online && replica.sessionControl?.preparing === true ? 'preparing' : undefined;
  if (!facts.online) return 'offline_saved';
  return facts.hostOnline === false ? 'host_offline' : 'syncing';
}
