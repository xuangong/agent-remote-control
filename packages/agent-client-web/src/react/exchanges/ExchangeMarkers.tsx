import { createContext, Fragment, useContext, useState, type ReactNode } from 'react';
import type { ExchangeMarker } from '@orchardworks/agent-client';
import { AssistantAvatar } from '../../primitives/AssistantAvatar.js';
import { MarkerLine } from '../../primitives/MarkerLine.js';
import { useTranslate } from '../locale.js';
import { useTaskDirectory } from '../TaskDirectory.js';

/** What the marker lines of a bot's conversation need: the bot, the thread on screen, opening one, and when each was last seen. */
export interface ExchangeScope {
  readonly botId: string;
  readonly openWith?: string;
  open(marker: ExchangeMarker): void;
  seen(other: string): number;
}
export const ExchangeScopeContext = createContext<ExchangeScope | undefined>(undefined);

/** At most this many marker lines stack; the rest wait behind one more line. */
const STACK = 3;
const NAME = '\u0000';

/** A bot's face where the page draws it: its avatar as the roster does, or one from its id. */
export function BotFace({ botId, size }: { readonly botId: string; readonly size: number }) {
  const face = useTaskDirectory()?.botFace?.(botId);
  return <AssistantAvatar id={face?.avatarId ?? botId} {...(face?.picture ? { picture: face.picture } : {})} size={size} />;
}

/** The words of a marker with the other bot's avatar and name where its words say. */
function MarkerWords({ marker }: { readonly marker: ExchangeMarker }) {
  const t = useTranslate();
  const words = marker.direction === 'both' ? t('timeline.exchange.both', { count: marker.count, name: NAME })
    // One message and several are different words, also in Chinese, whose plural rules have no "one".
    : marker.count === 1 ? t(marker.direction === 'out' ? 'timeline.exchange.to' : 'timeline.exchange.from', { name: NAME })
    : t(marker.direction === 'out' ? 'timeline.exchange.toMany' : 'timeline.exchange.fromMany', { count: marker.count, name: NAME });
  const [before = '', after = ''] = words.split(NAME);
  const known = !marker.botId.startsWith('name:');
  // The spaces between the parts are for the words read aloud and copied; the line's gap spaces them on screen.
  return <>{before.trim() ? <><span>{before.trim()}</span>{' '}</> : null}
    {known ? <BotFace botId={marker.botId} size={16} /> : null}<b>{marker.name}</b>
    {after.trim() ? <>{' '}<span>{after.trim()}</span></> : null}
    {marker.waiting ? <>{' '}<span>· {t('timeline.exchange.waiting')}</span></> : null}
    {marker.steered ? <>{' '}<span>· {t('timeline.exchange.steered')}</span></> : null}</>;
}

/** One run of marker lines: each opens the thread with its bot; past three, the rest wait behind "and N more". */
export function ExchangeMarkers({ markers }: { readonly markers: readonly ExchangeMarker[] }): ReactNode {
  const scope = useContext(ExchangeScopeContext);
  const t = useTranslate();
  const [all, setAll] = useState(false);
  if (!markers.length) return null;
  const shown = all || markers.length <= STACK ? markers : markers.slice(0, STACK - 1);
  const rest = markers.length - shown.length;
  return <ul className="agent-exchange-markers" aria-label={t('timeline.exchange.label')}>
    {shown.map(marker => {
      const unread = !!scope && marker.newestInboundAt !== undefined && marker.newestInboundAt > scope.seen(marker.botId);
      const known = !marker.botId.startsWith('name:');
      return <li key={marker.key} data-exchange-with={marker.botId} data-exchange-direction={marker.direction} data-message-ids={marker.messageIds.join(' ')}>
        <MarkerLine current={scope?.openWith === marker.botId} unread={unread} disabled={!scope || !known}
          onClick={() => scope?.open(marker)}><MarkerWords marker={marker} /></MarkerLine>
      </li>;
    })}
    {rest > 0 ? <li><MarkerLine onClick={() => setAll(true)}><Fragment>{t('timeline.exchange.more', { count: rest })}</Fragment></MarkerLine></li> : null}
  </ul>;
}
