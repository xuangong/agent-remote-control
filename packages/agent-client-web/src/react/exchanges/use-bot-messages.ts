import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { BOT_THREAD_PAGE_MAX, type BotThread, type BotThreadMessage } from '@orchardworks/agent-remote-protocol';

type ThreadReader = { read(botId: string, query?: { with?: string; before?: string; limit?: number }): Promise<BotThread> };

/**
 * A bot's latest messages with every other bot, from the Relay: the marker lines read them. Read again when `revision` changes (the conversation
 * gained rows), at most once a second. A failed read keeps what was read before: the markers fall back to the frames the timeline holds.
 */
export function useBotMessages(botId: string | undefined, reader: ThreadReader | undefined, revision: unknown): readonly BotThreadMessage[] {
  const [messages, setMessages] = useState<{ botId?: string; list: readonly BotThreadMessage[] }>({ list: [] });
  const last = useRef(0);
  useEffect(() => {
    if (!botId || !reader) return;
    let live = true;
    const wait = Math.max(0, last.current + 1000 - Date.now());
    const timer = setTimeout(() => {
      last.current = Date.now();
      reader.read(botId, { limit: BOT_THREAD_PAGE_MAX }).then(thread => { if (live) setMessages({ botId, list: thread.messages }); }, () => undefined);
    }, wait);
    return () => { live = false; clearTimeout(timer); };
  }, [botId, reader, revision]);
  return messages.botId === botId ? messages.list : [];
}

/** One page of the thread between two bots and the older pages the reader asked for, newest last. */
export function usePairThread(botId: string, other: string, reader: ThreadReader | undefined, revision: unknown) {
  const [state, setState] = useState<{ key: string; messages: readonly BotThreadMessage[]; before?: string; loading: boolean; error?: boolean }>({ key: '', messages: [], loading: true });
  const key = `${botId} ${other}`;
  useEffect(() => {
    if (!reader) return;
    let live = true;
    reader.read(botId, { with: other }).then(thread => {
      if (!live) return;
      // A refresh keeps the older pages already loaded.
      setState(previous => {
        const older = previous.key === key ? previous.messages.filter(message => !thread.messages.some(item => item.id === message.id) && (thread.messages[0] === undefined || message.at <= thread.messages[0].at)) : [];
        return { key, messages: [...older, ...thread.messages], ...(previous.key === key && older.length ? previous.before ? { before: previous.before } : {} : thread.before ? { before: thread.before } : {}), loading: false };
      });
    }, () => { if (live) setState(previous => ({ ...previous, key, loading: false, error: true })); });
    return () => { live = false; };
  }, [botId, other, reader, revision, key]);
  const loadOlder = useCallback(async () => {
    if (!reader || !state.before) return;
    const page = await reader.read(botId, { with: other, before: state.before });
    setState(previous => ({ key, messages: [...page.messages, ...previous.messages], ...(page.before ? { before: page.before } : {}), loading: false }));
  }, [reader, botId, other, state.before, key]);
  const current = state.key === key ? state : { key, messages: [], loading: true };
  return { ...current, loadOlder: current.before ? loadOlder : undefined };
}

/** When the person last opened the thread with a bot, on this device. */
const seenKey = (botId: string, other: string) => `arc.thread.seen.${botId}.${other}`;
const listeners = new Set<() => void>();
function readSeen(botId: string, other: string): number {
  try { return Number(globalThis.localStorage?.getItem(seenKey(botId, other)) ?? 0) || 0; } catch { return 0; }
}
export function markThreadSeen(botId: string, other: string, at: number): void {
  if (at <= readSeen(botId, other)) return;
  try { globalThis.localStorage?.setItem(seenKey(botId, other), String(at)); } catch { /* A device that keeps nothing shows the dot again. */ }
  for (const listener of listeners) listener();
}
/** A reader of the seen times that renders again when one changes. */
export function useThreadSeen(): (botId: string, other: string) => number {
  const version = useSyncExternalStore(listener => { listeners.add(listener); return () => listeners.delete(listener); }, () => seenVersion(), () => 0);
  return useCallback((botId: string, other: string) => readSeen(botId, other), [version]);
}
let version = 0;
listeners.add(() => { version++; });
const seenVersion = () => version;
