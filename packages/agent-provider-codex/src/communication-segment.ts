import { open, type FileHandle } from 'node:fs/promises';
import { consumeCommunicationLine, MAX_COMMUNICATION_LINE_BYTES, type CommunicationLog } from './communication-log.js';
import { isRecord, readString } from './native.js';

const HEADER_BLOCK_BYTES = 64 * 1024;
const SCAN_BLOCK_BYTES = 64 * 1024;
const SEEK_BLOCK_BYTES = 1024 * 1024;
/** Lines of other turns can precede a turn's own by this long; a scan that starts by time starts this much earlier. */
export const COMMUNICATION_SEEK_SLACK_MS = 5000;

/** The first line of a rollout, which names the thread, and where it ends (after its newline). */
async function readHeader(file: FileHandle, size: number): Promise<{ text: string; end: number } | undefined> {
  const pieces: Buffer[] = [];
  let length = 0;
  for (let position = 0; position < size;) {
    const buffer = Buffer.alloc(Math.min(HEADER_BLOCK_BYTES, size - position));
    const { bytesRead } = await file.read(buffer, 0, buffer.length, position);
    if (!bytesRead) return undefined;
    const newline = buffer.subarray(0, bytesRead).indexOf(10);
    if (newline >= 0) { pieces.push(buffer.subarray(0, newline)); return { text: Buffer.concat(pieces).toString('utf8'), end: position + newline + 1 }; }
    pieces.push(buffer.subarray(0, bytesRead)); length += bytesRead; position += bytesRead;
    if (length > MAX_COMMUNICATION_LINE_BYTES) return undefined;
  }
  return undefined;
}

/** The timestamp of the first complete line that starts after `position`, and where it starts; undefined when there is none. */
async function timestampAfter(file: FileHandle, position: number, size: number): Promise<{ time: number; start: number } | undefined> {
  const buffer = Buffer.alloc(Math.min(SEEK_BLOCK_BYTES, size - position));
  const { bytesRead } = await file.read(buffer, 0, buffer.length, position);
  const first = buffer.subarray(0, bytesRead).indexOf(10);
  if (first < 0) return undefined;
  const second = buffer.subarray(first + 1, bytesRead).indexOf(10);
  if (second < 0) return undefined;
  try {
    const row = JSON.parse(buffer.toString('utf8', first + 1, first + 1 + second)) as { timestamp?: unknown };
    const time = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : NaN;
    return Number.isFinite(time) ? { time, start: position + first + 1 } : undefined;
  } catch { return undefined; }
}

/**
 * The start of a line before which every line is earlier than `time`, found by halving the file on the lines' timestamps (a rollout is
 * written in time order), so a rollout of any size costs a few reads of at most 1 MiB and a short scan.
 */
export async function communicationOffsetAtTime(filePath: string, time: number): Promise<number> {
  const file = await open(filePath, 'r');
  try {
    const size = (await file.stat()).size;
    let low = (await readHeader(file, size))?.end ?? 0, high = size;
    while (high - low > 2 * SEEK_BLOCK_BYTES) {
      const middle = low + Math.floor((high - low) / 2);
      const at = await timestampAfter(file, middle, size);
      if (!at || at.time >= time) high = middle; else low = at.start;
    }
    return low;
  } finally { await file.close(); }
}

/** The size of a rollout file: where a follow that starts at the end begins. */
export async function communicationFileSize(filePath: string): Promise<number> {
  const file = await open(filePath, 'r');
  try { return (await file.stat()).size; } finally { await file.close(); }
}

/** The turn a rollout line starts, if it is a turn's start. */
function startedTurn(line: string): string | undefined {
  try {
    const row = JSON.parse(line) as { type?: unknown; payload?: unknown };
    if (!isRecord(row) || !isRecord(row.payload)) return undefined;
    if (row.type === 'turn_context' || row.type === 'event_msg' && row.payload.type === 'task_started') return readString(row.payload.turn_id);
  } catch { /* Not a record. */ }
  return undefined;
}

/**
 * The communication records of the part of a rollout from `from` (the start of a line), with what its first line says of the thread.
 * With `turns`, the scan stops at the first turn start that is not one of them once one of them has started: what lies beyond belongs to
 * later turns. `next` is where the next scan of the thread begins: the line that stopped this one, or the end of the complete lines.
 * Memory is the records of the scanned part, never the file.
 */
export async function readCommunicationSegment(filePath: string, threadId: string, options: { from: number; turns?: ReadonlySet<string> }): Promise<{ log: CommunicationLog; next: number }> {
  const file = await open(filePath, 'r');
  try {
    const stat = await file.stat();
    if (!stat.isFile()) throw new Error('Communication history is not a regular file');
    const header = await readHeader(file, stat.size);
    if (!header) throw new Error('Communication history identity is unavailable');
    const log: CommunicationLog = { path: filePath, inode: stat.ino, device: stat.dev, size: stat.size, modified: stat.mtimeMs, offset: 0, lines: 0,
      verified: false, incomplete: false, messages: new Map(), anchors: new Map(), turns: new Map(), latestTime: -Infinity };
    consumeCommunicationLine(log, header.text, threadId);
    if (!log.verified) throw new Error('Communication history identity is unavailable');
    let position = Math.max(options.from, header.end);
    if (position > stat.size) throw new Error('Communication history offset is beyond the file');
    let pending = Buffer.alloc(0);
    let pendingStart = position;
    let oversized = false;
    let started = false;
    const buffer = Buffer.alloc(SCAN_BLOCK_BYTES);
    scan: while (position < stat.size) {
      const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, stat.size - position), position);
      if (!bytesRead) break;
      let start = 0;
      for (let end = buffer.indexOf(10, start); end >= 0 && end < bytesRead; end = buffer.indexOf(10, start)) {
        const part = buffer.subarray(start, end);
        if (!oversized && pending.length + part.length <= MAX_COMMUNICATION_LINE_BYTES) {
          const line = Buffer.concat([pending, part]).toString('utf8');
          if (options.turns && (line.includes('"task_started"') || line.includes('"turn_context"'))) {
            const turnId = startedTurn(line);
            if (turnId !== undefined) {
              if (options.turns.has(turnId)) started = true;
              else if (started) break scan;
            }
          }
          consumeCommunicationLine(log, line, threadId);
        } else { log.incomplete = true; log.lines++; }
        pending = Buffer.alloc(0); oversized = false;
        pendingStart = position + end + 1;
        start = end + 1;
      }
      const tail = buffer.subarray(start, bytesRead);
      if (!oversized && pending.length + tail.length <= MAX_COMMUNICATION_LINE_BYTES) pending = Buffer.concat([pending, tail]);
      else { pending = Buffer.alloc(0); oversized = true; }
      position += bytesRead;
    }
    return { log, next: pendingStart };
  } finally { await file.close(); }
}

/** What the first line of a rollout says of its thread. */
export async function readCommunicationHeader(filePath: string, threadId: string): Promise<CommunicationLog> {
  const file = await open(filePath, 'r');
  try {
    const stat = await file.stat();
    const header = await readHeader(file, stat.size);
    const log: CommunicationLog = { path: filePath, inode: stat.ino, device: stat.dev, size: stat.size, modified: stat.mtimeMs, offset: 0, lines: 0,
      verified: false, incomplete: false, messages: new Map(), anchors: new Map(), turns: new Map(), latestTime: -Infinity };
    if (header) consumeCommunicationLine(log, header.text, threadId);
    if (!log.verified) throw new Error('Communication history identity is unavailable');
    return log;
  } finally { await file.close(); }
}
