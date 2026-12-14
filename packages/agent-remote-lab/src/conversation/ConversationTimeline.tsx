// The timeline stage of a conversation: its tools and search, the scrolled entries with their reveal and reading position,
// and the empty and opening states. It renders again only when its own props change (the App render budgets check this).
import { memo, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '@orchardworks/agent-client-web/primitives';
import { sessionNoticeWords, timelineEntryKey, type SessionNotice, type UnreadWindow } from '@orchardworks/agent-client';
import { AgentTimeline, ConversationPins, LazyTimelineSearch, preloadTimelineSearch, ProcessModeContext, TimelineLettersVisible, TimelineSkeleton, useTranslate } from '@orchardworks/agent-client-web/react';
import { SessionTimelineTools } from './SessionTimelineTools.js';
import { useTimelineScroll } from './useTimelineScroll.js';
import { arrivedSince } from './arrived-since.js';
import type { SessionWorkbenchProps } from './session-workbench-props.js';
import { useMessageMenu } from './useMessageMenu.js';
import { useStaleInteractionReport } from '../kernel/incident-report.js';
import { sessionReadKey, SharedFeedsContext, useSharedFeed } from '../kernel/shared-feeds.js';
import type { SessionActivityStatus } from '../kernel/session-activity-status.js';

export const ConversationTimeline = memo(function ConversationTimeline({ hostId, nativeTakeover, readOnly, state, sessionStatus, attachingAgentId, visible, readingPositions, actions, revealEntry,
  notice, hasTarget, runtimeMutationDisabled, syncing = false, onInspectEntry, onOpenChildSession, childrenFor, resolveSessionLink,
  questionDrafts, onQuestionDraftChange, toolsTargetRef, toolsCollapsible, toolsScope, searchTriggerTarget, entrySelection, timelineStart, timelineEnd, loadingNotice, assistant, onQuote, ownSends = 0, activity }: Pick<SessionWorkbenchProps, 'readOnly' | 'state' | 'sessionStatus' | 'attachingAgentId' | 'visible' | 'actions' | 'revealEntry' | 'onInspectEntry' | 'onOpenChildSession' | 'childrenFor' | 'resolveSessionLink' | 'questionDrafts' | 'onQuestionDraftChange' | 'timelineStart' | 'timelineEnd' | 'entrySelection' | 'loadingNotice' | 'assistant' | 'hostId'> & {
    readingPositions: NonNullable<Parameters<typeof useTimelineScroll>[2]>; toolsTargetRef(node: HTMLDivElement | null): void; toolsCollapsible: boolean; toolsScope?: string;
    /** The session's notice when it belongs above the timeline: refused, failed or unavailable. */
    notice?: SessionNotice;
    /** The view has a session to show, resolved or not: the empty state is only for a view with none. */
    hasTarget: boolean;
    /** A visible heading hosts the search trigger so it never covers Timeline content; null until it mounts. */
    searchTriggerTarget?: HTMLElement | null;
    runtimeMutationDisabled: boolean; nativeTakeover?: boolean;
    /** The rows are a saved copy the Relay has not confirmed: the requests in them wait. */
    syncing?: boolean;
    /** Quotes a message into this conversation's composer; absent while the composer takes no text. */
    onQuote?(text: string): void;
    /** How many messages the person has sent from the composer: each one shows at the latest, wherever the reader was. */
    ownSends?: number;
    /** The activity the header's presence reads, which the "writing" line follows (conversation-column V27). */
    activity?: SessionActivityStatus;
  }) {
  const t = useTranslate();
  const reportStale = useStaleInteractionReport(hostId, state?.agent?.id);
  // After a request that ended, the person goes on with one action: a session that waits with nothing to answer is stopped first, then asked to continue.
  const continueSession = actions.sendMessage && !readOnly ? async () => {
    if (state?.agent?.status === 'waiting' && actions.cancel) await actions.cancel();
    scroll.scrollToLatest();
    await actions.sendMessage!(t('timeline.interaction.continue'));
  } : undefined;
  const searchScope = JSON.stringify([state?.agent?.id, state?.timeline.epoch]);
  const [openSearchScope, setOpenSearchScope] = useState<string>();
  const [searchSelection, setSearchSelection] = useState<{ scope: string; key: string; request: number }>();
  const searchTrigger = useRef<HTMLButtonElement>(null);
  const searchOpen = !!visible && !!state?.timeline.initialized && openSearchScope === searchScope;
  const selectedSearchKey = searchSelection?.scope === searchScope ? searchSelection.key : undefined;
  function closeSearch(options?: { restoreFocus?: boolean }) {
    setOpenSearchScope(undefined);
    setSearchSelection(undefined);
    if (options?.restoreFocus !== false) requestAnimationFrame(() => searchTrigger.current?.focus({ preventScroll: true }));
  }
  const display = useContext(ProcessModeContext);
  const lettersVisible = useContext(TimelineLettersVisible);
  useLayoutEffect(() => { setSearchSelection(undefined); }, [lettersVisible]);
  const contentRevision = useMemo(() => ({}), [state, display, lettersVisible, notice, questionDrafts, childrenFor]);
  const lastEntry = state?.timeline.entries.at(-1);
  const unread = useUnreadAtOpening(JSON.stringify([state?.agent?.id]), !!visible, hostId, state, syncing);
  const scroll = useTimelineScroll(JSON.stringify([state?.agent?.id]), visible, readingPositions, undefined,
    actions.loadOlder ? { hasOlder: state?.timeline.hasOlder === true, cursor: state?.timeline.entries[0]?.seqStart.toString(), load: actions.loadOlder } : undefined, contentRevision, 'bottom',
    lastEntry ? timelineEntryKey(lastEntry) : undefined, syncing);
  // The person's own message shows at the latest, as in IM apps: wherever they were reading, the divider included, the timeline follows the end.
  const sentShown = useRef(ownSends);
  useLayoutEffect(() => {
    if (sentShown.current === ownSends) return;
    sentShown.current = ownSends;
    scroll.scrollToLatest();
  }, [ownSends]);
  // A message's context menu: Copy with its formatting, Quote into the composer, Resend a message not sent.
  const messageMenu = useMessageMenu({ state, ...(onQuote ? { onQuote } : {}), ...(actions.retryMessage && !readOnly ? { onResend: actions.retryMessage } : {}) });
  const consumedReveal = useRef<string>();
  // The cursor a reveal last loaded older history from: a page that brought nothing older ends the reveal's loading.
  const revealCursor = useRef<{ request: string; cursor: number }>();
  useLayoutEffect(() => {
    if (!visible || !revealEntry) return;
    const request = JSON.stringify([state?.agent?.id, state?.timeline.epoch, revealEntry.requestId]);
    if (consumedReveal.current === request) return;
    if (scroll.revealEntry(revealEntry.key, revealEntry.align)) { consumedReveal.current = request; return; }
    const timeline = state?.timeline;
    const cursor = timeline?.entries[0]?.seqStart;
    if (!revealEntry.loadOlder || !actions.loadOlder || !timeline?.initialized || !timeline.hasOlder || cursor === undefined) return;
    if (timeline.entries.some(entry => timelineEntryKey(entry) === revealEntry.key)) return;
    if (revealCursor.current?.request === request && revealCursor.current.cursor <= cursor) return;
    revealCursor.current = { request, cursor };
    void scroll.loadOlder(actions.loadOlder).catch(() => {});
  }, [visible, revealEntry, state?.agent?.id, state?.timeline.epoch, state?.timeline.entries, state?.timeline.hasOlder, display, lettersVisible]);
  // The search panel floats over the top of the timeline. While it shows a chosen result, the timeline gets that much room
  // above its oldest entry, so that the result is revealed below the panel, the first one included. Opening the panel and
  // searching leave the reading position alone.
  const stage = useRef<HTMLDivElement>(null);
  const searchInset = () => {
    const panel = stage.current?.querySelector<HTMLElement>('.lab-timeline-controls > .agent-session-search');
    const timeline = scroll.viewportRef.current;
    if (!panel || !timeline) return 0;
    return Math.max(0, Math.ceil(panel.getBoundingClientRect().bottom - timeline.getBoundingClientRect().top));
  };
  const applySearchInset = () => {
    const inset = searchOpen && selectedSearchKey ? searchInset() : 0;
    if (inset) stage.current?.style.setProperty('--lab-search-inset', `${inset}px`);
    else stage.current?.style.removeProperty('--lab-search-inset');
    return inset;
  };
  useLayoutEffect(() => {
    applySearchInset();
    const panel = stage.current?.querySelector('.lab-timeline-controls > .agent-session-search');
    if (!searchOpen || !selectedSearchKey || !panel || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => { applySearchInset(); });
    observer.observe(panel);
    return () => observer.disconnect();
  }, [searchOpen, selectedSearchKey]);
  useLayoutEffect(() => {
    if (visible && selectedSearchKey) scroll.revealEntry(selectedSearchKey, 'center', applySearchInset());
  }, [visible, selectedSearchKey, searchSelection?.request]);
  // Entries that arrived after the latest one the reader saw; older history loaded above it is not new.
  const latestSeen = useRef<{ scope: string; seq: number }>();
  if (!scroll.showLatest) latestSeen.current = lastEntry ? { scope: searchScope, seq: lastEntry.seqStart } : undefined;
  const arrived = scroll.showLatest ? arrivedSince(state?.timeline.entries ?? [], latestSeen.current?.scope === searchScope ? latestSeen.current.seq : undefined) : 0;
  const hasReplica = state !== undefined;
  const isAttaching = !hasReplica && hasTarget;
  // The search's code loads on intent, a pointer over its button or the button's focus, if the idle preload has not loaded it yet.
  const preloadSearch = () => { preloadTimelineSearch().catch(() => undefined); };
  const searchButton = state?.timeline.initialized ? <button ref={searchTrigger} type="button" className="lab-timeline-search-trigger" data-menu-close
    hidden={searchOpen && !searchTriggerTarget} aria-label={t('composer.view.search')} title={t('composer.view.search')} aria-expanded={searchOpen}
    onPointerEnter={preloadSearch} onFocus={preloadSearch}
    onClick={() => { if (searchOpen) closeSearch(); else setOpenSearchScope(searchScope); }}>
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 5 5" /></svg>
  </button> : null;
  return <div ref={stage} className="lab-timeline-stage" onKeyDownCapture={event => {
      if (event.target instanceof Node && !event.currentTarget.contains(event.target)) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f' && state?.timeline.initialized) {
        event.preventDefault(); event.stopPropagation(); setOpenSearchScope(searchScope);
      }
    }}>
      <SessionTimelineTools key={toolsScope} collapsible={toolsCollapsible} searchOpen={searchOpen} timelineRef={scroll.viewportRef} onDismissSearch={() => closeSearch({ restoreFocus: false })}
        searchPanel={searchOpen && state ? <LazyTimelineSearch key={searchScope} state={state} search={actions.searchTimeline} onClose={closeSearch} onClearSelection={() => setSearchSelection(undefined)}
          onSelect={async (match, signal) => {
            if (actions.loadSearchMatch) await scroll.loadOlder(() => actions.loadSearchMatch!(match, { signal }));
            else if (!state.timeline.entries.some(entry => entry.seqStart === match.seq)) throw new Error(t('composer.view.searchLater'));
            signal.throwIfAborted();
            setSearchSelection(previous => ({ scope: searchScope, key: match.key, request: (previous?.request ?? 0) + 1 }));
          }} /> : null}>
      {searchTriggerTarget === undefined ? <>
        <div className="lab-timeline-session-tools" ref={toolsTargetRef} />
        {searchButton}
      </> : null}
      </SessionTimelineTools>
      {searchTriggerTarget && searchButton ? createPortal(searchButton, searchTriggerTarget) : null}
      {/* The goal and the team page pin above the scrolling timeline, in the column's flow: the timeline scrolls below them. */}
      {state ? <ConversationPins state={state} {...(!readOnly && sessionStatus === 'ready' && actions.executeCommand ? { onGoalAction: actions.executeCommand } : {})} /> : null}
      {/* Opened at the latest because messages arrived while the reader was away: a quiet way up to the first of them. */}
      {scroll.firstUnread ? <div className="lab-first-unread-row"><Button className="lab-first-unread" variant="secondary" size="small" onClick={scroll.revealFirstUnread}>
        <span aria-hidden="true">↑</span> {t('composer.view.firstUnread')}</Button></div> : null}
      <div className="lab-timeline-scroll" data-testid="timeline" ref={scroll.viewportRef} tabIndex={0} onScroll={scroll.onScroll} onWheel={scroll.onWheel} onPointerDown={scroll.onPointerDown}
        onKeyDown={event => { messageMenu.events.onKeyDown(event); if (!event.defaultPrevented) scroll.onKeyDown(event); }} onContextMenu={messageMenu.events.onContextMenu} onPointerDownCapture={messageMenu.events.onPointerDownCapture}
        onFocus={scroll.onFocus} onTouchStart={scroll.onTouchStart} onTouchMove={scroll.onTouchMove}>
        <div className="lab-conversation-content" ref={scroll.contentRef}>
          {hasReplica ? <>
            {notice ? <p className="lab-control-note" role="alert">{sessionNoticeWords(notice, t)}</p> : null}
            <AgentTimeline
              state={state}
              {...(activity ? { activity } : {})}
              assistant={assistant}
              onEditPrompt={actions.editPrompt}
              onRetryMessage={actions.retryMessage}
              onDeleteMessage={actions.deleteMessage}
              onInspectEntry={onInspectEntry}
              inspectedEntryKey={revealEntry?.key}
              inspectedRequestId={revealEntry?.requestId}
              searchEntryKey={selectedSearchKey}
              searchRequestId={searchSelection?.request}
              historyLoading={scroll.historyLoading}
              historyError={scroll.historyError}
              historyAtStart={scroll.historyAtStart}
              onOpenChildSession={onOpenChildSession}
              childrenFor={childrenFor}
              resolveSessionLink={resolveSessionLink}
              onLoadOlder={actions.loadOlder ? () => scroll.loadOlder(actions.loadOlder!) : undefined}
              onInteractionResponse={actions.respondToInteraction}
              onInteractionStale={reportStale}
              onInteractionContinue={continueSession}
              interactionsReadOnly={readOnly}
              interactionsWaitingForConnection={!readOnly && (sessionStatus !== 'ready' || runtimeMutationDisabled)}
              interactionDisabled={sessionStatus !== 'ready' || runtimeMutationDisabled}
              interactionsSyncing={syncing}
              onDownloadResource={actions.downloadResource}
              onResourceRequest={actions.requestResource}
              onResourceResolve={actions.resolveResource}
              onResourceRangeRead={actions.readResourceRange}
              onReadDetail={actions.readDetail}
              questionDrafts={questionDrafts}
              onQuestionDraftChange={onQuestionDraftChange}
              entrySelection={entrySelection}
              timelineStart={timelineStart}
              timelineEnd={timelineEnd}
              {...(unread ? { unread } : {})}
            />
          </> : nativeTakeover ? null : isAttaching ? <>
            {/* A conversation that is still opening shows the shape of one until its rows exist, unless something must be said (a Host that is away). */}
            {loadingNotice ? <div className="lab-empty-state">
              <span className="lab-empty-icon" aria-hidden="true">↗</span>
              <h3>{loadingNotice.title}</h3>
              <p>{loadingNotice.detail}</p>
            </div> : <TimelineSkeleton />}
            {/* What follows the conversation (messages waiting for an offline Host) shows before it loads too. */}
            {timelineEnd ? <div className="agent-timeline-entries lab-timeline-end">{timelineEnd}</div> : null}
          </> : <div className="lab-empty-state">
            <span className="lab-empty-icon" aria-hidden="true">↗</span>
            <h3>{t('composer.view.emptyTitle')}</h3>
            <p>{t('composer.view.emptyDetail')}</p>
          </div>}
        </div>
      </div>
      {/* A pill 8 px above the composer; it says how many entries arrived while the reader was away. */}
      {scroll.showLatest ? <div className="lab-latest-row"><Button className="lab-back-to-latest" variant="secondary" size="small" onClick={scroll.scrollToLatest}>
        {t('composer.view.latest')} <span aria-hidden="true">↓</span>{arrived > 0 ? <span className="lab-latest-count" aria-label={t('composer.view.latestNew', { count: arrived })}>{arrived}</span> : null}</Button></div> : null}
      {messageMenu.menu}
    </div>;
});

/**
 * What of the conversation was unread as it opened, from the account's read position (`firstUnreadEntry` places the divider): the
 * position the reader came with, before this opening marked it read, up to the latest message once the rows are confirmed. Taken once
 * per opening; none where the account keeps no positions. The chat list keeps recent conversations mounted while they are parked, so
 * each time a conversation shows again is an opening of its own.
 */
function useUnreadAtOpening(identity: string, visible: boolean, hostId: string | undefined, state: SessionWorkbenchProps['state'], syncing: boolean): UnreadWindow | undefined {
  const feeds = useContext(SharedFeedsContext);
  const nativeSessionId = state?.agent?.runtimeInfo.sessionId, providerId = state?.agent?.providerId;
  const session = nativeSessionId && providerId ? { hostId: hostId ?? 'local', providerId, nativeSessionId } : undefined;
  const position = useSharedFeed(snapshot => {
    if (!session || !snapshot.reads) return undefined;
    return feeds?.positionsBeforeReading.get(sessionReadKey(session)) ?? snapshot.reads.readAt(session) ?? snapshot.reads.since ?? null;
  });
  const opening = useRef<{ identity: string; visible: boolean; after?: number | null; window?: UnreadWindow | null }>();
  if (opening.current?.identity !== identity || (visible && !opening.current.visible)) opening.current = { identity, visible };
  opening.current.visible = visible;
  const current = opening.current;
  if (current.after === undefined && position !== undefined) current.after = position;
  const last = state?.timeline.entries.at(-1);
  if (current.window === undefined && current.after !== undefined && state?.timeline.initialized && !syncing) {
    const until = last ? Date.parse(last.timestamp) : NaN;
    current.window = current.after === null || !Number.isFinite(until) ? null : { after: current.after, until };
  }
  return current.window ?? undefined;
}
