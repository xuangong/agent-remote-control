// Every part of the page whose code loads on demand renders through `lazySurface`, so each one waits and fails the same way: it waits in
// its own frame, quietly, and a chunk that does not arrive leaves an inline notice with Retry in that frame while the rest of the page
// keeps working. Nothing around a surface ever shows a fallback, and a surface whose code is already loaded renders in the frame that
// opens it.
import { createContext, createElement, useContext, useEffect, useRef, useState, type ComponentProps, type ComponentType, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '../primitives/Button.js';
import { Notice } from '../primitives/Notice.js';
import { useSurfaceWords } from './surface-words.js';

/**
 * Where the person is, as the app names it (a destination, a chat): a dialog's waiting or failure card closes, with its surface, when
 * it changes, as switching chats closes an open surface. Without a provider the place never changes.
 */
export const SurfacePlaceContext = createContext<string>('');

/** How long a surface waits for its code before it says it is loading: below it, a load from the cache or a fast network shows nothing. */
export const SURFACE_PENDING_DELAY_MS = 300;

/** Where a surface's waiting and failure states sit (`SurfaceOptions.frame`). */
export type SurfaceFrame = 'inline' | 'overlay';

export interface SurfaceOptions<Props = any> {
  /**
   * Where the surface's waiting and failure states sit: `inline` in its own place on the page (a panel, a section, a row), `overlay`
   * for a dialog, a sheet or a viewer, in a card where the surface would have opened (`SurfaceCard`). A surface that
   * opens as a panel on a wide screen and as a sheet on a phone names its frame from its props.
   */
  readonly frame?: SurfaceFrame | ((props: Props) => SurfaceFrame);
  /** The surface's own waiting state, shown at once in place of the shared one (a settings section's placeholder rows). */
  readonly pending?: ReactNode;
}

/**
 * A surface whose code loads on demand: `load` imports its module and `pick` reads the component from it each time it renders, as an
 * import binding would. `Later` renders it, and `preload` loads its code ahead of its first use: call it on intent (a pointer over or the
 * focus of what opens it, the key that opens it) and when the page is idle, so it usually opens at once. A failed load is forgotten, so a
 * Retry or a later intent loads it again.
 */
export function lazySurface<Module, Component extends ComponentType<any>>(load: () => Promise<Module>, pick: (module: Module) => Component, options: SurfaceOptions<ComponentProps<Component>> = {}) {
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
    // A Retry keeps the failure where it is, saying it is trying again, until the chunk loads (the surface replaces it in the same commit)
    // or fails again: the frame never goes empty in between.
    const [retrying, setRetrying] = useState(false);
    const live = useRef(true);
    useEffect(() => {
      live.current = true;
      if (!module) preload().then(next => { if (live.current) setModule(() => next); }, () => { if (live.current) setFailed(true); });
      return () => { live.current = false; };
    }, []);
    const retry = () => {
      setRetrying(true);
      preload().then(next => { if (live.current) { setModule(() => next); setRetrying(false); } }, () => { if (live.current) setRetrying(false); });
    };
    if (module) return createElement(pick(module), props);
    return createElement(SurfaceWaiting, { frame: typeof options.frame === 'function' ? options.frame(props) : options.frame ?? 'inline', failed, retrying, pending: options.pending, onRetry: retry,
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

function SurfaceWaiting({ frame, failed, retrying, pending, onRetry, onClose }: {
  frame: 'inline' | 'overlay'; failed: boolean; retrying: boolean; pending?: ReactNode; onRetry(): void; onClose?: () => void;
}) {
  const words = useSurfaceWords();
  const [late, setLate] = useState(false);
  // A card the person closed, for a surface that has no close of its own.
  const [dismissed, setDismissed] = useState(false);
  useEffect(() => {
    if (failed || pending !== undefined) return undefined;
    const timer = setTimeout(() => setLate(true), SURFACE_PENDING_DELAY_MS);
    return () => clearTimeout(timer);
  }, [failed, pending]);
  const close = () => { if (onClose) onClose(); else setDismissed(true); };
  const body = failed
    ? <Notice tone="danger" action={<>
        <Button size="small" onClick={onRetry} disabled={retrying} aria-busy={retrying || undefined}>{retrying ? words.loading : words.retry}</Button>
        {frame === 'overlay' ? <Button size="small" variant="plain" onClick={close}>{words.close}</Button> : null}
      </>}>{words.unavailable}</Notice>
    : pending !== undefined ? pending
    : late ? <p className="agent-surface-pending" role="status">{words.loading}</p> : null;
  if (body === null || dismissed) return null;
  if (frame === 'overlay') return <SurfaceCard failed={failed} retrying={retrying} label={failed ? words.unavailable : words.loading} onClose={close}>{body}</SurfaceCard>;
  return <div className="agent-surface-waiting" data-frame={frame} data-failed={failed ? '' : undefined} data-retrying={retrying ? '' : undefined}>{body}</div>;
}

/**
 * A dialog's, a sheet's or a viewer's waiting and failure states, in the place it would have opened: a card that belongs to the surface,
 * not to the page. It is not modal: everything else on the page stays usable. On a wide screen it stands where a dialog or popover
 * opens, near the top; on a phone at the top of the screen over the header, as an IM app's in-app banner, so it covers neither the
 * latest lines of a chat (the link just tapped), its composer nor the tab bar. It renders in the document's body, above every part of the
 * page, whatever frame opened it. Escape and its Close close it; so does a change of place (`SurfacePlaceContext`), as switching chats
 * closes the surface.
 */
function SurfaceCard({ failed, retrying, label, onClose, children }: { failed: boolean; retrying: boolean; label: string; onClose(): void; children: ReactNode }) {
  const place = useContext(SurfacePlaceContext);
  const opened = useRef(place);
  const latestClose = useRef(onClose); latestClose.current = onClose;
  useEffect(() => { if (place !== opened.current) latestClose.current(); }, [place]);
  const card = <section role="dialog" aria-modal="false" aria-label={label} className="agent-surface-waiting agent-surface-card" data-frame="overlay" data-failed={failed ? '' : undefined} data-retrying={retrying ? '' : undefined}
    onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); onClose(); } }}>{children}</section>;
  return typeof document === 'undefined' ? card : createPortal(card, document.body);
}
