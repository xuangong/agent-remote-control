import { errorWords } from '@orchardworks/agent-client';
import { createPortal } from 'react-dom';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import { NativeSessionCommand, nativeOpenCommand } from './NativeSessionCommands.js';
import { useContext, useEffect, useRef, useState } from 'react';
import { readSessionCode, type ScannedSession } from './session-transfer.js';
import { SessionScanner } from './SessionScanner.js';
import { imageOf, readQrImage } from './qr-image.js';
import { sessionUrl, SessionWorkspaceContext, type SessionLinkTarget } from './SessionLink.js';

export function SessionTransferDialog({ session, sessionIntent, keepOriginal, onOpen, onClose }: {
  session?: SessionLinkTarget;
  sessionIntent?: 'history';
  keepOriginal?: boolean;
  onOpen?(session: ScannedSession): Promise<boolean>;
  onClose(): void;
}) {
  const t = useTranslate();
  const dialog = useRef<HTMLDialogElement>(null);
  const [qr, setQr] = useState<string>();
  const [qrFailure, setQrFailure] = useState<string>();
  const [qrAttempt, setQrAttempt] = useState(0);
  const [failure, setFailure] = useState<string>();
  const [copied, setCopied] = useState(false);
  const [scanning, setScanning] = useState(true);
  const [opening, setOpening] = useState(false);
  const [pasted, setPasted] = useState('');
  const pending = useRef(false);
  const reported = useContext(SessionWorkspaceContext);
  // The displayed state can belong to another session while navigation or Handoff settles.
  const workspace = reported && session && reported.providerId === session.providerId && reported.nativeSessionId === session.nativeSessionId ? reported.cwd : undefined;
  const url = session ? sessionUrl(session, sessionIntent, keepOriginal) : '';
  const title = session ? t('sessions.link.shareTitle') : t('sessions.link.scanTitle');
  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    if (!url) return;
    let retired = false;
    setQr(undefined); setQrFailure(undefined); setFailure(undefined); setCopied(false);
    // The encoder loads with the first QR code drawn, not with the workbench (stage 6).
    void import('qrcode').then(({ default: QRCode }) => QRCode.toDataURL(url, { width: 320, margin: 4, errorCorrectionLevel: 'M' }))
      .then(value => { if (!retired) setQr(value); })
      .catch(() => { if (!retired) setQrFailure(t('sessions.link.qrFailed')); });
    return () => { retired = true; };
  }, [url, qrAttempt]);
  async function copyLink() {
    try { await navigator.clipboard.writeText(url); setCopied(true); setFailure(undefined); }
    catch { setFailure(t('sessions.link.copyFailed')); }
  }
  async function receive(text: string) {
    if (pending.current || !onOpen) return;
    setScanning(false); setFailure(undefined);
    try {
      const target = readSessionCode(text, window.location.origin);
      pending.current = true; setOpening(true);
      if (await onOpen(target)) onClose();
      else setFailure(t('sessions.link.openFailed'));
    } catch (error) { setFailure(errorWords(error, t, 'sessions.link.openFailedShort')); }
    finally { pending.current = false; setOpening(false); }
  }
  /** A screenshot of the QR code, pasted or dropped or chosen, continues as a pasted link does. */
  async function receiveImage(image: Blob) {
    if (pending.current || !onOpen) return;
    setScanning(false); setFailure(undefined);
    let text: string;
    try { text = await readQrImage(image); }
    catch (error) { setFailure(errorWords(error, t, 'sessions.qrImage.unreadable')); return; }
    await receive(text);
  }
  const takesImages = !session && !!onOpen;
  return createPortal(<dialog ref={dialog} className="lab-session-link-dialog" aria-label={title} onKeyDown={event => event.stopPropagation()} onClose={onClose}
    {...(takesImages ? {
      onPaste: (event: React.ClipboardEvent) => {
        const image = imageOf(event.clipboardData);
        if (image) { event.preventDefault(); void receiveImage(image); return; }
        const text = event.clipboardData.getData('text/plain').trim();
        if (text && !(event.target instanceof HTMLInputElement)) { event.preventDefault(); setPasted(text); void receive(text); }
      },
      onDragOver: (event: React.DragEvent) => { if (imageOf(event.dataTransfer)) event.preventDefault(); },
      onDrop: (event: React.DragEvent) => { const image = imageOf(event.dataTransfer); if (image) { event.preventDefault(); void receiveImage(image); } },
    } : {})}>
      <header><h2>{title}</h2><button type="button" aria-label={session ? t('sessions.link.closeLink') : t('sessions.link.closeScanner')} onClick={() => dialog.current?.close()}>×</button></header>
      <div className="lab-session-transfer-body">
        {session ? <>
          <div className="lab-session-transfer-identity"><strong title={session.title}>{session.title || session.nativeSessionId}</strong><small>{session.providerId}</small></div>
          <p className="lab-session-transfer-hint">{t('sessions.link.otherDeviceHint')}</p>
          <div className="lab-session-qr-frame">{qr ? <img className="lab-session-qr" src={qr} width="320" height="320" alt={t('sessions.link.qrAlt')} /> : qrFailure ? <div>
            <p className="lab-session-transfer-error" role="alert">{qrFailure}</p>
            <button type="button" onClick={() => setQrAttempt(value => value + 1)}>{t('sessions.link.retryQr')}</button>
          </div> : <p role="status">{t('sessions.link.generatingQr')}</p>}</div>
          <button type="button" className="lab-session-copy-link" onClick={() => void copyLink()}>{copied ? t('common.copied') : t('sessions.link.copyLink')}</button>
          <p className="lab-session-transfer-note">{t('sessions.link.signInNote')}</p>
          <details className="lab-session-transfer-details"><summary>{t('sessions.link.linkSummary')}</summary><label className="agent-visually-hidden" htmlFor="session-transfer-url">{t('sessions.link.urlLabel')}</label><input id="session-transfer-url" readOnly value={url} onFocus={event => event.currentTarget.select()} /></details>
          {nativeOpenCommand(session) ? <details className="lab-session-transfer-details"><summary>{t('sessions.native.openOnHost')}</summary><NativeSessionCommand hostId={session.hostId} providerId={session.providerId} nativeSessionId={session.nativeSessionId} workspace={workspace} /></details> : null}
          {['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname) ? <p className="lab-control-note">{t('sessions.link.localAddressNote')}</p> : null}
        </> : <>
          {scanning && !opening ? <SessionScanner onRead={text => void receive(text)} /> : opening ? <div className="lab-session-scan-result" role="status">{t('sessions.link.opening')}</div> : <button type="button" onClick={() => { setFailure(undefined); setScanning(true); }}>{t('sessions.link.scanAgain')}</button>}
          <p className="lab-session-transfer-hint">{t('sessions.link.imageHint')}</p>
          <label className="lab-session-image-choice">{t('sessions.link.chooseImage')}<input type="file" accept="image/*" onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) void receiveImage(file); }} /></label>
          <details className="lab-session-transfer-details"><summary>{t('sessions.link.pasteSummary')}</summary><form onSubmit={event => { event.preventDefault(); void receive(pasted); }}>
            <label htmlFor="session-transfer-paste">{t('sessions.link.pasteLabel')}</label><input id="session-transfer-paste" type="url" required value={pasted} onChange={event => setPasted(event.target.value)} placeholder="https://…" autoComplete="off" />
            <button type="submit" disabled={opening || !pasted.trim()}>{t('sessions.link.openSession')}</button>
          </form></details>
        </>}
        {failure ? <p className="lab-session-transfer-error" role="alert">{failure}</p> : null}
      </div>
    </dialog>, document.body);
}
