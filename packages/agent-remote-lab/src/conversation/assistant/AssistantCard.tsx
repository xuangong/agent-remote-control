import { useContext, useRef, useState } from 'react';
import type { BotPicture } from '@orchardworks/agent-remote-protocol';
import type { AvatarMood } from '@orchardworks/agent-client-web/theme';
import { Button, TextInput } from '@orchardworks/agent-client-web/primitives';
import { LocaleContext, useTranslate } from '@orchardworks/agent-client-web/react';
import { Menu, type MenuEntry } from '../../ui/Menu.js';
import { Icon } from '../../ui/Icon.js';
import { IconButton } from '../../ui/IconButton.js';
import { AvatarPicker } from './AvatarPicker.js';
import { BotPicture as BotAvatar } from '../../kernel/BotPicture.js';
import type { PresenceView } from '../../kernel/bot-presence-view.js';
import { useConnection } from '../../kernel/ConnectionTitle.js';
import { lastKnownWords } from '../../kernel/connection-title.js';
import { dateLocale } from '../../kernel/reply-time.js';

export type CardAction = Extract<MenuEntry, { label: string }>;

/**
 * The assistant's name card: its avatar (which opens the picker when the avatar can change), its name, which a click edits
 * where the name can be stored, and one line of its role. One action stands visible (Pin to a workbench, or Open in Bot mode);
 * the others are in the card's ⋯ menu (Label…, Sleep or Wake, Hide in Bot mode, Remove from group…).
 */
export function AssistantCard({ id, picture, name, label, role, mood = 'idle', presence, action, actions = [], setPicture, rename }: {
  id: string; picture?: BotPicture; name: string; label?: string; role?: string; mood?: AvatarMood;
  /** Its presence: the dot on its avatar and its word and reason on the line under the name. */
  presence?: PresenceView;
  action?: CardAction; actions?: readonly MenuEntry[]; setPicture?(picture: BotPicture): void; rename?(name: string): void;
}) {
  const t = useTranslate();
  const locale = dateLocale(useContext(LocaleContext));
  // While the connection is down the presence cannot be confirmed: it reads as the last one known, as the conversation's title says it.
  const connection = useConnection();
  const known = (words: string) => connection ? lastKnownWords(words, connection, t, locale) : words;
  const [picking, setPicking] = useState(false);
  const [editing, setEditing] = useState(false);
  const nameButton = useRef<HTMLButtonElement>(null), settled = useRef(false);
  const avatar = <BotAvatar id={id} {...(picture ? { picture } : {})} size={44} mood={connection ? 'idle' : mood} {...(presence ? { presence: { ...presence.picture, label: known(presence.picture.label) } } : {})} />;
  function finish(value: string | undefined) {
    if (settled.current) return;
    settled.current = true;
    setEditing(false);
    if (value !== undefined && value.trim() && value.trim() !== name) rename?.(value.trim());
    queueMicrotask(() => nameButton.current?.focus({ preventScroll: true }));
  }
  const roleLine = [presence ? known(presence.label) : undefined, connection ? undefined : presence?.delegated, presence?.presence.asleep ? t('navigation.resting') : undefined, role, label].filter(Boolean).join(' · ') || t('details.yourAssistant');
  return <div className="lab-assistant-card" data-details-card>
    <div className="lab-details-identity">
      {setPicture ? <Button variant="plain" className="lab-assistant-card-avatar" aria-label={t('card.avatar')} aria-expanded={picking} onClick={() => setPicking(open => !open)}>{avatar}</Button>
        : <span className="lab-assistant-card-avatar">{avatar}</span>}
      <div className="lab-details-identity-text">
        {editing ? <TextInput className="lab-assistant-card-name" aria-label={t('card.name')} defaultValue={name} maxLength={60} autoFocus
          onFocus={event => event.currentTarget.select()} onBlur={event => finish(event.currentTarget.value)}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'Enter') { event.preventDefault(); finish(event.currentTarget.value); }
            else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish(undefined); }
          }} />
          : <p className="lab-assistant-card-name" title={name}>{name}</p>}
        <p className="lab-assistant-card-role" {...(presence ? { 'data-presence': presence.presence.state, title: known(presence.title) } : {})} {...(connection ? { 'data-connection': connection.state } : {})}>{roleLine}</p>
        {presence?.detail && !connection ? <p className="lab-assistant-card-reason">{presence.detail}</p> : null}
      </div>
      {rename && !editing ? <IconButton ref={nameButton} icon="pencil" label={t('card.rename', { name })} onClick={() => { settled.current = false; setEditing(true); }} /> : null}
    </div>
    {picking && setPicture ? <AvatarPicker id={id} {...(picture ? { picture } : {})} onChange={setPicture} /> : null}
    {action || actions.length ? <div className="lab-assistant-card-actions">
      {action ? <Button size="small" disabled={action.disabled ?? false} onClick={action.onSelect}>
        {action.icon ? <Icon name={action.icon} size={16} /> : null}<span>{action.label}</span></Button> : null}
      {actions.length ? <Menu label={t('card.more', { name })} items={actions} /> : null}
    </div> : null}
  </div>;
}
