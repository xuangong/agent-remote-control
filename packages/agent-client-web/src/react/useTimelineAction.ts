import { keyedError } from '@orchardworks/agent-client';
import { useCallback, useLayoutEffect, useRef } from 'react';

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
export function useTimelineReader<Args extends unknown[], Result>(scope: string, action: ((...args: Args) => Promise<Result>) | undefined): (...args: Args) => Promise<Result> {
  const latest = useRef({ scope, action });
  const waiters = useRef(new Set<() => void>());
  useLayoutEffect(() => {
    latest.current = { scope, action };
    if (action) for (const ready of [...waiters.current]) ready();
    return () => { latest.current = { scope, action: undefined }; };
  }, [scope, action]);
  useLayoutEffect(() => () => { for (const ready of [...waiters.current]) ready(); }, [scope]);
  return useCallback(async (...args: Args): Promise<Result> => {
    if (latest.current.scope === scope && !latest.current.action) {
      await new Promise<void>(resolve => {
        const ready = () => { clearTimeout(deadline); waiters.current.delete(ready); resolve(); };
        const deadline = setTimeout(ready, TIMELINE_READER_WAIT_MS);
        waiters.current.add(ready);
      });
    }
    const current = latest.current;
    if (current.scope !== scope || !current.action) throw keyedError('timeline.resource.noReader');
    return current.action(...args);
  }, [scope]);
}
