import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { SESSION_PREVIEW_LENGTH, SESSION_PREVIEW_MAX_LENGTH, SESSION_STATE_LIMIT, type ProjectedTimelineEntry, type TimelineCursor } from '@orchardworks/agent-remote-protocol';

/** What an open session offers for reading its latest reply: where its timeline is, and the timeline's tail. */
export interface ReplySource {
  timelineCursor(): TimelineCursor;
  fetchTimeline(request: { requestId: string; agentId: string; direction: 'tail'; limit: number }): { payload: { entries: readonly ProjectedTimelineEntry[]; hasOlder?: boolean } };
}
export interface ReplySession { providerId: string; nativeSessionId: string }
/** When a session's latest reply was produced, and a short plain-text excerpt of it. */
export interface ReplyFacts { replyAt: number; preview: string }
export interface SessionReplies {
  /** Reads an open session's latest reply, when its timeline moved since the last reading. */
  observe(session: ReplySession, agentId: string, source: ReplySource): void;
  facts(session: ReplySession): ReplyFacts | undefined;
  /** Every session whose latest reply is remembered, open or released, with that reply's time. */
  remembered(): Array<ReplySession & { replyAt: number }>;
  /** Resolves once the remembered replies are on disk. */
  flush(): Promise<void>;
  /** Writes what is not yet on disk and stops. */
  close(): void;
}
export interface SessionRepliesOptions {
  /** Where replies are kept across restarts; without it they live in memory only. */
  file?: string;
  limit?: number;
  saveDelayMs?: number;
}

/** Entries read from a timeline's end to find its latest reply, and how far back to look when those are all work. */
const TAIL = 12, LONG_TAIL = 64;
const key = (session: ReplySession) => JSON.stringify([session.providerId, session.nativeSessionId]);

/** A reply as one line of plain text: Markdown marks, code blocks and link targets removed, cut to the preview length. */
export function replyPreview(text: string): string | undefined {
  const plain = text
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`([^`\n]*)`/g, '$1')
    .replace(/^[ \t]{0,3}(?:#{1,6}|>|[-*+]|\d+[.)])[ \t]+/gm, '')
    .replace(/(\*\*|\*|~~)(?=\S)([^\n]*?\S)\1/g, '$2')
    .replace(/(?<!\w)(__|_)(?=\S)([^\n]*?\S)\1(?!\w)/g, '$2')
    .replace(/\s+/g, ' ').trim();
  if (!plain) return undefined;
  if (plain.length <= SESSION_PREVIEW_LENGTH) return plain;
  const cut = plain.slice(0, SESSION_PREVIEW_LENGTH - 1), space = cut.lastIndexOf(' ');
  return `${(space > SESSION_PREVIEW_LENGTH * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** A reply as remembered: its facts, and the message it is, so the same message read again keeps the time it was first read with. */
interface KnownReply extends ReplyFacts { messageId?: string }

function latestReply(entries: readonly ProjectedTimelineEntry[]): KnownReply | undefined {
  for (let index = entries.length - 1; index >= 0; index--) {
    const item = entries[index]!.item;
    if (item.type !== 'assistant_message') continue;
    const preview = replyPreview(item.text), replyAt = Math.floor(Date.parse(entries[index]!.timestamp));
    if (preview && Number.isSafeInteger(replyAt) && replyAt >= 0) return { replyAt, preview, ...(item.messageId ? { messageId: item.messageId } : {}) };
  }
  return undefined;
}

/**
 * Each session's latest reply, read from the tails of the timelines this Controller holds open and remembered after a
 * session is released, so the Relay can show it without opening the session. Facts are derived from the sessions and
 * can be rebuilt from them; the most recent replies within the limit are kept.
 */
export function createSessionReplies(options: SessionRepliesOptions = {}): SessionReplies {
  const limit = options.limit ?? SESSION_STATE_LIMIT, saveDelayMs = options.saveDelayMs ?? 2_000, file = options.file;
  const replies = new Map<string, KnownReply>();
  /** The timeline position each session was last read at. */
  const read = new Map<string, string>();
  let dirty = false, closed = false, timer: ReturnType<typeof setTimeout> | undefined, saving = Promise.resolve();
  load();

  function load() {
    if (!file) return;
    try {
      const value = JSON.parse(readFileSync(file, 'utf8')) as { version?: unknown; replies?: unknown };
      if (value?.version !== 2 || !Array.isArray(value.replies)) return;
      for (const row of value.replies.slice(-limit)) {
        if (!Array.isArray(row) || row.length !== 5) continue;
        const [providerId, nativeSessionId, replyAt, preview, messageId] = row as unknown[];
        if (typeof providerId !== 'string' || !providerId || providerId.length > 512 || typeof nativeSessionId !== 'string' || !nativeSessionId || nativeSessionId.length > 4096
          || !Number.isSafeInteger(replyAt) || (replyAt as number) < 0 || typeof preview !== 'string' || !preview || preview.length > SESSION_PREVIEW_MAX_LENGTH
          || messageId !== null && (typeof messageId !== 'string' || !messageId || messageId.length > 4096)) continue;
        replies.set(key({ providerId, nativeSessionId }), { replyAt: replyAt as number, preview, ...(messageId ? { messageId: messageId as string } : {}) });
      }
    } catch { /* A missing or damaged file starts empty; replies come back as sessions reply. */ }
  }
  function encode() {
    return JSON.stringify({ version: 2, replies: [...replies].map(([id, facts]) => [...JSON.parse(id) as [string, string], facts.replyAt, facts.preview, facts.messageId ?? null]) });
  }
  function save(): Promise<void> {
    saving = saving.then(async () => {
      if (!dirty || !file) return;
      dirty = false;
      const temporary = `${file}.${process.pid}.tmp`;
      try {
        await mkdir(dirname(file), { recursive: true });
        await writeFile(temporary, encode(), { mode: 0o600 });
        await rename(temporary, file);
      } catch { dirty = true; /* Kept in memory; the next reply writes again. */ }
    });
    return saving;
  }
  function schedule() {
    dirty = true;
    if (!file || closed || timer) return;
    timer = setTimeout(() => { timer = undefined; void save(); }, saveDelayMs);
    timer.unref?.();
  }
  function remember(id: string, read: KnownReply) {
    const previous = replies.get(id);
    // A session read again (reopened, its transcript replayed) may date a message differently from its live reading: the time it was first
    // read with stays, so a reply the owner has seen never turns unread again.
    const facts = previous?.messageId !== undefined && previous.messageId === read.messageId ? { ...read, replyAt: previous.replyAt } : read;
    if (previous && (facts.replyAt < previous.replyAt || facts.replyAt === previous.replyAt && facts.preview === previous.preview)) return;
    replies.delete(id); replies.set(id, facts);
    if (replies.size > limit) {
      let oldest: [string, KnownReply] | undefined;
      for (const entry of replies) if (!oldest || entry[1].replyAt < oldest[1].replyAt) oldest = entry;
      if (oldest) replies.delete(oldest[0]);
    }
    schedule();
  }

  return {
    observe(session, agentId, source) {
      if (closed) return;
      const id = key(session);
      let position: string, found: KnownReply | undefined, more = false;
      try {
        const cursor = source.timelineCursor();
        position = `${cursor.epoch}:${cursor.seq}`;
        if (read.get(id) === position) return;
        for (const size of [TAIL, LONG_TAIL]) {
          const page = source.fetchTimeline({ requestId: 'session-replies', agentId, direction: 'tail', limit: size }).payload;
          found = latestReply(page.entries);
          more = !!page.hasOlder || page.entries.length >= size;
          if (found || !more) break;
        }
      } catch { return; }
      // Older history arrives before the tail without moving the position, so a session read without finding a reply is
      // read again until its history is in or a reply comes.
      if (!found && more) return;
      if (read.size >= 2 * limit) read.clear();
      read.set(id, position);
      if (found) remember(id, found);
    },
    facts(session) {
      const facts = replies.get(key(session));
      return facts && { replyAt: facts.replyAt, preview: facts.preview };
    },
    remembered() {
      return [...replies].map(([id, facts]) => { const [providerId, nativeSessionId] = JSON.parse(id) as [string, string]; return { providerId, nativeSessionId, replyAt: facts.replyAt }; });
    },
    flush() {
      if (timer) { clearTimeout(timer); timer = undefined; }
      return save();
    },
    close() {
      if (closed) return;
      closed = true;
      if (timer) { clearTimeout(timer); timer = undefined; }
      if (!dirty || !file) return;
      // Shutdown may not wait for a pending write, so the last replies are written at once.
      try {
        mkdirSync(dirname(file), { recursive: true });
        const temporary = `${file}.${process.pid}.tmp`;
        writeFileSync(temporary, encode(), { mode: 0o600 });
        renameSync(temporary, file);
        dirty = false;
      } catch { /* The replies come back as sessions reply again. */ }
    },
  };
}
