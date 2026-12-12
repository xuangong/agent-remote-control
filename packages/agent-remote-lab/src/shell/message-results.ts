/** A message the palette found in some chat: choosing it opens that chat at the message. */
export interface MessageResult {
  id: string;
  /** The chat's name: the assistant's, else the session's title. */
  title: string;
  /** An excerpt of the message as plain and marked parts, in order; the marked parts are the query's words. */
  excerpt: ReadonlyArray<{ text: string; marked: boolean }>;
  /** When the message was written, in ms since the epoch. */
  at: number;
  run(): void;
}

export interface MessageResults {
  results: readonly MessageResult[];
  /** Only the chats this device keeps were searched, because the Relay could not be reached. */
  offline: boolean;
  /** While some chats are not indexed back to their start: the time back to which every chat is searched (ms). Absent when the search is whole. */
  reach?: number | undefined;
}

/** Searches the text of every chat; `signal` aborts a search the next keystroke replaced. */
export type SearchMessages = (query: string, signal: AbortSignal) => Promise<MessageResults>;

/** A query shorter than this finds names and actions only: one character matches nearly every message. */
export const MESSAGE_QUERY_MIN_CHARS = 2;
/** The pause after a keystroke before the messages are searched, so typing a word sends one search. */
export const MESSAGE_SEARCH_DELAY_MS = 200;

/** Whether a query is long enough to search message text. */
export const searchesMessages = (query: string): boolean => [...query.trim()].length >= MESSAGE_QUERY_MIN_CHARS;
