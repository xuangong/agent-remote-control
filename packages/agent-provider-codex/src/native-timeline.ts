import { readCodexHistoryPage } from '@orchardworks/codex-daemon-client';
import type { AgentNativeTimelinePage, ProviderObservation } from '@orchardworks/agent-provider-sdk';
import type { CodexAppServerTransport } from './app-server-transport.js';
import { CodexCommunicationHistory } from './communication-history.js';
import { projectCodexThreadHistory } from './history.js';
import { CodexImageRegistry } from './images.js';
import { isRecord } from './native.js';

/** The page size of `readNativeTimeline` when the caller names none. */
export const DEFAULT_NATIVE_TIMELINE_ITEMS = 200;
const MAX_NATIVE_TIMELINE_ITEMS = 1000;

/**
 * One page of a thread's timeline newest first, read from the Host's app-server with `thread/read` (metadata) and `thread/turns/list`
 * (the turns, natively paged, newest first). The thread is never resumed and no turn starts. Each native page of turns is projected as
 * the resumed session projects it (`projectCodexThreadHistory`, then the communication supplement), so the observations equal what a
 * reread gives for those turns. A page is whole native pages of turns, read until it holds `limit` items: it may hold up to one native
 * page (ten turns) more, and a turn is never split. A server without turn pagination answers the first read with the whole thread,
 * which is then the only page.
 */
export async function readCodexNativeTimeline(transport: Pick<CodexAppServerTransport, 'request'>, threadId: string,
  options: { cursor?: string; limit?: number } = {}): Promise<AgentNativeTimelinePage> {
  const limit = options.limit ?? DEFAULT_NATIVE_TIMELINE_ITEMS;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_NATIVE_TIMELINE_ITEMS) throw new Error('Invalid Codex timeline page limit.');
  if (options.cursor !== undefined && (typeof options.cursor !== 'string' || !options.cursor || options.cursor.length > 4096)) throw new Error('Invalid Codex timeline cursor.');
  const metadata = await transport.request('thread/read', { threadId, includeTurns: false });
  if (!isRecord(metadata) || !isRecord(metadata.thread) || metadata.thread.id !== threadId) throw new Error('Codex session metadata is unavailable.');
  const communication = new CodexCommunicationHistory(id => transport.request('thread/read', { threadId: id, includeTurns: false }));
  const images = new CodexImageRegistry(threadId);
  const keys = new Set<string>();
  let observations: ProviderObservation[] = [];
  let cursor = options.cursor;
  try {
    do {
      const page = await readCodexHistoryPage(transport, threadId, { ...(cursor === undefined ? {} : { cursor }), metadata });
      const projected = await communication.supplement(page, projectCodexThreadHistory(page, threadId, { images }));
      observations = [...projected, ...observations];
      for (const observation of projected) keys.add(observation.itemIdentity?.key ?? observation.sourceKey);
      cursor = page.historyCursor;
    } while (cursor !== undefined && keys.size < limit);
  } finally { images.stop(); }
  return { observations, ...(cursor === undefined ? {} : { olderCursor: cursor }) };
}
