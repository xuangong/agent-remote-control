import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { usePreviewVisibility } from './usePreviewVisibility.js';
import { useTranslate } from './locale.js';
import { giveFocusBack } from './give-focus-back.js';

export function PreviewBrowser({ url, target, error, notice, returnFocus, onClose, onMinimize, visible, browserKey, container }: {
  readonly container?: HTMLElement | null;
  readonly notice?: string;
  readonly visible: boolean; readonly browserKey: string; readonly onMinimize: () => void;
  readonly url?: string; readonly target: string; readonly error?: string; readonly returnFocus?: HTMLElement; readonly onClose: () => void;
}) {
  const t = useTranslate();
  const dialog = useRef<HTMLDialogElement>(null);
  const iframe = useRef<HTMLIFrameElement>(null);
  const history = useRef({ urls: [] as string[], index: -1, navigating: false });
  const detach = useRef<() => void>(() => {});
  const [navigation, setNavigation] = useState({ address: '', back: false, forward: false });
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState<string>();

  usePreviewVisibility(dialog, visible, browserKey);

  useEffect(() => {
    const trigger = returnFocus;
    const element = dialog.current!;
    return () => { detach.current(); element.close(); giveFocusBack(trigger); };
  }, []);

  useEffect(() => {
    history.current = { urls: url ? [url] : [], index: url ? 0 : -1, navigating: false };
    setNavigation({ address: url ?? '', back: false, forward: false });
    setFailure(undefined); setLoading(true);
  }, [url]);

  useEffect(() => {
    if (!loading || !url || error) return;
    const timer = window.setTimeout(() => setFailure(t('timeline.preview.slow')), 20_000);
    return () => window.clearTimeout(timer);
  }, [loading, url, error]);

  function record(address: string, replace = false) {
    if (!url || !address || address === 'about:blank') return;
    const current = history.current;
    if (current.navigating || replace) { current.urls[current.index] = address; current.navigating = false; }
    else if (current.urls[current.index] !== address) {
      current.urls = [...current.urls.slice(0, current.index + 1), address]; current.index += 1;
    }
    setNavigation({ address, back: current.index > 0, forward: current.index < current.urls.length - 1 });
  }

  useEffect(() => {
    if (!url || new URL(url).origin === window.location.origin) return;
    const origin = new URL(url).origin;
    const receive = (event: MessageEvent) => {
      if (event.source !== iframe.current?.contentWindow || event.origin !== origin) return;
      if (event.data?.type === 'arc-preview-close') { onClose(); return; }
      if (event.data?.type !== 'arc-preview-navigation' || typeof event.data.url !== 'string') return;
      try {
        if (new URL(event.data.url).origin !== origin) return;
        record(event.data.url, event.data.replace === true); setLoading(false); setFailure(undefined);
      } catch { /* Ignore malformed frame messages. */ }
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [url, onClose]);

  function loaded() {
    detach.current();
    const frame = iframe.current?.contentWindow;
    if (!frame) return;
    try {
      if (frame.location.href === 'about:blank') {
        setFailure(t('timeline.preview.notEmbeddable'));
        setLoading(false); return;
      }
      const document = frame.document;
      record(frame.location.href); setLoading(false); setFailure(undefined);
      const changed = () => { record(frame.location.href); setLoading(false); };
      const frameHistory = frame.history;
      const push = frameHistory.pushState; const replace = frameHistory.replaceState;
      frameHistory.pushState = function(...args) { push.apply(this, args); changed(); };
      frameHistory.replaceState = function(...args) { replace.apply(this, args); record(frame.location.href, true); };
      frame.addEventListener('popstate', changed); frame.addEventListener('hashchange', changed);
      const click = (event: MouseEvent) => {
        const element = event.target as Element | null;
        const anchor = element?.closest?.('a');
        if (anchor && !anchor.hasAttribute('download')) anchor.setAttribute('target', '_self');
      };
      const submit = (event: SubmitEvent) => {
        const form = event.target as HTMLFormElement;
        form.target = '_self';
        event.submitter?.setAttribute('formtarget', '_self');
      };
      document.addEventListener('click', click, true);
      document.addEventListener('submit', submit, true);
      const open = frame.open;
      frame.open = destination => { if (destination) frame.location.assign(String(destination)); return frame; };
      const keyboard = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); onClose(); } };
      document.addEventListener('keydown', keyboard);
      detach.current = () => {
        document.removeEventListener('click', click, true); document.removeEventListener('submit', submit, true);
        document.removeEventListener('keydown', keyboard);
        try {
          // WindowProxy access can throw once this frame navigates to another origin.
          frame.removeEventListener('popstate', changed); frame.removeEventListener('hashchange', changed);
          if (frame.document === document) {
            frameHistory.pushState = push; frameHistory.replaceState = replace; frame.open = open;
          }
        } catch { /* Listeners on an inaccessible document leave with that document. */ }
      };
    } catch {
      // Isolated tunnel origins intentionally cannot expose their DOM to the workbench.
      setLoading(false);
      if (url && new URL(url).origin !== window.location.origin) setFailure(undefined);
      else setFailure(t('timeline.preview.leftOrigin'));
    }
  }

  function navigate(offset: number) {
    const current = history.current;
    const index = current.index + offset;
    if (index < 0 || index >= current.urls.length) return;
    current.index = index; current.navigating = true;
    setLoading(true); setFailure(undefined);
    // The toolbar owns a URL history; it must never traverse the parent conversation history.
    if (url && new URL(url).origin !== window.location.origin) iframe.current?.contentWindow?.postMessage({ type: 'arc-preview-navigate', url: current.urls[index] }, new URL(url).origin);
    else iframe.current?.contentWindow?.location.replace(current.urls[index]!);
  }

  function reload() {
    const address = history.current.urls[history.current.index] ?? url;
    if (!address || !iframe.current) return;
    setLoading(true); setFailure(undefined);
    iframe.current.src = address;
  }

  return createPortal(<dialog ref={dialog} className="agent-preview-browser"
    aria-label={t('timeline.preview.label')} onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); onClose(); } }} onCancel={event => { event.preventDefault(); onClose(); }}>
    <div className="agent-preview-browser-layout">
      <header className="agent-preview-browser-toolbar">
        <nav aria-label={t('timeline.preview.navigation')}>
          <button type="button" aria-label={t('common.back')} title={t('common.back')} disabled={!navigation.back || loading || !!error} onClick={() => navigate(-1)}><BrowserIcon name="back" /></button>
          <button type="button" aria-label={t('timeline.preview.forward')} title={t('timeline.preview.forward')} disabled={!navigation.forward || loading || !!error} onClick={() => navigate(1)}><BrowserIcon name="forward" /></button>
          <button type="button" aria-label={t('timeline.preview.reload')} title={t('timeline.preview.reload')} disabled={!url || !!error} onClick={reload}><BrowserIcon name="reload" /></button>
        </nav>
        <div className="agent-preview-browser-address" aria-label={t('timeline.preview.address')} title={`${target} → ${navigation.address || t('timeline.opening')}`}>
          <span className="agent-preview-source-address">{target}</span><span className="agent-preview-address-arrow">→</span><span className="agent-preview-mapped-address">{navigation.address || t('timeline.opening')}</span>
        </div>
        <button type="button" aria-label={t('timeline.preview.minimize')} title={t('timeline.preview.minimize')} onClick={onMinimize}><BrowserIcon name="minimize" /></button>
        <button type="button" aria-label={t('timeline.preview.close')} title={t('timeline.preview.close')} onClick={onClose} autoFocus><BrowserIcon name="close" /></button>
      </header>
      <div className="agent-preview-browser-content" aria-busy={loading && !error && !failure}>
        {notice && !error && !failure ? <p className="agent-preview-browser-message" role="status">{notice}</p> : null}
        {error || failure ? <p className="agent-preview-browser-message" role="alert">{error || failure}</p> : null}
        {loading && !error && !failure ? <p className="agent-preview-browser-loading" role="status">{t(url ? 'timeline.preview.loading' : 'timeline.preview.opening')}</p> : null}
        {url && !error ? <iframe ref={iframe} src={url} title={t('timeline.preview.frame')} onLoad={loaded} referrerPolicy="no-referrer"
          sandbox="allow-scripts allow-same-origin allow-forms allow-downloads" allow="fullscreen" /> : null}
      </div>
    </div>
  </dialog>, container ?? document.body);
}

function BrowserIcon({ name }: { readonly name: 'back' | 'forward' | 'reload' | 'close' | 'minimize' }) {
  const paths = { minimize: 'M5 17h14', back: 'm14 5-7 7 7 7', forward: 'm10 5 7 7-7 7', close: 'm6 6 12 12M18 6 6 18',
    reload: 'M20 7v5h-5M20 12a8 8 0 1 0-2 5M20 12a8 8 0 0 0-2-5' };
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>;
}
