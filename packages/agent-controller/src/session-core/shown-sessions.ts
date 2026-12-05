import type { SessionBinding } from './types.js';

/**
 * Shown sessions: the sessions of this Host that pages show, as the Relay last said (`journal_shown`). A shown session's idle entry is
 * marked shown, which keeps it resident and live (`residency.ts`, R1).
 *
 * Contract.
 * - `update(sessionKeys)` takes the complete set the Relay sent, which replaces the one before, and marks every bound session shown or
 *   not shown.
 * - A key whose session is not bound yet is kept: `apply(binding)`, called once the session is attached and watched, marks it, so a session
 *   a page showed before the Controller bound it is resident from its first attachment.
 * - A key is the journal's session key, `<providerId>:<nativeSessionId>`.
 *
 * - `warm(sessionKeys)` takes the complete set the warm keeper admits, and keeps those sessions resident too: a session is marked while a page shows it or the keeper keeps it warm.
 *
 * Ports: the bindings and the idle entries' `show`.
 */
export function createShownSessions(ports: { bindings(): Iterable<SessionBinding>; show(agentId: string, shown: boolean): void }) {
  let shown = new Set<string>();
  let warm = new Set<string>();
  const kept = (binding: Pick<SessionBinding, 'providerId' | 'nativeSessionId'>) => shown.has(keyOf(binding)) || warm.has(keyOf(binding));
  const keyOf = (binding: Pick<SessionBinding, 'providerId' | 'nativeSessionId'>) => `${binding.providerId}:${binding.nativeSessionId}`;
  return {
    update(sessionKeys: readonly string[]): void {
      shown = new Set(sessionKeys);
      for (const binding of ports.bindings()) ports.show(binding.agentId, kept(binding));
    },
    /** The sessions the Controller keeps warm (`warm-keeper.ts`): resident like a shown session, whether or not a page shows it. */
    warm(sessionKeys: Iterable<string>): void {
      warm = new Set(sessionKeys);
      for (const binding of ports.bindings()) ports.show(binding.agentId, kept(binding));
    },
    apply(binding: SessionBinding): void { ports.show(binding.agentId, kept(binding)); },
  };
}
export type ShownSessions = ReturnType<typeof createShownSessions>;
