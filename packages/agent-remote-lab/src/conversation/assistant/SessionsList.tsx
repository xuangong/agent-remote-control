import { errorWords, nativeChildFacts, splitChildList } from '@orchardworks/agent-client';
import { useContext, useRef, useState, type ReactNode } from 'react';
import type { SessionSuccessionHistoryNavigation } from '@orchardworks/agent-client';
import type { AgentChildSessionView } from '@orchardworks/agent-client-web/react';
import { EarlierChildren, LocaleContext, useTranslate } from '@orchardworks/agent-client-web/react';
import { controllerPath } from '@orchardworks/agent-remote-protocol/model';
import { knownTitle, sessionKey, type SessionEntry } from '../../kernel/session-tree.js';
import { dateLocale, replyTime } from '../../kernel/reply-time.js';
import { SessionLink } from '../../kernel/SessionLink.js';
import { Notice } from '@orchardworks/agent-client-web/primitives';
import { readableTitle } from '../../kernel/readable-title.js';
import { Icon } from '../../ui/Icon.js';
import { CopyRow, DetailRow, DetailsBody, DetailsRows } from './details-kit.js';

/** The sessions behind an assistant: its handoff chain, its subagents, and the identity of the session on screen. */
export interface AssistantSessions {
  /** The handoff chain of the session on screen, and how a session of it opens (in the view, as history for an earlier one). */
  readonly chain?: { readonly navigation?: SessionSuccessionHistoryNavigation; open(session: SessionEntry, intent?: 'history'): Promise<boolean> };
  /** The session on screen when there is no chain. */
  readonly session?: SessionEntry;
  /** When the session on screen last had a turn (ms). */
  readonly time?: number;
  readonly subagents?: readonly AgentChildSessionView[];
  openSubagent?(child: AgentChildSessionView): void | Promise<void>;
  /** The working directory and the reported id of the session on screen, and its own links (VS Code, the session link). */
  readonly directory?: string;
  readonly sessionId?: string;
  readonly tools?: ReactNode;
}

/** The address of a session of the chain: the page opens it in place, a modified click opens it in a new tab. */
const sessionHref = (target: SessionEntry, intent?: 'history') => controllerPath({ hostId: target.hostId ?? 'local', providerId: target.providerId, nativeSessionId: target.nativeSessionId, sessionIntent: intent });

type Row = { session: SessionEntry; current: boolean; intent?: 'history' };

/**
 * The Sessions of the details (I3 plan, H4, H5, W1, W2): one two-line row per session, newest first, with its title above its state and
 * time; a row opens its session, and its chevron shows the session's working directory, ID, VS Code and link. Return to current
 * shows while an earlier one is on screen; the subagent sessions follow.
 */
export function SessionsList({ sessions }: { sessions: AssistantSessions }) {
  const t = useTranslate();
  const locale = useContext(LocaleContext);
  const navigation = sessions.chain?.navigation;
  const [pending, setPending] = useState(false), [error, setError] = useState<string>();
  const opening = useRef(false);
  const shown = navigation?.session ?? sessions.session;
  // Subagents: those that need the person, work or ended within half an hour, newest first; the older ones behind Earlier.
  const subagents = sessions.subagents?.length ? splitChildList(sessions.subagents, nativeChildFacts, Date.now()) : undefined;
  const subagentRows = (children: readonly AgentChildSessionView[]) => <DetailsRows>
    {children.map(child => { const at = Date.parse(child.updatedAt ?? child.createdAt ?? ''); return <DetailRow key={child.nativeSessionId} title={readableTitle(child.title, t('details.untitledSession'))}
      subtitle={[childState(child.status, t), Number.isFinite(at) ? replyTime(at, undefined, dateLocale(locale), t) : undefined].filter(Boolean).join(' · ')}
      onOpen={() => void sessions.openSubagent?.(child)} moreLabel={t('details.sessionMore', { title: child.title || child.nativeSessionId })}
      more={<div className="lab-details-more"><CopyRow label={t('details.sessionId')} value={child.nativeSessionId} /></div>} />; })}
  </DetailsRows>;
  const earlier = (session: SessionEntry): Row => ({ session, current: false, intent: 'history' });
  const rows: Row[] = navigation
    ? navigation.history
      ? [{ session: navigation.current, current: true }, earlier(navigation.session), ...(navigation.predecessor ? [navigation.predecessor] : []).concat(navigation.ancestors).map(earlier)]
      : [{ session: navigation.session, current: true }, ...(navigation.predecessor ? [navigation.predecessor] : []).concat(navigation.ancestors).map(earlier)]
    : sessions.session ? [{ session: sessions.session, current: true }] : [];
  /** Opens a session of the chain in the view, as history for an earlier one. */
  async function open(target: SessionEntry, intent?: 'history') {
    if (!sessions.chain || opening.current) return;
    opening.current = true; setPending(true); setError(undefined);
    try { if (!await sessions.chain.open(target, intent)) setError(t('composer.openFailed')); }
    catch (reason) { setError(errorWords(reason, t, 'composer.openFailed')); }
    finally { opening.current = false; setPending(false); }
  }
  return <div className="lab-assistant-sessions lab-details-list" aria-busy={pending || undefined}>
    {rows.length ? <DetailsRows label={t('details.sessions')} ordered className="lab-assistant-chain">
      {rows.map(({ session, current, intent }) => {
        const title = readableTitle(knownTitle(session), t('details.untitledSession'));
        const onScreen = !!shown && sessionKey(session) === sessionKey(shown);
        const subtitle = [current ? t('details.current') : t('details.earlierSession'), onScreen && sessions.time ? replyTime(sessions.time, undefined, dateLocale(locale), t) : undefined].filter(Boolean).join(' · ');
        return <DetailRow key={sessionKey(session)} title={title} subtitle={subtitle} current={onScreen} moreLabel={t('details.sessionMore', { title })}
          {...(!onScreen && sessions.chain ? { onOpen: () => void open(session, intent), href: sessionHref(session, intent) } : {})}
          more={<div className="lab-details-more">
            {onScreen && sessions.directory ? <CopyRow label={t('details.directory')} value={sessions.directory} /> : null}
            <CopyRow label={t('details.sessionId')} value={onScreen && sessions.sessionId ? sessions.sessionId : session.nativeSessionId} />
            <div className="lab-assistant-session-tools">{onScreen ? sessions.tools : <SessionLink session={{ ...session, hostId: session.hostId ?? 'local' }} sessionIntent={intent} />}</div>
          </div>} />;
      })}
    </DetailsRows> : null}
    {navigation?.history ? <DetailsBody><p className="lab-assistant-return">
      <a className="orchard-button" data-variant="secondary" data-size="small" href={sessionHref(navigation.current)} aria-disabled={pending || undefined}
        onClick={event => { if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; event.preventDefault(); void open(navigation.current); }}>{t('details.returnToCurrent')}</a></p></DetailsBody> : null}
    {subagents ? <><h4 className="lab-details-subtitle">{t('details.subagents')}</h4>
      {subagents.shown.length ? subagentRows(subagents.shown) : null}
      <EarlierChildren className="lab-details-earlier" items={subagents.earlier} title={child => readableTitle(child.title, t('details.untitledSession'))} render={subagentRows} /></> : null}
    {error ? <DetailsBody><Notice tone="danger">{error}</Notice></DetailsBody> : null}
  </div>;
}

function childState(status: AgentChildSessionView['status'] | undefined, t: ReturnType<typeof useTranslate>): string | undefined {
  return status === 'running' || status === 'starting' ? t('state.working') : status === 'waiting' ? t('state.needsYou') : status === 'failed' ? t('state.failed')
    : status === 'closed' ? t('state.ended') : status === 'idle' ? t('state.idle') : undefined;
}

/** One session row of the audit of the bots' work (Settings > Assistants): its title, time and state on one line, and what its chevron shows. */
export function SessionRow({ title, heading, meta, onScreen = false, moreLabel, children }: { title: string; heading: ReactNode; meta: ReadonlyArray<string | undefined>; onScreen?: boolean; moreLabel?: string; children: ReactNode }) {
  const t = useTranslate();
  const [open, setOpen] = useState(false);
  const words = meta.filter(Boolean).join(' · ');
  return <li aria-current={onScreen ? 'true' : undefined}>
    <div className="lab-assistant-session">
      {heading}{words ? <small>{words}</small> : null}
      <button type="button" className="lab-assistant-session-toggle" aria-expanded={open} aria-label={moreLabel ?? t('details.sessionMore', { title })} onClick={() => setOpen(value => !value)}>
        <Icon name="chevron-down" size={14} /></button>
    </div>
    {open ? <div className="lab-assistant-identity">{children}</div> : null}
  </li>;
}

export function Copyable({ label, value }: { label: string; value: string }) {
  const t = useTranslate();
  return <p><span>{label}</span><code>{value}</code>
    <button type="button" className="lab-assistant-copy" aria-label={t('details.copy', { what: label })} title={t('details.copy', { what: label })}
      onClick={() => void navigator.clipboard?.writeText(value).catch(() => {})}>⧉</button></p>;
}
