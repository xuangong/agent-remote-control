import { lazySurface, useTranslate } from '@orchardworks/agent-client-web/react';
import { createContext, useRef, useState } from 'react';
import { controllerPath } from '@orchardworks/agent-remote-protocol/model';
import type { OpenedSession } from './directory-client.js';
import type { SessionTransferDialog } from './SessionTransferDialog.js';

// The transfer dialog (the session's code and link, the camera's scanner) opens on the person's request, so its code is a chunk of its
// own: a pointer over a share button or its focus loads it, and so does the Workbench's idle preload.
const transferDialog = lazySurface<typeof SessionTransferDialog>(() => import('./SessionTransferDialog.js').then(module => module.SessionTransferDialog));
export const LazySessionTransferDialog = transferDialog.Later;
export const preloadSessionTransferDialog = transferDialog.preload;
const preloadOnIntent = () => { transferDialog.preload().catch(() => undefined); };

export type SessionLinkTarget = Pick<OpenedSession, 'hostId' | 'providerId' | 'nativeSessionId' | 'title' | 'parentNativeSessionId'> & { agentId?: string };

/** The working directory the displayed session reports, for opening that same session on its Host. */
export const SessionWorkspaceContext = createContext<{ providerId: string; nativeSessionId: string; cwd: string } | undefined>(undefined);

export function sessionUrl(session: SessionLinkTarget, sessionIntent?: 'history', keepOriginal?: boolean): string {
  return window.location.origin + controllerPath({ ...session, hostId: session.hostId ?? 'local', sessionIntent, keepOriginal });
}

export function SessionLink({ session, sessionIntent, keepOriginal }: { session: SessionLinkTarget; sessionIntent?: 'history'; keepOriginal?: boolean }) {
  const t = useTranslate();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return <>
    <button ref={trigger} type="button" className="lab-session-link-trigger" aria-label={t('sessions.link.shareLabel')} title={t('sessions.link.shareTitle')} onPointerEnter={preloadOnIntent} onFocus={preloadOnIntent} onClick={() => setOpen(true)}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="M3 3h6v6H3zM15 3h6v6h-6zM3 15h6v6H3zM15 15h3v3h3v3h-6v-6ZM12 3v3M3 12h3m3 0h6v-3m-3 6v6m6-9h3" /></svg>
    </button>
    {open ? <LazySessionTransferDialog session={session} sessionIntent={sessionIntent} keepOriginal={keepOriginal} onClose={() => { setOpen(false); trigger.current?.focus({ preventScroll: true }); }} /> : null}
  </>;
}

