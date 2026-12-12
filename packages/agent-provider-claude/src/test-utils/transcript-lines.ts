import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getSessionMessages } from '@anthropic-ai/claude-agent-sdk';
import type { ProviderObservation } from '@orchardworks/agent-provider-sdk';
import { ClaudeImageRegistry } from '../images.js';
import { projectClaudeHistory } from '../history-timeline.js';
import { promptTurns, readTranscript } from '../prompt-edit.js';
import { withTranscriptExtras } from '../transcript-extras.js';
import type { TranscriptFile } from '../transcript-file.js';

export const SESSION = '33333333-3333-4333-8333-333333333333';

/** Builds the lines of a synthetic Claude Code transcript: each helper returns the line and remembers its uuid as the parent of the next. */
export class TranscriptBuilder {
  readonly lines: string[] = [];
  private tick = 0;
  private counter = 0;
  /** The uuid the next line hangs from by default. */
  tip: string | null = null;

  uuid(): string { return `00000000-0000-4000-8000-${String(++this.counter).padStart(12, '0')}`; }
  private stamp(): string { return new Date(Date.UTC(2026, 11, 1, 0, 0, ++this.tick)).toISOString(); }
  private push(value: Record<string, unknown>, advance = true): string {
    const uuid = (value.uuid as string | undefined) ?? this.uuid();
    this.lines.push(JSON.stringify({ parentUuid: this.tip, isSidechain: false, sessionId: SESSION, timestamp: this.stamp(), uuid, ...value }));
    if (advance) this.tip = uuid;
    return uuid;
  }

  prompt(text: string, extra: Record<string, unknown> = {}): string { return this.push({ type: 'user', message: { role: 'user', content: text }, ...extra }); }
  assistant(messageId: string, content: unknown[], extra: Record<string, unknown> = {}): string {
    return this.push({ type: 'assistant', message: { id: messageId, role: 'assistant', model: 'claude-sonnet-4-5', content }, ...extra });
  }
  result(toolUseId: string, output: string, extra: Record<string, unknown> = {}): string {
    return this.push({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content: output }] }, toolUseResult: { stdout: output }, ...extra });
  }
  attachment(attachment: Record<string, unknown>, extra: Record<string, unknown> = {}): string { return this.push({ type: 'attachment', attachment, ...extra }); }
  raw(value: Record<string, unknown>): string { return this.push(value); }
  noise(): void { this.lines.push(JSON.stringify({ type: 'file-history-snapshot', messageId: this.uuid(), snapshot: {} })); }

  /** A turn: the prompt, thinking and text, one tool with its result, a closing text. */
  turn(n: number): void {
    this.prompt(`Question ${n}`);
    this.assistant(`msg-${n}-1`, [{ type: 'thinking', thinking: `Thought ${n}` }, { type: 'text', text: `Working on ${n}.` }]);
    this.assistant(`msg-${n}-2`, [{ type: 'tool_use', id: `tool-${n}`, name: 'Bash', input: { command: 'pwd' } }]);
    this.result(`tool-${n}`, `/workspace/${n}`);
    this.assistant(`msg-${n}-3`, [{ type: 'text', text: `Done ${n}.` }]);
  }

  /** A message whose blocks are separate rows with two parallel tools; the second finishes first and the next message follows the first's result. */
  parallelTools(n: number): void {
    this.prompt(`Parallel ${n}`);
    const message = `msg-p${n}`;
    const first = this.assistant(message, [{ type: 'text', text: 'Running both.' }]);
    const a = this.assistant(message, [{ type: 'tool_use', id: `tool-${n}-a`, name: 'Bash', input: { command: 'echo a' } }]);
    const b = this.assistant(message, [{ type: 'tool_use', id: `tool-${n}-b`, name: 'Bash', input: { command: 'echo b' } }]);
    this.tip = b; this.result(`tool-${n}-b`, 'b');
    this.tip = a; this.result(`tool-${n}-a`, 'a');
    void first;
    this.assistant(`msg-p${n}-done`, [{ type: 'text', text: 'Both done.' }]);
  }

  text(): string { return this.lines.map(line => `${line}\n`).join(''); }
}

/** A transcript file the test grows: every read is recorded, and the data can be replaced. */
export function growingFile(initial = Buffer.alloc(0)) {
  let data = initial;
  const reads: Array<{ offset: number; length: number; got: number }> = [];
  const file: TranscriptFile = {
    size: async () => data.length,
    read: async (offset, length) => { const got = data.subarray(offset, offset + length); reads.push({ offset, length, got: got.length }); return Buffer.from(got); },
    close: async () => {},
  };
  return { file, reads, set: (next: Buffer) => { data = next; }, append: (more: Buffer | string) => { data = Buffer.concat([data, Buffer.from(more)]); }, get size() { return data.length; } };
}

const withoutTime = (observations: ProviderObservation[]) => observations.map(({ occurredAt: _occurredAt, ...rest }) => rest);
export { withoutTime };

/** What a resumed session shows for a whole transcript: the SDK's session read, the transcript extras and the turn ids, projected. */
export async function rereadTranscript(text: string): Promise<ProviderObservation[]> {
  const root = await mkdtemp(join(tmpdir(), 'claude-follow-'));
  const before = process.env.CLAUDE_CONFIG_DIR;
  try {
    await mkdir(join(root, 'projects', '-workspace'), { recursive: true });
    await writeFile(join(root, 'projects', '-workspace', `${SESSION}.jsonl`), text);
    process.env.CLAUDE_CONFIG_DIR = root;
    const rows = await readTranscript(SESSION, process.env, true);
    const messages = withTranscriptExtras(SESSION, await getSessionMessages(SESSION), rows);
    const turns = promptTurns(rows ?? []);
    const images = new ClaudeImageRegistry(SESSION);
    try { return projectClaudeHistory(SESSION, messages.map(message => { const turnId = turns.get(message.uuid); return turnId ? { ...message, turnId } : message; }), images); } finally { images.stop(); }
  } finally {
    if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = before;
    await rm(root, { recursive: true, force: true });
  }
}
