import { forwardRef, useContext, useId, type ReactNode } from 'react';
import type { WindowBotDetails } from '@orchardworks/agent-remote-protocol';
import type { AssistantStatus, ConversationSync } from '@orchardworks/agent-client';
import { LocaleContext, useTranslate } from '@orchardworks/agent-client-web/react';
import { dateLocale } from '../../kernel/reply-time.js';
import { ConnectionTitle } from '../../kernel/ConnectionTitle.js';
import { lastKnownWords, type ConnectionView } from '../../kernel/connection-title.js';
import { BotPicture } from '../../kernel/BotPicture.js';
import type { PresenceView } from '../../kernel/bot-presence-view.js';

/**
 * The top of an assistant's conversation: its avatar, name and its state in a title button that opens its details. The heading is the
 * assistant's name; the state describes it ("Working", "Idle", "Waiting for you") and never repeats a message, which is the roster
 * row's line. `leading` holds the phone's way back to the list, `trailing` the conversation's own actions.
 */
const SYNC_WORDS = { syncing: 'assistant.header.syncing', offline_saved: 'assistant.header.offlineSaved', host_offline: 'assistant.header.hostOffline' } as const;

export const AssistantTopBar = forwardRef<HTMLButtonElement, {
  id: string; picture?: WindowBotDetails['picture']; name: string; status?: Pick<AssistantStatus, 'state' | 'sentence' | 'mood'>;
  /** Its presence: when known, its word is the second line (after the sync words, which take over while they apply) and its dot sits on the avatar. */
  presence?: PresenceView;
  /** Whether its details are open, and the panel or sheet they open in. */
  detailsOpen: boolean; detailsId?: string; onToggleDetails?(): void;
  leading?: ReactNode; trailing?: ReactNode;
  /** The conversation is behind the Relay: its words replace the state, which is the saved copy's and may be old. */
  sync?: ConversationSync;
  /**
   * The device's connection is down: the title says so ("Waiting for network…") in place of the state, which cannot be confirmed,
   * and the state is read as the last one known, with its age, in the line's description and on the dot.
   */
  connection?: ConnectionView;
  /**
   * The page has not been live since it loaded (its activity channel has not opened yet): an offline word it would say now comes from what no live
   * link confirmed, so the title says "Connecting…" in its place, with no dot (connection-title T13). Every other word shows as it is.
   */
  opening?: boolean;
}>(function AssistantTopBar({ id, picture, name, status, presence, sync, connection: down, opening, detailsOpen, detailsId, onToggleDetails, leading, trailing }, ref) {
  const sentenceId = useId();
  const offlineWord = sync ? sync === 'host_offline' : presence ? presence.presence.state === 'offline' : status?.state === 'host_offline' || status?.state === 'host_reconnecting';
  const unconfirmed = !down && opening === true && offlineWord;
  const connection: Pick<ConnectionView, 'state'> | undefined = down ?? (unconfirmed ? { state: 'connecting' } : undefined);
  if (unconfirmed) presence = undefined;
  const t = useTranslate();
  const locale = dateLocale(useContext(LocaleContext));
  // A quiet assistant's sentence is its latest reply; the bar says the state instead.
  const sentence = sync ? t(SYNC_WORDS[sync]) : presence ? [presence.label, presence.delegated, presence.presence.asleep ? t('navigation.resting') : undefined].filter(Boolean).join(' · ') : !status ? undefined : status.state === 'idle' || status.state === 'unknown' ? t('assistant.header.idle')
    : status.state === 'working' ? t('assistant.header.working') : status.state === 'needs_you' ? t('assistant.header.needsYou') : status.sentence;
  const lastKnown = down && sentence ? lastKnownWords(sentence, down, t, locale) : undefined;
  const content = <>
    <BotPicture id={id} picture={picture} size={28} mood={sync || connection ? 'idle' : status?.mood ?? 'idle'} {...(presence ? { presence: lastKnown ? { ...presence.picture, label: lastKnownWords(presence.title, down!, t, locale) } : presence.picture } : {})} />
    <span className="lab-assistant-title-text">
      <span className="lab-assistant-name">{name}</span>
      {connection ? <span id={sentenceId} className="lab-assistant-sentence" data-connection={connection.state} {...(lastKnown ? { title: lastKnown, 'aria-description': lastKnown } : {})}><ConnectionTitle connection={connection} /></span>
        : sentence ? <span id={sentenceId} className="lab-assistant-sentence" data-state={status?.state ?? 'unknown'} {...(presence && !sync ? { 'data-presence': presence.presence.state, title: presence.title } : {})} {...(sync ? { 'data-sync': sync } : {})}>{sentence}</span> : null}
    </span>
  </>;
  return <header className="lab-assistant-top-bar">
    <div className="lab-assistant-top-bar-leading">{leading}</div>
    <h2 className="lab-assistant-heading">
      {onToggleDetails ? <button ref={ref} type="button" className="lab-assistant-title" aria-label={name} aria-describedby={sentence || connection ? sentenceId : undefined}
        aria-expanded={detailsOpen} aria-controls={detailsId} onClick={onToggleDetails}>{content}</button>
        : <span className="lab-assistant-title">{content}</span>}
    </h2>
    <div className="lab-assistant-top-bar-trailing">{trailing}</div>
  </header>;
});
