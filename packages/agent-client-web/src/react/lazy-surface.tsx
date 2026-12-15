// Every part of the page whose code loads on demand renders through `lazySurface`, so each one waits and fails the same way: it waits in
// its own frame, quietly, and a chunk that does not arrive leaves an inline notice with Retry in that frame while the rest of the page
// keeps working. Nothing around a surface ever shows a fallback, and a surface whose code is already loaded renders in the frame that
// opens it.
import { createElement, useEffect, useState, type ComponentProps, type ComponentType, type ReactNode } from 'react';
import { Button } from '../primitives/Button.js';
import { Notice } from '../primitives/Notice.js';
import { useSurfaceWords } from './surface-words.js';

/** How long a surface waits for its code before it says it is loading: below it, a load from the cache or a fast network shows nothing. */
export const SURFACE_PENDING_DELAY_MS = 300;

export interface SurfaceOptions {
  /**
   * Where the surface's waiting and failure states sit: `inline` in its own place on the page (a panel, a section, a row), `overlay`
   * over the page where a dialog or sheet would open, without covering the rest of it.
   */
  readonly frame?: 'inline' | 'overlay';
  /** The surface's own waiting state, shown at once in place of the shared one (a settings section's placeholder rows). */
  readonly pending?: ReactNode;
}

/**
 * A surface whose code loads on demand: `load` imports its module and `pick` reads the component from it each time it renders, as an
 * import binding would. `Later` renders it, and `preload` loads its code ahead of its first use: call it on intent (a pointer over or the
 * focus of what opens it, the key that opens it) and when the page is idle, so it usually opens at once. A failed load is forgotten, so a
 * Retry or a later intent loads it again.
 */
export function lazySurface<Module, Component extends ComponentType<any>>(load: () => Promise<Module>, pick: (module: Module) => Component, options: SurfaceOptions = {}) {
  let loaded: Module | undefined;
  let loading: Promise<Module> | undefined;
  const preload = (): Promise<Module> => {
    if (loaded) return Promise.resolve(loaded);
    loading ??= load().then(module => { loaded = module; return module; }, failure => { loading = undefined; throw failure; });
    return loading;
  };
  function Later(props: ComponentProps<Component>) {
    // The waiting form is not the surface, so switching to the loaded one mounts the surface once.
    const [module, setModule] = useState<Module | undefined>(() => loaded);
    const [failed, setFailed] = useState(false);
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
      if (module) return undefined;
      let live = true;
      setFailed(false);
      preload().then(next => { if (live) setModule(() => next); }, () => { if (live) setFailed(true); });
      return () => { live = false; };
    }, [attempt]);
    if (module) return createElement(pick(module), props);
    return createElement(SurfaceWaiting, { frame: options.frame ?? 'inline', failed, pending: options.pending, onRetry: () => setAttempt(count => count + 1),
      onClose: closeOf(props) });
  }
  return { Later, preload };
}

/** The surface's own way to close, when it has one: a waiting or failed dialog can still be dismissed. */
function closeOf(props: unknown): (() => void) | undefined {
  const { onClose, onCancel } = (props ?? {}) as { onClose?: unknown; onCancel?: unknown };
  const close = typeof onClose === 'function' ? onClose : typeof onCancel === 'function' ? onCancel : undefined;
  return close ? () => (close as () => void)() : undefined;
}

function SurfaceWaiting({ frame, failed, pending, onRetry, onClose }: {
  frame: 'inline' | 'overlay'; failed: boolean; pending?: ReactNode; onRetry(): void; onClose?: () => void;
}) {
  const words = useSurfaceWords();
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (failed || pending !== undefined) return undefined;
    const timer = setTimeout(() => setLate(true), SURFACE_PENDING_DELAY_MS);
    return () => clearTimeout(timer);
  }, [failed, pending]);
  const body = failed
    ? <Notice tone="danger" action={<>
        <Button size="small" onClick={onRetry}>{words.retry}</Button>
        {frame === 'overlay' && onClose ? <Button size="small" variant="plain" onClick={onClose}>{words.close}</Button> : null}
      </>}>{words.unavailable}</Notice>
    : pending !== undefined ? pending
    : late ? <p className="agent-surface-pending" role="status">{words.loading}</p> : null;
  if (body === null) return null;
  return <div className="agent-surface-waiting" data-frame={frame} data-failed={failed ? '' : undefined}>{body}</div>;
}
