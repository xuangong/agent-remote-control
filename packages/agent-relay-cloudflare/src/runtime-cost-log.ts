import { AsyncLocalStorage } from 'node:async_hooks';
import type { RelayStateCommitMetrics } from '@orchardworks/agent-relay-core';

export interface RuntimeCostLogContext { runtimeInstanceId: string; workerVersionId?: string }
interface Cost { n: number; commits: number; commitMs: number; written: number; maxCommits: number }
interface Scope { commits: number; commitMs: number; written: number; open: boolean }
const rounded = (value: number) => Math.round(value * 10) / 10;
const empty = (): Cost => ({ n: 0, commits: 0, commitMs: 0, written: 0, maxCommits: 0 });

/**
 * The route of a request with its identifiers removed, so a log line names the kind of work and never an account, Host or session:
 * a segment that is not a short lowercase word or an API version becomes `:id`, and the account prefix `/u/<id>` is dropped.
 */
export function routeKey(method: string, url: string): string {
  let segments = new URL(url).pathname.split('/').filter(Boolean);
  if (segments[0] === 'u' && segments.length > 1) segments = segments.slice(2);
  return `${method} /${segments.map(segment => /^(?:v\d{1,2}|[a-z][a-z-]{0,23})$/.test(segment) ? segment : ':id').join('/')}`;
}

/** The isolate's heap in bytes where the runtime reports it; undefined elsewhere. */
export function heapUsed(): number | undefined {
  try {
    const usage = (globalThis as { process?: { memoryUsage?: () => { heapUsed?: number } } }).process?.memoryUsage?.();
    return typeof usage?.heapUsed === 'number' && usage.heapUsed > 0 ? usage.heapUsed : undefined;
  } catch { return undefined; }
}

/**
 * Operator diagnostics of what each kind of request costs the Relay object, in the Worker log: one line when the object starts, and one
 * per minute with requests, the state commits each route caused, the commits no request caused (sockets, alarms, timers) and the heap.
 * Counts and durations only; never account, session or content data. The runtime's clock advances only at I/O, so commit time is
 * mostly storage time.
 */
export function createRuntimeCostLog(context: RuntimeCostLogContext, write: (line: string) => void = line => console.log(line), now = Date.now,
  windowMs = 60_000, memory: () => number | undefined = heapUsed) {
  const scopes = new AsyncLocalStorage<Scope>();
  let startedAt: number | undefined, routes = new Map<string, Cost>(), background = empty();
  function flush() {
    if (startedAt === undefined) return;
    const heap = memory();
    const view = (cost: Cost) => ({ ...cost, commitMs: rounded(cost.commitMs) });
    write(JSON.stringify({ event: 'relay_runtime_costs', ...context, windowMs: now() - startedAt, routes: Object.fromEntries([...routes].map(([key, cost]) => [key, view(cost)])),
      background: view(background), ...(heap !== undefined ? { heapUsed: heap } : {}) }));
    startedAt = undefined; routes = new Map(); background = empty();
  }
  const opened = () => { startedAt ??= now(); };
  const due = () => { if (startedAt !== undefined && now() - startedAt >= windowMs) flush(); };
  return {
    /** The object started; `reason` says whether a request or alarm woke it, or the core was rebuilt after a failure. */
    started(reason: string, loaded: { records: number; bytes: number }) {
      const heap = memory();
      write(JSON.stringify({ event: 'relay_object_started', ...context, reason, loaded, ...(heap !== undefined ? { heapUsed: heap } : {}) }));
    },
    /** Runs one request, counting the commits made while it is handled. */
    async request<T>(route: string, run: () => Promise<T>): Promise<T> {
      opened();
      const scope: Scope = { commits: 0, commitMs: 0, written: 0, open: true };
      try { return await scopes.run(scope, run); }
      finally {
        scope.open = false;
        const cost = routes.get(route) ?? empty(); routes.set(route, cost);
        cost.n++; cost.commits += scope.commits; cost.commitMs += scope.commitMs; cost.written += scope.written; cost.maxCommits = Math.max(cost.maxCommits, scope.commits);
        due();
      }
    },
    commit(metrics: RelayStateCommitMetrics) {
      opened();
      const scope = scopes.getStore(), written = metrics.store?.written ?? 0;
      // A socket's messages and a timer a request set run after it; their commits count as background.
      if (scope?.open) { scope.commits++; scope.commitMs += metrics.durationMs; scope.written += written; }
      else { background.n++; background.commits++; background.commitMs += metrics.durationMs; background.written += written; background.maxCommits = 1; }
      due();
    },
    flush,
  };
}
