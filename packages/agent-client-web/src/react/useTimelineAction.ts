import { keyedError } from '@orchardworks/agent-client';
import { useCallback, useLayoutEffect, useMemo, useRef } from 'react';

/** Keep event handlers stable without retaining a previous render's permissions or client. */
export function useTimelineAction<Args extends unknown[], Result>(scope: string, action: ((...args: Args) => Result) | undefined) {
  const latest = useRef({ scope, action });
  useLayoutEffect(() => {
    latest.current = { scope, action };
    return () => { latest.current = { scope, action: undefined }; };
  }, [scope, action]);
  const invoke = useCallback((...args: Args): Result => {
    const current = latest.current;
    if (current.scope !== scope || !current.action) throw keyedError('timeline.action.unavailable');
    return current.action(...args);
  }, [scope]);
  return action ? invoke : undefined;
}

/** How long a file read waits for its conversation to be able to read: the view opening its session, or the session connecting. */
export const TIMELINE_READER_WAIT_MS = 15_000;

/**
 * A file reader of the conversation that is always offered: a read made before the conversation can read (its view still opening or
 * syncing) waits for the reader, up to `TIMELINE_READER_WAIT_MS`, rather than failing; a read whose reader never comes, or whose
 * conversation changed, fails saying the view reads no files. Every way a file is shown (inline image, viewer, HTML preview and its
 * assets) reads through it, so they all open whenever the Host answers.
 */
/** The readers handed out while their conversation cannot read yet: an inline image waits on them instead of reading. */
const waitingReaders = new WeakSet<object>();

/** Whether a reader is one whose conversation cannot read yet: what it reads is answered once the conversation can. */
export function isWaitingReader(reader: unknown): boolean {
  return typeof reader === 'function' && waitingReaders.has(reader);
}

export function useTimelineReader<Args extends unknown[], Result>(scope: string, action: ((...args: Args) => Promise<Result>) | undefined): (...args: Args) => Promise<Result> {
  const latest = useRef({ scope, action });
  const waiters = useRef(new Set<() => void>());
  const ready = !!action;
  useLayoutEffect(() => {
    latest.current = { scope, action };
    if (action) for (const wake of [...waiters.current]) wake();
    return () => { latest.current = { scope, action: undefined }; };
  }, [scope, action]);
  useLayoutEffect(() => () => { for (const wake of [...waiters.current]) wake(); }, [scope]);
  // A new reader when the conversation becomes able to read, or stops being able to: what shows a file follows that change.
  return useMemo(() => {
    const read = async (...args: Args): Promise<Result> => {
      if (latest.current.scope === scope && !latest.current.action) {
        await new Promise<void>(resolve => {
          const wake = () => { clearTimeout(deadline); waiters.current.delete(wake); resolve(); };
          const deadline = setTimeout(wake, TIMELINE_READER_WAIT_MS);
          waiters.current.add(wake);
        });
      }
      const current = latest.current;
      if (current.scope !== scope || !current.action) throw keyedError('timeline.resource.noReader');
      return current.action(...args);
    };
    if (!ready) waitingReaders.add(read);
    return read;
  }, [scope, ready]);
}
