import type { RelayEnvironment } from './relay-object.js';
import { routeKey } from './runtime-cost-log.js';

/**
 * Calls the Relay object. A call the runtime fails (the object was reset, overloaded, or exceeded a limit) is logged with the runtime's
 * reason and the route's kind, then fails as before; the reason is the runtime's own text, which holds no request data.
 */
export async function callRelay(env: RelayEnvironment, request: Request, write: (line: string) => void = line => console.error(line)): Promise<Response> {
  const route = routeKey(request.method, request.url);
  try { return await env.RELAY.getByName('primary').fetch(request); }
  catch (error) {
    const flags = error as { retryable?: unknown; overloaded?: unknown; remote?: unknown; durableObjectReset?: unknown };
    write(JSON.stringify({ event: 'relay_object_failed', route, ...(env.CF_VERSION_METADATA?.id ? { workerVersionId: env.CF_VERSION_METADATA.id } : {}),
      reason: (error instanceof Error ? error.message : String(error)).slice(0, 300),
      ...Object.fromEntries((['retryable', 'overloaded', 'remote', 'durableObjectReset'] as const).filter(key => typeof flags?.[key] === 'boolean').map(key => [key, flags[key]])) }));
    throw error;
  }
}
