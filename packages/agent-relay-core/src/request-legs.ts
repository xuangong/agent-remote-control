import type { RelayRequestLeg } from '@orchardworks/agent-remote-protocol';

/**
 * The Relay's leg of each request it sent to a Host: when it sent it, what the Host answered (status and error code) or how it ended
 * without an answer, as plain events with times relative to the start. The page and the owner read it to tell where a slow or failed
 * open stopped.
 *
 * Contract: `sent` starts a leg, `answered` and `ended` close it and the first closing wins. Each Host keeps its last 200 legs and a leg
 * is forgotten 24 hours after it started. A leg holds metadata only: never a request or response body, a path with its query, or a
 * session id. A code the Host returned is kept only when it is a plain label.
 *
 * Ports: the clock. It is in memory and starts empty with the process.
 */
export const REQUEST_LEGS_PER_HOST = 200;
export const REQUEST_LEG_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_EVENTS = 16;
const CODE_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;

export type RequestLegEnding = 'timeout' | 'failed' | 'host_disconnected';
const ENDING_EVENT: Record<RequestLegEnding, string> = { timeout: 'rpc_timeout', failed: 'rpc_failed', host_disconnected: 'host_disconnected' };

/** A short label of what a Host path does; anything else is `other`. */
export function requestKind(path: string): string {
  const bare = path.split('?')[0]!;
  if (bare === '/remote/attach') return 'attach';
  if (bare === '/remote/child/attach') return 'child_attach';
  if (bare === '/remote/create') return 'create';
  if (bare === '/remote/catalog' || bare.startsWith('/remote/catalog/')) return 'catalog';
  return 'other';
}

export interface RequestLegsPorts { now(): number }

export function createRequestLegs(ports: RequestLegsPorts) {
  const { now } = ports;
  const byHost = new Map<string, Map<string, RelayRequestLeg>>();
  function live(hostId: string): Map<string, RelayRequestLeg> | undefined {
    const legs = byHost.get(hostId);
    if (!legs) return undefined;
    for (const [requestId, leg] of legs) { if (now() - leg.startedAt >= REQUEST_LEG_TTL_MS) legs.delete(requestId); else break; }
    return legs;
  }
  function close(hostId: string, requestId: string, outcome: RelayRequestLeg['outcome'], event: RelayRequestLeg['events'][number]['event'], extra: { status?: number; code?: string } = {}) {
    const leg = live(hostId)?.get(requestId);
    if (!leg || leg.outcome !== 'pending') return;
    leg.outcome = outcome;
    if (leg.events.length < MAX_EVENTS) leg.events.push({ atMs: Math.max(0, now() - leg.startedAt), event, ...extra });
  }
  return {
    sent(hostId: string, requestId: string, path: string): void {
      const legs = live(hostId) ?? new Map<string, RelayRequestLeg>();
      byHost.set(hostId, legs);
      legs.delete(requestId);
      legs.set(requestId, { requestId, hostId, kind: requestKind(path), startedAt: now(), outcome: 'pending', events: [{ atMs: 0, event: 'rpc_sent' }] });
      while (legs.size > REQUEST_LEGS_PER_HOST) legs.delete(legs.keys().next().value!);
    },
    answered(hostId: string, requestId: string, status: number, body: string): void {
      let code: unknown;
      try { code = (JSON.parse(body) as { code?: unknown } | null)?.code; } catch { code = undefined; }
      close(hostId, requestId, 'answered', 'rpc_answered', { status, ...(typeof code === 'string' && CODE_PATTERN.test(code) ? { code } : {}) });
    },
    ended(hostId: string, requestId: string, outcome: RequestLegEnding): void { close(hostId, requestId, outcome, ENDING_EVENT[outcome]); },
    get(hostId: string, requestId: string): RelayRequestLeg | undefined {
      const leg = live(hostId)?.get(requestId);
      return leg && structuredClone(leg);
    },
    forget(hostId: string): void { byHost.delete(hostId); },
  };
}

export type RequestLegs = ReturnType<typeof createRequestLegs>;
