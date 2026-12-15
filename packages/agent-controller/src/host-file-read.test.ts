import { describe, expect, it, vi } from 'vitest';
import type { AgentRemoteRelay } from '@orchardworks/agent-session-runtime';

import { createHostFileRead } from './host-file-read.js';

const request = (body: unknown) => ({ requestId: 'r', method: 'POST' as const, path: '/remote/file-read', sessionId: 'agent-1' as string | undefined, body: JSON.stringify(body) });
const body = { providerId: 'claude', nativeSessionId: 'native-1', message: '{"type":"resource_resolve_request"}' };

describe('a session\'s file read on the Host, without its runtime (message-links L16)', () => {
  it('answers from the folders of the named native session, and leaves to the stream what it does not answer', async () => {
    const rootsOf = vi.fn(async () => ['/work']);
    let answer: string | undefined = '{"type":"resource_resolve_response"}';
    const earlyFileRead = vi.fn(async (_agentId: string, _raw: string, roots: () => Promise<readonly string[]>) => { await roots(); return answer; });
    const read = createHostFileRead({ earlyFileRead } as unknown as AgentRemoteRelay, rootsOf);
    expect(await read(request(body))).toEqual({ status: 200, body: answer });
    expect(earlyFileRead).toHaveBeenCalledWith('agent-1', body.message, expect.any(Function));
    expect(rootsOf).toHaveBeenCalledWith({ providerId: 'claude', nativeSessionId: 'native-1' });
    answer = undefined;
    expect(await read(request(body))).toEqual({ status: 204, body: '' });
  });

  it('refuses a request that names no session, no native session or no message', async () => {
    const read = createHostFileRead({ earlyFileRead: async () => 'x' } as unknown as AgentRemoteRelay, async () => []);
    for (const refused of [{ ...request(body), sessionId: undefined }, request({ ...body, message: undefined }), request({ ...body, nativeSessionId: 1 }), { ...request(body), body: 'not json' }])
      expect((await read(refused)).status).toBe(400);
  });
});
