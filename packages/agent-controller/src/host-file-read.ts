import type { AgentRemoteHttpResult, AgentRemoteRelay, RemoteHostControlRequest } from '@orchardworks/agent-session-runtime';

import type { ConversationSession } from './conversation-file-roots.js';
import { json, parseBody } from './session-core/requests.js';

/**
 * `POST /remote/file-read` (message-links L16): a session's file read answered from its conversation's folders, without its runtime and
 * beside a resume in progress. The body names the native session and carries the page's message; 200 carries the answer, 204 leaves the
 * read to the session's stream, 400 refuses a request that names no session or message.
 */
export function createHostFileRead(relay: AgentRemoteRelay, rootsOf: (session: ConversationSession) => Promise<readonly string[]>) {
  return async (request: RemoteHostControlRequest): Promise<AgentRemoteHttpResult> => {
    if (request.method !== 'POST' || !request.sessionId || !relay.earlyFileRead) return json(400, { error: 'A session is required.', code: 'invalid_request' });
    let body: Record<string, unknown>;
    try { body = parseBody(request.body); } catch { return json(400, { error: 'Remote Host body is invalid.', code: 'invalid_request' }); }
    const { providerId, nativeSessionId, message } = body;
    if (typeof providerId !== 'string' || typeof nativeSessionId !== 'string' || typeof message !== 'string') return json(400, { error: 'A native session and a message are required.', code: 'invalid_request' });
    const answer = await relay.earlyFileRead(request.sessionId, message, () => rootsOf({ providerId, nativeSessionId })).catch(() => undefined);
    return answer === undefined ? { status: 204, body: '' } : { status: 200, body: answer };
  };
}
