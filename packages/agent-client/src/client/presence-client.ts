import { PRESENCE_ACTIONS, PRESENCE_STATES, type PresenceAction, type PresenceRecord } from '@orchardworks/agent-remote-protocol';
import { withMessageKey } from '../presentation/locale-choice.js';

/** The shape the page relies on; the Relay validates the rest with the protocol's schema before it answers. */
function isRecord(value: unknown): value is PresenceRecord {
  const record = value as Partial<PresenceRecord> | null;
  const state = (item: unknown) => typeof item === 'string' && (PRESENCE_STATES as readonly string[]).includes(item);
  return !!record && typeof record === 'object' && typeof record.botId === 'string' && Array.isArray(record.actions) && record.actions.every(item => (PRESENCE_ACTIONS as readonly string[]).includes(item))
    && Array.isArray(record.history) && record.history.every(item => !!item && typeof item.at === 'number' && state(item.to)) && (record.current === undefined || state(record.current.state));
}

/**
 * A bot's presence record and the owner's actions on it (`GET /v1/remote/bots/<botId>/presence`, `POST .../presence/actions`). The answer is checked for
 * the shape the page reads; anything else is "unavailable". An action is never retried automatically.
 */
export class PresenceClient {
  constructor(private readonly baseUrl: string, private readonly fetcher: typeof fetch = globalThis.fetch.bind(globalThis)) {}
  private async request(botId: string, path: string, body?: unknown): Promise<PresenceRecord> {
    const base = this.baseUrl.endsWith('/') ? this.baseUrl : `${this.baseUrl}/`;
    const response = await this.fetcher(new URL(`v1/remote/bots/${encodeURIComponent(botId)}/presence${path}`, base), {
      signal: AbortSignal.timeout(45000), ...(body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    });
    const value = await response.json().catch(() => undefined) as unknown;
    const error = (value as { error?: unknown } | undefined)?.error;
    if (!response.ok) throw typeof error === 'string' ? new Error(error) : withMessageKey(new Error('The status log is unavailable.'), 'presence.log.unavailable');
    if (!isRecord(value)) throw withMessageKey(new Error('The status log is unavailable.'), 'presence.log.unavailable');
    return value;
  }
  read(botId: string): Promise<PresenceRecord> { return this.request(botId, ''); }
  act(botId: string, action: PresenceAction): Promise<PresenceRecord> { return this.request(botId, '/actions', { action }); }
}
