/**
 * What the person saw is what the assistant knows (IM audit N26). A Controller killed while a bot's reply streams takes its CLI with it, so the
 * reply never reaches the native history, while the conversation keeps the words the person read (journal C30). The resumed runtime is given
 * those words with the session's next input, whoever sends it (the person, the Relay's restart notice, another bot), as a note after the
 * sender's text that the conversation never shows. Input withdrawn before the runtime read it gives the words back for the next input.
 */
import type { AgentInputPart, AgentMessageOptions, AgentSession } from '@orchardworks/agent-provider-sdk';
import { cutReplyAttachment, splitSessionExcerpts, withCutReplyNote } from '@orchardworks/agent-remote-protocol';

export interface CutReplies {
  /** The words of the session's reply a restart cut, that its runtime has not been given yet. */
  pending(): Promise<string | undefined>;
  /** The runtime took input that carried them. */
  given(): Promise<void>;
  /** The input that carried them was withdrawn before the runtime read it. */
  withdrawn(words: string): Promise<void>;
}

export function withCutReply(session: AgentSession, cut: CutReplies): AgentSession {
  /** Sends with the note when words wait, and settles them by what became of the input. */
  async function deliver<T>(options: AgentMessageOptions | undefined, send: (words: string | undefined, options: AgentMessageOptions | undefined) => Promise<T>): Promise<T> {
    const words = await cut.pending().catch(() => undefined);
    if (words === undefined) return send(undefined, options);
    // A withdrawal may be told before the send returns, or long after it.
    let withdrawn = false;
    const result = await send(words, { ...options, onWithdrawn: info => {
      withdrawn = true;
      void cut.withdrawn(words).catch(() => undefined);
      options?.onWithdrawn?.(info);
    } });
    if (!withdrawn) await cut.given().catch(() => undefined);
    return result;
  }
  const withNote = (parts: readonly AgentInputPart[], words: string): AgentInputPart[] => {
    const attachment: AgentInputPart = { type: 'text', text: cutReplyAttachment(words).trimStart() };
    const last = parts.at(-1);
    // Excerpts a page attached travel as the last text part; the note goes before them.
    const quoted = last?.type === 'text' && !splitSessionExcerpts(last.text).text.trim() && splitSessionExcerpts(last.text).excerpts.length > 0;
    return quoted ? [...parts.slice(0, -1), attachment, last!] : [...parts, attachment];
  };
  return new Proxy(session, {
    get(target, property) {
      if (property === 'sendMessage') return (text: string, options?: AgentMessageOptions) => deliver(options, (words, given) => target.sendMessage(words === undefined ? text : withCutReplyNote(text, words), given));
      if (property === 'steer' && target.steer) return (text: string, options?: AgentMessageOptions) => deliver(options, (words, given) => target.steer!(words === undefined ? text : withCutReplyNote(text, words), given));
      if (property === 'sendMessageContent' && target.sendMessageContent) {
        return (parts: readonly AgentInputPart[], options?: AgentMessageOptions) => deliver(options, (words, given) => target.sendMessageContent!(words === undefined ? parts : withNote(parts, words), given));
      }
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
