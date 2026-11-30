/**
 * What a self-review reads of its bot's conversation (reflection design R6, R16): at most `REVIEW_READ_CHARS` characters in all, and a record of
 * what the person wrote in the pages it served, so a fact about the person can be checked against a verbatim quote. Text of any other origin (a
 * tool result, a file, another assistant's message, an input the Relay framed) is never registered.
 */
import { isFramedInput, REVIEW_QUOTE_LIMIT, REVIEW_READ_CHARS } from '@orchardworks/agent-remote-protocol';

interface Entry { item?: { type?: string; text?: unknown } }

export class ReviewReader {
  private served = 0;
  private readonly written: string[] = [];
  constructor(private readonly limit = REVIEW_READ_CHARS) {}
  /** The entries of a page that fit what is left of the cap, whole and in order; `capped` says the rest was cut. */
  serve<T extends Entry>(entries: readonly T[]): { entries: T[]; capped: boolean } {
    const out: T[] = [];
    for (const entry of entries) {
      const size = JSON.stringify(entry).length;
      if (this.served + size > this.limit) return { entries: out, capped: true };
      this.served += size; out.push(entry);
      const item = entry.item;
      if (item?.type === 'user_message' && typeof item.text === 'string' && !isFramedInput(item.text)) this.written.push(item.text);
    }
    return { entries: out, capped: false };
  }
  /** Whether the phrase stands verbatim in something the person wrote in what this review read. */
  verified(quote: string): boolean {
    return quote.length > 0 && quote.length <= REVIEW_QUOTE_LIMIT && this.written.some(text => text.includes(quote));
  }
}
