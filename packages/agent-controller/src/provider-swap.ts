import type { AgentHostProviderRegistration } from './session-core/types.js';

/**
 * A provider registration whose program can change while sessions run.
 *
 * Purpose. The Host holds one registration per coding agent for as long as the Controller runs. When the owner chooses another executable, the
 * Controller starts a second registration on it. This module keeps the Host's registration the same object and moves new work to the newest one.
 *
 * Contract.
 * - `registration` never changes identity; its `adapter` and `directory` forward to the newest generation.
 * - `replace(next)` makes `next` the newest generation. Sessions opened, created or resumed from then on run on it.
 * - A session that was running on an older generation keeps it: every call about that session's native id reaches the generation that runs it,
 *   for as long as that session has not been disposed. Every other call reaches the newest generation.
 * - An older generation closes once its last running session is disposed, or at once when it has none. Closing the directory closes every
 *   generation that is still open, once.
 * - The hooks the Host sets on a directory (`set*` methods) are remembered, given to each new generation and given to every open one.
 *
 * Mutable state: the generations and the remembered hooks, kept only here.
 */
export interface SwappableRegistration {
  readonly registration: AgentHostProviderRegistration;
  replace(next: AgentHostProviderRegistration): void;
  /** Generations still open: 1 when nothing waits for a session to end. */
  readonly generations: number;
}

/** The directory methods whose first argument is the native id of one session. */
const aboutOneSession = ['sessionSummary', 'validateSessionRename', 'sessionTitle', 'renameSession', 'requiresController', 'canReleaseSession', 'divergedAt',
  'checkDivergence', 'reconcileIdleSession', 'sessionReleased', 'sessionWorkspace', 'forkSession', 'sourceReference', 'setSourceReferenceRemoved',
  'validatePromptEdit', 'open', 'openChild'] as const;

interface Generation { registration: AgentHostProviderRegistration; running: Map<object, string | undefined>; closed: boolean }
type Loose = Record<string, (...args: unknown[]) => unknown>;
interface Disposable { dispose(): Promise<void> }

export function createSwappableRegistration(initial: AgentHostProviderRegistration): SwappableRegistration {
  const generations: Generation[] = [{ registration: initial, running: new Map(), closed: false }];
  const hooks = new Map<string, unknown[]>();
  const newest = () => generations[generations.length - 1]!;
  const open = () => generations.filter(item => !item.closed);

  async function close(generation: Generation): Promise<void> {
    if (generation.closed) return;
    generation.closed = true;
    await generation.registration.directory.close();
  }
  async function closeIfIdle(generation: Generation): Promise<void> {
    if (generation !== newest() && generation.running.size === 0) await close(generation);
  }
  /** The generation that runs this session, or the newest when none does. */
  function runningOn(nativeSessionId: unknown): Generation {
    return open().find(item => item !== newest() && [...item.running.values()].includes(nativeSessionId as string)) ?? newest();
  }
  function track<T extends Disposable>(generation: Generation, session: T, nativeSessionId?: string): T {
    generation.running.set(session, nativeSessionId);
    const dispose = session.dispose.bind(session);
    session.dispose = async () => { try { await dispose(); } finally { generation.running.delete(session); await closeIfIdle(generation); } };
    return session;
  }

  const adapter = new Proxy(initial.adapter, {
    get(_, key) {
      const generation = newest(), target = generation.registration.adapter as unknown as Record<PropertyKey, unknown>;
      if (key === 'createSession') return async (config: { sessionId?: string }) => track(generation, await (target.createSession as (value: unknown) => Promise<Disposable>)(config), config.sessionId);
      if (key === 'resumeSession') return async (handle: { sessionId?: string }, ...rest: unknown[]) =>
        track(generation, await (target.resumeSession as (...values: unknown[]) => Promise<Disposable>)(handle, ...rest), handle?.sessionId);
      const value = target[key];
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });

  const directory = new Proxy(initial.directory, {
    get(_, key) {
      if (key === 'close') return async () => { await Promise.all(open().map(close)); };
      const current = newest().registration.directory as unknown as Loose & Record<PropertyKey, unknown>;
      if (typeof key === 'string' && (aboutOneSession as readonly string[]).includes(key)) {
        // A method the provider lacks stays absent, as the Host tests for optional ones.
        if (typeof current[key] !== 'function') return undefined;
        return (nativeSessionId: unknown, ...rest: unknown[]) => {
          const generation = runningOn(nativeSessionId), target = generation.registration.directory as unknown as Loose;
          const result = target[key]!(nativeSessionId, ...rest);
          if (key !== 'open' && key !== 'openChild') return result;
          return Promise.resolve(result).then(session => track(generation, session as Disposable, key === 'open' ? nativeSessionId as string : rest[0] as string));
        };
      }
      if (typeof key === 'string' && key.startsWith('set') && typeof current[key] === 'function') {
        return (...args: unknown[]) => {
          hooks.set(key, args);
          for (const generation of open()) (generation.registration.directory as unknown as Loose)[key]?.(...args);
        };
      }
      const value = current[key];
      return typeof value === 'function' ? value.bind(current) : value;
    },
  });

  const registration: AgentHostProviderRegistration = {
    adapter, directory,
    ...(initial.preservesWorkOnDisconnect === undefined ? {} : { preservesWorkOnDisconnect: initial.preservesWorkOnDisconnect }),
    ...(initial.nativePermissionControl === undefined ? {} : { nativePermissionControl: initial.nativePermissionControl }),
    get nativeVersion() { return newest().registration.nativeVersion; },
    get nativeExecutable() { return newest().registration.nativeExecutable; },
  };

  return {
    registration,
    get generations() { return open().length; },
    replace(next) {
      for (const [key, args] of hooks) (next.directory as unknown as Loose)[key]?.(...args);
      const previous = newest();
      generations.push({ registration: next, running: new Map(), closed: false });
      void closeIfIdle(previous);
    },
  };
}
