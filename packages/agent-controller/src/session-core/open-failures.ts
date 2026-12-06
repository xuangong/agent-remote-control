import { failureResponse } from './requests.js';

/**
 * Open failures: why a session's native runtime cannot be opened, as the person is told when it matters (the bot's Offline reason).
 *
 * Contract.
 * - O1 `failed(session, error)` remembers the code of an open that failed (the code `failureResponse` gives the attach, so the page's failure words
 *   apply); `opened(session)` forgets it. The last outcome wins, so the reason clears by itself when an open works.
 * - O2 A failure that only says another client holds the session or the Controller is closing (`native_session_owned`, `native_owner_busy`,
 *   `native_owner_changed`, `session_in_use`, `host_closed`) says nothing about reachability and is not remembered.
 * - O3 The reason is a code only: no text, path or identifier beyond the session's own.
 *
 * Ports: none; the state is in memory and rebuilt by the next open.
 */
const CONTENDED = new Set(['native_session_owned', 'native_owner_busy', 'native_owner_changed', 'session_in_use', 'host_closed']);
type Session = { providerId: string; nativeSessionId: string };
const keyOf = (session: Session) => JSON.stringify([session.providerId, session.nativeSessionId]);

/** The code a failed attach carries, or undefined for a failure that is not about reaching the session. */
export function unreachableCode(error: unknown): string | undefined {
  const code = (JSON.parse(failureResponse(error, { method: 'POST', path: '/remote/attach' }).result.body) as { code?: unknown }).code;
  return typeof code === 'string' && !CONTENDED.has(code) ? code : undefined;
}

export function createOpenFailures() {
  const codes = new Map<string, string>();
  return {
    failed(session: Session, error: unknown): void {
      const code = unreachableCode(error);
      if (code) codes.set(keyOf(session), code); else codes.delete(keyOf(session));
    },
    opened(session: Session): void { codes.delete(keyOf(session)); },
    codeOf(session: Session): string | undefined { return codes.get(keyOf(session)); },
  };
}
export type OpenFailures = ReturnType<typeof createOpenFailures>;
