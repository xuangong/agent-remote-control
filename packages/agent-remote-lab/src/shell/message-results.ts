import type { MessageSearchSnippet } from '@orchardworks/agent-remote-protocol';

/** A message the palette found in some chat: choosing it opens that chat at the message. */
export interface MessageResult {
  id: string;
  /** The chat's name: the assistant's, else the session's title. */
  title: string;
  excerpt: MessageSearchSnippet;
  /** When the message was written, in ms since the epoch. */
  at: number;
  run(): void;
}

export interface MessageResults {
  results: readonly MessageResult[];
  /** Only the chats this device keeps were searched, because the Relay could not be reached. */
  offline: boolean;
  /** While some chats are not indexed back to their start: the time back to which every chat is searched (ms). Absent when the search is whole. */
  reach?: number;
}

/** The day a search reaches back to, as month and day in the page's language, with the year when it is not this year's. */
export function reachDay(reach: number, locale: string, now: number = Date.now()): string {
  const date = new Date(reach);
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : 'en-GB', { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) }).format(date);
}

/** Searches the text of every chat; `signal` aborts a search the next keystroke replaced. */
export type SearchMessages = (query: string, signal: AbortSignal) => Promise<MessageResults>;

/** A query shorter than this finds names and actions only: one character matches nearly every message. */
export const MESSAGE_QUERY_MIN_CHARS = 2;
/** The pause after a keystroke before the messages are searched, so typing a word sends one search. */
export const MESSAGE_SEARCH_DELAY_MS = 200;

/** Whether a query is long enough to search message text. */
export const searchesMessages = (query: string): boolean => [...query.trim()].length >= MESSAGE_QUERY_MIN_CHARS;

/** An excerpt as plain and marked parts, in order, for rendering the marked ones as `<mark>`. */
export function excerptParts(excerpt: MessageSearchSnippet): Array<{ text: string; marked: boolean }> {
  const parts: Array<{ text: string; marked: boolean }> = [];
  let at = 0;
  for (const [start, end] of excerpt.highlights) {
    if (start > at) parts.push({ text: excerpt.text.slice(at, start), marked: false });
    parts.push({ text: excerpt.text.slice(start, end), marked: true });
    at = end;
  }
  if (at < excerpt.text.length) parts.push({ text: excerpt.text.slice(at), marked: false });
  return parts;
}
