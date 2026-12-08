import { isMoveReadiness, isMoveStatus, type MoveReadiness, type MoveStatus, type MoveTarget } from '@orchardworks/agent-remote-protocol';
import { withMessageKey } from '../presentation/locale-choice.js';

/** A refusal of the Relay: its code (a `MoveRefusal`, or another error code) and its words. */
export class MoveRefused extends Error {
  constructor(readonly code: string | undefined, message: string) { super(message); }
}

/**
 * A bot's move to another Host (`GET /v1/remote/bots/<botId>/move`, `POST` with the target), and the target folder's readiness
 * (`GET …/move/check?hostId&providerId&cwd`). The answer is checked against the protocol's schema;
 * a refusal keeps the Relay's code so the page words it. A start is never retried automatically.
 */
export class MoveClient {
  constructor(private readonly baseUrl: string, private readonly fetcher: typeof fetch = globalThis.fetch.bind(globalThis)) {}
  private async request(botId: string, body?: MoveTarget): Promise<MoveStatus> {
    const value = await this.send(`v1/remote/bots/${encodeURIComponent(botId)}/move`, body);
    if (!isMoveStatus(value)) throw withMessageKey(new Error('The move is unavailable.'), 'move.unavailable');
    return value;
  }
  private async send(path: string, body?: MoveTarget): Promise<unknown> {
    const base = this.baseUrl.endsWith('/') ? this.baseUrl : `${this.baseUrl}/`;
    const response = await this.fetcher(new URL(path, base), {
      signal: AbortSignal.timeout(45000), ...(body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    });
    const value = await response.json().catch(() => undefined) as { error?: unknown; code?: unknown } | undefined;
    if (!response.ok) throw typeof value?.error === 'string' ? new MoveRefused(typeof value.code === 'string' ? value.code : undefined, value.error) : withMessageKey(new Error('The move is unavailable.'), 'move.unavailable');
    return value;
  }
  status(botId: string): Promise<MoveStatus> { return this.request(botId); }
  start(botId: string, target: MoveTarget): Promise<MoveStatus> { return this.request(botId, target); }
  /** Whether the target folder is ready for the bot: read-only, asked again whenever the person changes the target. */
  async check(botId: string, target: MoveTarget): Promise<MoveReadiness> {
    const value = await this.send(`v1/remote/bots/${encodeURIComponent(botId)}/move/check?${new URLSearchParams({ hostId: target.hostId, providerId: target.providerId, cwd: target.cwd })}`);
    if (!isMoveReadiness(value)) throw withMessageKey(new Error('The move is unavailable.'), 'move.unavailable');
    return value;
  }
}
