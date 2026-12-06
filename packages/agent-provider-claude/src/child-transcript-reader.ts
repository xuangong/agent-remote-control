import { open, readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { lastEntryKind, metaFacts, promptTitle, type ClaudeChildTranscriptFacts } from './child-transcript.js';
import { transcriptFile } from './prompt-edit.js';

/** The longest last entry read; a longer one leaves the state to the time of the last write. */
const TAIL_LIMIT = 8 * 1024 * 1024;
const HEAD_LIMIT = 256 * 1024;

/**
 * What the files of a session's subagents say, without reading their conversations: the meta record, the time of the last write,
 * the first prompt when the meta record has no title and the last entry. `ids` limits the read to those subagents.
 */
export async function readChildTranscripts(sessionId: string, env: NodeJS.ProcessEnv = process.env, ids?: readonly string[]): Promise<ClaudeChildTranscriptFacts[]> {
  const file = await transcriptFile(sessionId, env);
  if (!file) return [];
  const directory = join(file.slice(0, -'.jsonl'.length), 'subagents');
  let names: string[];
  try { names = await readdir(directory); } catch { return []; }
  const wanted = ids ? new Set(ids) : undefined;
  const facts: ClaudeChildTranscriptFacts[] = [];
  for (const name of names) {
    const id = /^agent-([\w-]+)\.jsonl$/.exec(name)?.[1];
    if (!id || wanted && !wanted.has(id)) continue;
    const path = join(directory, name);
    const modified = await stat(path).then(entry => entry.mtimeMs, () => undefined);
    if (modified === undefined) continue;
    const meta = metaFacts(await readFile(join(directory, `agent-${id}.meta.json`), 'utf8').then(JSON.parse, () => undefined));
    const title = meta.title ?? promptTitle(parse(await headLine(path)));
    const last = await tailLine(path);
    facts.push({ id, nested: meta.nested, modifiedAt: Math.round(modified), ...(title ? { title } : {}), ...(meta.finished ? { finished: true } : {}),
      ...(last !== undefined ? { last: lastEntryKind(parse(last)) } : {}) });
  }
  return facts;
}

function parse(line: string | undefined): unknown {
  if (!line) return undefined;
  try { return JSON.parse(line); } catch { return undefined; }
}

async function headLine(path: string): Promise<string | undefined> {
  const handle = await open(path, 'r').catch(() => undefined);
  if (!handle) return undefined;
  try {
    const buffer = Buffer.alloc(HEAD_LIMIT);
    const { bytesRead } = await handle.read(buffer, 0, HEAD_LIMIT, 0);
    const text = buffer.subarray(0, bytesRead).toString('utf8');
    const end = text.indexOf('\n');
    return end < 0 ? (bytesRead < HEAD_LIMIT ? text : undefined) : text.slice(0, end);
  } finally { await handle.close(); }
}

/** The last complete line, read from the end in growing chunks. */
async function tailLine(path: string): Promise<string | undefined> {
  const handle = await open(path, 'r').catch(() => undefined);
  if (!handle) return undefined;
  try {
    const size = (await handle.stat()).size;
    for (let chunk = 64 * 1024; ; chunk *= 4) {
      const length = Math.min(chunk, size), start = size - length;
      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, start);
      const lines = buffer.toString('utf8').split('\n');
      while (lines.length && !lines.at(-1)!.trim()) lines.pop();
      if (lines.length > 1 || start === 0) return lines.at(-1);
      if (length >= TAIL_LIMIT || length === size) return undefined;
    }
  } finally { await handle.close(); }
}
