import { createElement, useCallback, useMemo, useState, type ReactNode } from 'react';
import { inboundFrames, isBotMessageTool, timelineEntryKey, turnExchanges, type ExchangeMarker, type Turn, type TurnExchanges } from '@orchardworks/agent-client';
import type { ProjectedTimelineEntry } from '@orchardworks/agent-remote-protocol';
import { useTaskDirectory } from '../TaskDirectory.js';
import type { ExchangeScope } from './ExchangeMarkers.js';
// The thread view opens only on a tap: it loads then, outside the App chunk.
const TwoPartyThread = lazySurface(() => import('./TwoPartyThread.js'), module => module.TwoPartyThread, { frame: 'overlay' }).Later;
import { useBotMessages, useThreadSeen } from './use-bot-messages.js';
import { lazySurface } from '../lazy-surface.js';

const sentCalls = (turn: Turn) => turn.work.filter(step => step.entries.length === 1 && step.entries[0]!.item.type === 'tool_call'
  && isBotMessageTool(step.entries[0]!.item.name) && step.entries[0]!.item.status === 'completed').length;

/**
 * A bot conversation's exchanges with other bots (two-party threads): the Relay's thread placed in its turns, the turns without the message
 * calls the markers now stand for, the scope the marker lines read, and the thread view while one is open. Without a bot or a reader of the
 * Relay's threads it changes nothing.
 *
 * A turn's completed `message` calls leave its work only when the Relay recorded at least as many messages sent in it, so a call the Relay
 * refused stays in the work where the person can see it.
 */
export function useTimelineExchanges(turns: readonly Turn[], entries: readonly ProjectedTimelineEntry[], botId: string | undefined, botName: string,
  onInspectEntry: ((entryKey: string) => void) | undefined) {
  const directory = useTaskDirectory();
  const reader = directory?.botThreads;
  const on = !!botId && !!reader;
  const messages = useBotMessages(on ? botId : undefined, reader, entries.length);
  const names = useMemo(() => ({
    nameOf: (id: string) => directory?.botFace?.(id)?.name ?? directory?.botName?.(id),
    idOf: (name: string) => directory?.bots?.().find(bot => bot.name === name)?.botId,
  }), [directory]);
  const placed = useMemo<readonly TurnExchanges[] | undefined>(() => on ? turnExchanges(turns, botId!, messages, names) : undefined, [on, turns, botId, messages, names]);
  const shown = useMemo(() => placed ? turns.map((turn, index) => {
    const calls = sentCalls(turn), recorded = placed[index]!.tail.reduce((sum, marker) => sum + marker.count, 0);
    return calls && recorded >= calls ? { ...turn, work: turn.work.filter(step => !(step.entries.length === 1 && step.entries[0]!.item.type === 'tool_call' && isBotMessageTool(step.entries[0]!.item.name))) } : turn;
  }) : turns, [placed, turns]);
  const [open, setOpen] = useState<{ botId: string; name: string } | undefined>();
  const seen = useThreadSeen();
  const scope = useMemo<ExchangeScope | undefined>(() => on ? { botId: botId!, ...(open ? { openWith: open.botId } : {}),
    open: (marker: ExchangeMarker) => setOpen(current => current?.botId === marker.botId ? undefined : { botId: marker.botId, name: marker.name }),
    seen: (other: string) => seen(botId!, other) } : undefined, [on, botId, open, seen]);
  // Trace opens at the entry that carries a message: the frame that brought it, or the last send call before it was recorded.
  const locate = useCallback((messageId: string): boolean => {
    if (!onInspectEntry) return false;
    const inbound = entries.find(entry => inboundFrames(entry).messages.some(frame => frame.messageId === messageId));
    const sent = messages.find(message => message.id === messageId && message.from === botId);
    const call = sent ? [...entries].reverse().find(entry => entry.item.type === 'tool_call' && isBotMessageTool(entry.item.name) && Date.parse(entry.timestamp) <= sent.at + 2000) : undefined;
    const target = inbound ?? call;
    if (target) onInspectEntry(timelineEntryKey(target));
    return !!target;
  }, [entries, messages, botId, onInspectEntry]);
  const thread: ReactNode = on && open ? createElement(TwoPartyThread, { key: open.botId, me: botId!, them: open.botId, names: { me: botName, them: open.name }, reader: reader!,
    revision: entries.length, onClose: () => setOpen(undefined), ...(onInspectEntry ? { onShowInTrace: locate } : {}) }) : null;
  return { turns: shown, exchanges: placed, scope, thread, on };
}
