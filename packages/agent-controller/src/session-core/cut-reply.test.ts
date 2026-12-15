import { describe, expect, it } from 'vitest';
import type { AgentInputPart, AgentMessageOptions, AgentSession } from '@orchardworks/agent-provider-sdk';
import { appendSessionReferences, splitCutReply, splitSessionReferences } from '@orchardworks/agent-remote-protocol';
import { withCutReply, type CutReplies } from './cut-reply.js';

// The words of a reply a restart cut reach the resumed runtime with its next input, whoever sends it (IM audit N26). The session is a stub that
// records what it was sent; the record of the cut reply is in memory.
const WORDS = 'The keeper climbed the stairs at dusk';
function fixture(options: { withdraw?: boolean; fail?: boolean } = {}) {
  const sent: string[] = [], contents: AgentInputPart[][] = [];
  let pending: string | undefined = WORDS;
  const cut: CutReplies = { pending: async () => pending, given: async () => { pending = undefined; }, withdrawn: async words => { pending = words; } };
  const send = async (text: string, given?: AgentMessageOptions) => {
    if (options.fail) throw new Error('The CLI is away.');
    sent.push(text);
    if (options.withdraw) queueMicrotask(() => given?.onWithdrawn?.({ reason: 'stopped' }));
  };
  const session = { sendMessage: send, steer: send, sendMessageContent: async (parts: readonly AgentInputPart[]) => { contents.push([...parts]); }, title: 'stub' } as unknown as AgentSession;
  return { session: withCutReply(session, cut), sent, contents, pending: () => pending };
}

describe('the cut reply a resumed runtime is given', () => {
  it('rides with the next input once, after the sender\'s words, whoever sends it', async () => {
    const f = fixture();
    await f.session.sendMessage('[Controller restarted · running again since 2026-12-16T01:24Z · your running turn ended with its earlier run]');
    await f.session.sendMessage('Please continue the story.');
    expect(splitCutReply(f.sent[0]!)).toEqual({ text: '[Controller restarted · running again since 2026-12-16T01:24Z · your running turn ended with its earlier run]', words: WORDS });
    expect(f.sent[1]).toBe('Please continue the story.');
    expect((f.session as unknown as { title: string }).title).toBe('stub');
  });

  it('goes before a reference note the input already carries, and as a text part of its own in content', async () => {
    const note = { revision: 1, references: [{ address: 'host/claude/a', origin: 'added' as const }] };
    const f = fixture();
    await f.session.steer!(appendSessionReferences('Go on.', note));
    const referenced = splitSessionReferences(f.sent[0]!);
    expect(referenced.note).toEqual(note);
    expect(splitCutReply(referenced.text)).toEqual({ text: 'Go on.', words: WORDS });
    const g = fixture();
    await g.session.sendMessageContent!([{ type: 'text', text: 'Look at this.' }, { type: 'image', mediaType: 'image/png', data: 'AA==' } as AgentInputPart]);
    expect(g.contents[0]).toHaveLength(3);
    expect(splitCutReply((g.contents[0]![2] as { text: string }).text)).toEqual({ text: '', words: WORDS });
  });

  it('waits for the next input when the one that carried it was withdrawn before the runtime read it, or never sent', async () => {
    const f = fixture({ withdraw: true });
    await f.session.sendMessage('[Controller restarted · …]');
    await new Promise(resolve => setImmediate(resolve));
    expect(f.pending()).toBe(WORDS);
    const g = fixture({ fail: true });
    await expect(g.session.sendMessage('Please continue.')).rejects.toThrow('away');
    expect(g.pending()).toBe(WORDS);
  });
});
