import { botThreadPath, isBotThread, type BotThread } from '@orchardworks/agent-remote-protocol';
import { withMessageKey } from '../presentation/locale-choice.js';

/**
 * What bots said to each other, as the Relay recorded it (`GET /v1/remote/bots/<botId>/messages`): the one source of the marker lines and
 * the two-party thread, since a bot's timeline never holds the words it sent. The answer is checked against the protocol's schema; anything
 * else is "unavailable". A read is never retried automatically.
 */
export class BotThreadClient {
  constructor(private readonly baseUrl: string, private readonly fetcher: typeof fetch = globalThis.fetch.bind(globalThis)) {}
  async read(botId: string, query: { with?: string; before?: string; limit?: number } = {}): Promise<BotThread> {
    const base = this.baseUrl.endsWith('/') ? this.baseUrl : `${this.baseUrl}/`;
    const response = await this.fetcher(new URL(botThreadPath(botId, query), base), { signal: AbortSignal.timeout(45000) });
    const value = await response.json().catch(() => undefined) as unknown;
    const error = (value as { error?: unknown } | undefined)?.error;
    if (!response.ok) throw typeof error === 'string' ? new Error(error) : withMessageKey(new Error('The messages are unavailable.'), 'timeline.thread.unavailable');
    if (!isBotThread(value)) throw withMessageKey(new Error('The messages are unavailable.'), 'timeline.thread.unavailable');
    return value;
  }
}
