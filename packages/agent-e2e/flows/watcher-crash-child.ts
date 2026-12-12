// The process E48 kills: the Controller's transcript watcher with its durable ledger, following a transcript of numbered lines and
// extending a real journal (the Relay's journal service over a SQLite file). It follows in small calls so that it is often between an
// extend and a cursor write when it is killed. `drain` follows until nothing is left and exits.
import { createHash } from 'node:crypto';
import { closeSync, openSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createHostJournals } from '@orchardworks/agent-relay-core';
import { SqlJournalStore } from '@orchardworks/agent-remote-journal-sqlite';
import { openNodeJournalDatabase } from '@orchardworks/agent-remote-journal-sqlite/node';
import { durableLedgerFiles } from '@orchardworks/agent-remote-controller/host-transcript-watcher';
import { createTranscriptWatcher, fileWatcherLedger } from '@orchardworks/agent-remote-controller/transcript-watcher';
import type { ProviderObservation } from '@orchardworks/agent-provider-sdk';

const [directory, mode] = process.argv.slice(2) as [string, 'run' | 'drain'];
const HOST = 'host-1';
const SESSION_KEY = 'claude:watched';
const transcript = join(directory, 'transcript.txt');
const LINES_A_CALL = 7;

const database = await openNodeJournalDatabase(join(directory, 'journal.db'));
const journals = createHostJournals({ store: new SqlJournalStore(database) });
const opened = await journals.open(HOST, SESSION_KEY, `child-${process.pid}`, {});
if (!('generation' in opened)) throw new Error('The journal did not open.');
let sequence = opened.watermark;

/** The complete lines after a byte offset, at most a few a call: `<id> <words>`. */
function readLines(from: number): { lines: string[]; end: number; more: boolean } {
  const size = statSync(transcript).size;
  if (from >= size) return { lines: [], end: from, more: false };
  const buffer = Buffer.alloc(Math.min(size - from, 64 * 1024));
  const handle = openSync(transcript, 'r');
  try { readSync(handle, buffer, 0, buffer.length, from); } finally { closeSync(handle); }
  const text = buffer.toString('utf8');
  const lines: string[] = [];
  let at = 0;
  while (lines.length < LINES_A_CALL) {
    const newline = text.indexOf('\n', at);
    if (newline < 0) break;
    lines.push(text.slice(at, newline));
    at = newline + 1;
  }
  return { lines, end: from + Buffer.byteLength(text.slice(0, at)), more: from + Buffer.byteLength(text.slice(0, at)) < size };
}

const watcher = createTranscriptWatcher({
  sessions: async () => [{ providerId: 'claude', nativeSessionId: 'watched', createdAt: 0, updatedAt: Number.NaN }],
  follow: async (_session, read) => {
    const from = read.cursor !== undefined ? Number(read.cursor) : read.fromStart ? 0 : statSync(transcript).size;
    const { lines, end, more } = readLines(from);
    const observations = lines.map(line => ({ type: 'observation', sourceKey: line.split(' ')[0]!, text: line }) as unknown as ProviderObservation);
    return { observations, cursor: String(end), ...(more ? { more: true as const } : {}) };
  },
  published: () => false,
  append: async (_session, observations) => {
    const items = observations.map(observation => {
      const id = observation.sourceKey;
      return { row: { itemKey: id, providerId: 'claude', sourceKey: id, occurredAt: 1_725_000_000_000, item: { type: 'user_message' as const, text: (observation as unknown as { text: string }).text } },
        digest: createHash('sha256').update(id).digest('hex') };
    });
    sequence += 1;
    const published = await journals.publish(HOST, SESSION_KEY, opened.generation, [{ sequence, op: 'extend', items }]);
    if (published.refusal) throw new Error('The journal refused the items.');
    process.stdout.write('extended\n');
  },
  granted: () => true,
  reportReach: () => undefined,
  ledger: (() => {
    const ledger = fileWatcherLedger(join(directory, 'ledger'), durableLedgerFiles(join(directory, 'ledger')));
    return { ...ledger, setCursor: (key: string, cursor: string) => { process.stdout.write('saving\n'); ledger.setCursor(key, cursor); process.stdout.write('saved\n'); } };
  })(),
  now: () => 0,
  schedule: () => 0,
  cancel: () => undefined,
}, { maxBytes: 64 * 1024 });

process.stdout.write('ready\n');
if (mode === 'drain') {
  await watcher.pass();
  database.close();
  process.exit(0);
}
for (;;) { await watcher.pass(); await new Promise(resolve => setTimeout(resolve, 1)); }
