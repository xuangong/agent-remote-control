import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { followClaudeTranscript } from './transcript-follow.js';
import { openTranscriptFile } from './transcript-file.js';
import { SESSION, TranscriptBuilder } from './test-utils/transcript-lines.js';

/**
 * What the transcript watcher holds for the sessions it follows (`ARC_FOLLOW_MEMORY=1`, run with `--expose-gc` through
 * `NODE_OPTIONS`): 50 synthetic transcripts in the temp directory grow by about 2 MB each a round, and each round follows every one
 * in turn, as the watcher does, keeping only the cursors between calls. After each round the heap is collected and measured; the
 * increase over the baseline before the first follow is what the cursors hold, and the largest heap seen inside a round is the
 * transient of one follow call. The files are removed at the end.
 */
const SESSIONS = 50, ROUNDS = 5, ROUND_KB = 2048;

function turn(builder: TranscriptBuilder, n: number, outputKilobytes: number): void {
  builder.prompt(`Please look into module ${n} and report what the build prints.`);
  builder.assistant(`msg-${n}-a`, [{ type: 'text', text: `I will run the build for module ${n} and read what it prints.` }]);
  builder.assistant(`msg-${n}-b`, [{ type: 'tool_use', id: `toolu-${n}`, name: 'Bash', input: { command: `pnpm --filter module-${n} build` } }]);
  builder.result(`toolu-${n}`, Array.from({ length: Math.ceil(outputKilobytes * 1024 / 72) }, (_, at) => `src/module-${n % 97}/part-${at % 211}.ts:${at}: const total${at} = compute(${n}, ${at});`).join('\n'));
  builder.assistant(`msg-${n}-c`, [{ type: 'text', text: `The build of module ${n} finished without a failure.` }]);
}

const gc = (globalThis as { gc?: () => void }).gc;
const heap = () => { gc?.(); gc?.(); return process.memoryUsage().heapUsed; };
const MiB = 1024 * 1024;

describe.skipIf(process.env.ARC_FOLLOW_MEMORY !== '1')('what following many growing transcripts holds', () => {
  it(`holds a bounded cursor per session and one call's bytes at a time, for ${SESSIONS} sessions`, async () => {
    expect(gc, 'run with NODE_OPTIONS=--expose-gc').toBeDefined();
    const directory = await mkdtemp(join(tmpdir(), 'arc-follow-memory-'));
    try {
      const paths = Array.from({ length: SESSIONS }, (_, at) => join(directory, `${at}.jsonl`));
      const builders = paths.map(() => new TranscriptBuilder());
      await Promise.all(paths.map(path => writeFile(path, '')));
      const cursors = new Array<string | undefined>(SESSIONS);
      const baseline = heap();
      const rssBaseline = process.memoryUsage().rss;
      let transientPeak = 0, rssPeak = 0, cursorBytes = 0;
      for (let round = 0; round < ROUNDS; round++) {
        for (let at = 0; at < SESSIONS; at++) {
          const builder = builders[at]!;
          builder.lines.length = 0;
          for (let n = 0; n < 8; n++) turn(builder, round * 100 + n, ROUND_KB / 8);
          await appendFile(paths[at]!, builder.lines.join('\n') + '\n');
        }
        for (let at = 0; at < SESSIONS && process.env.ARC_FOLLOW_SKIP !== '1'; at++) {
          for (;;) {
            const before = heap();
            const file = await openTranscriptFile(paths[at]!);
            try {
              const read = await followClaudeTranscript(file, SESSION, { ...(cursors[at] ? { cursor: cursors[at] } : { fromStart: true as const }) });
              transientPeak = Math.max(transientPeak, process.memoryUsage().heapUsed - before);
              rssPeak = Math.max(rssPeak, process.memoryUsage().rss - rssBaseline);
              cursors[at] = read.cursor;
              if (!read.more) break;
            } finally { await file.close(); }
          }
        }
        cursorBytes = cursors.reduce((sum, cursor) => sum + (cursor?.length ?? 0), 0);
        const held = heap() - baseline;
        process.stderr.write(`round ${round + 1}: each transcript ${((round + 1) * ROUND_KB / 1024).toFixed(0)} MB; held after the round ${(held / MiB).toFixed(2)} MiB `
          + `(${(held / SESSIONS / 1024).toFixed(1)} KiB a session; cursors ${(cursorBytes / 1024).toFixed(0)} KiB); largest heap one call allocates ${(transientPeak / MiB).toFixed(1)} MiB; RSS over baseline ${(rssPeak / MiB).toFixed(0)} MiB\n`);
      }
      expect(cursorBytes / SESSIONS).toBeLessThan(32 * 1024);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 600_000);
});
