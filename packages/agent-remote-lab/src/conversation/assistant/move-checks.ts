/**
 * What the move dialog checks before it asks the Relay (`bot-migration.md`, M18): the refusal rule the Relay applies (`moveRefusal`), read with
 * what the page knows, with the target folder's readiness the Relay answered (`moveReadiness`). The page does not know a computer's load or
 * whether the Relay keeps the bot's journal; the Relay checks those on start and its refusal is shown with the same words.
 */
import { MOVE_COOLDOWN_MS, moveRefusal, type MoveReadiness, type MoveRefusal, type MoveStatus } from '@orchardworks/agent-remote-protocol';
import type { MoveHost } from '@orchardworks/agent-client-web/react';

export type MoveCheckKey = 'online' | 'provider' | 'idle' | 'cooldown';
export interface MoveChecks {
  /** Each check the page can make, passed or not, in the order the dialog lists them. */
  readonly checks: ReadonlyArray<{ readonly key: MoveCheckKey; readonly ok: boolean }>;
  /** The first refusal of the shared rule, or undefined when the dialog may ask the Relay. */
  readonly refusal: MoveRefusal | undefined;
}

export function moveChecks(input: { now: number; status: MoveStatus; host: MoveHost | undefined; providerId: string; activity: 'idle' | 'working' | 'needs_you'; readiness?: MoveReadiness }): MoveChecks {
  const { now, status, host, providerId, activity, readiness } = input;
  const last = status.moves[0], active = status.move?.phase === 'checkpoint' || status.move?.phase === 'moving';
  const target = host ? { online: host.online, overloaded: false, providerPresent: host.providers.some(provider => provider.providerId === providerId) } : undefined;
  const refusal = moveRefusal({ now, active, ...(last ? { lastMoveAt: last.at } : {}), same: status.current.hostId === host?.id && status.current.providerId === providerId,
    ...(target ? { target } : {}), ...(readiness ? { targetReady: readiness.ready } : {}), activity, sourceJournal: true });
  return { refusal, checks: [
    { key: 'online', ok: !!target?.online },
    { key: 'provider', ok: !!target?.providerPresent },
    { key: 'idle', ok: activity === 'idle' },
    { key: 'cooldown', ok: !last || now - last.at >= MOVE_COOLDOWN_MS },
  ] };
}
