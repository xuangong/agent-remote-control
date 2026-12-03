import { AsyncLocalStorage } from 'node:async_hooks';
import type { SessionRequestSummary } from '@orchardworks/agent-remote-protocol';
import { createStages, type Stages } from './stages.js';

/**
 * Request scope: the request an open or a send belongs to, carried through the awaits that serve it, so a stage or a wait registered deep in the
 * code finds its request without every function taking a parameter.
 *
 * Contract.
 * - Q1 `runInRequest(scope, work)` runs `work` and everything it awaits inside `scope`; `currentRequest()` reads it there and is undefined outside.
 * - Q2 `runStage(name, work)` is a stage of the current request, and with no request it is `work` alone.
 * - Q3 A scope holds identifiers and numbers only: the request id, the kind, the digest of the session and, for the Controller's own lookups, the
 *   session's ids (never written to a record or a log).
 */
export interface RequestScope {
  readonly requestId: string;
  readonly operation: SessionRequestSummary['operation'];
  readonly startedAt: number;
  readonly stages: Stages;
  readonly timeline: Array<{ atMs: number; event: string }>;
  sessionRef?: string;
  providerId?: string;
  /** For the Controller's own lookups of the session; never recorded. */
  agentId?: string;
  nativeSessionId?: string;
  /** The parts of the extension contract that differ, by name, when the request found a runtime opened with another one. */
  extensions?: { added: string[]; removed: string[]; changed: string[] };
  /** The open repeated an earlier native start failure instead of starting the session. */
  startBackoff?: boolean;
  hung: boolean;
}

const storage = new AsyncLocalStorage<RequestScope>();

export function createRequestScope(input: Pick<RequestScope, 'requestId' | 'operation'> & Partial<Pick<RequestScope, 'sessionRef' | 'providerId' | 'agentId' | 'nativeSessionId'>>, now: () => number): RequestScope {
  return { ...input, startedAt: now(), stages: createStages(now), timeline: [], hung: false };
}
export function runInRequest<T>(scope: RequestScope, work: () => T): T { return storage.run(scope, work); }
export function currentRequest(): RequestScope | undefined { return storage.getStore(); }
export async function runStage<T>(name: string, work: () => Promise<T> | T): Promise<T> {
  const scope = storage.getStore();
  return scope ? scope.stages.run(name, work) : work();
}
