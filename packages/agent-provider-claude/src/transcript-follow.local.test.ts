import { spawn } from 'node:child_process';
import { appendFile, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { ProviderObservation } from '@orchardworks/agent-provider-sdk';
import { followClaudeTranscript } from './transcript-follow.js';
import { growingFile, rereadTranscript, SESSION, TranscriptBuilder, withoutTime } from './test-utils/transcript-lines.js';

/**
 * Local checks of the transcript follow against real transcripts, which only this machine has: `ARC_FOLLOW_SAMPLES` names transcript files
 * (a colon-separated list), each is rewritten under the test session's id and followed in uneven chunks. Only counts and the verdict are
 * reported; the content of a transcript is never printed.
 */
const samples = (process.env.ARC_FOLLOW_SAMPLES ?? '').split(':').filter(Boolean);

describe.skipIf(samples.length === 0)('followClaudeTranscript over real transcripts', () => {
  it.each(samples)('gives what the reread gives for %s', async path => {
    const text = (await readFile(path, 'utf8')).replaceAll(/"sessionId":"[0-9a-f-]{36}"/g, `"sessionId":"${SESSION}"`);
    const bytes = Buffer.from(text);
    const expected = withoutTime(await rereadTranscript(text));
    const grown = growingFile();
    const observations: ProviderObservation[] = [];
    let cursor = (await followClaudeTranscript(grown.file, SESSION)).cursor;
    let resets = 0;
    const reasons: string[] = [];
    for (let end = 0, step = 0; end < bytes.length; step++) {
      end = Math.min(bytes.length, end + [65_537, 1_234_567, 9_999][step % 3]!);
      grown.set(bytes.subarray(0, end));
      for (let more = true; more;) {
        const result = await followClaudeTranscript(grown.file, SESSION, { cursor, maxBytes: 1 << 20 }, undefined, reason => { reasons.push(reason); });
        cursor = result.cursor; observations.push(...result.observations); more = result.more === true;
        if (result.reset) resets++;
      }
    }
    const followed = withoutTime(observations);
    const same = followed.length === expected.length && followed.every((observation, at) => JSON.stringify(observation) === JSON.stringify(expected[at]));
    const reread = new Set(expected.map(observation => JSON.stringify(observation)));
    const found = followed.filter(observation => reread.has(JSON.stringify(observation))).length;
    // eslint-disable-next-line no-console
    console.log(`sample bytes=${bytes.length} reread=${expected.length} followed=${followed.length} resets=${resets} equal=${same} followedInReread=${found} reasons=${[...new Set(reasons)].join(';')}`);
    // A reset is the answer to a branch switch: what is given between resets is then not the reread's whole, but each given item is one the reread holds.
    if (resets === 0) expect(same).toBe(true);
    else expect(found).toBe(followed.length);
  }, 600_000);
});

/**
 * The follow of a transcript that grows to hundreds of MB (`ARC_FOLLOW_MEASURE=1`; `ARC_FOLLOW_ROUNDS` rounds of `ARC_FOLLOW_ROUND_MB` MB, 20 of 25 by
 * default). The transcript is synthetic, written in the temp directory by appends and removed at the end: prompts, thinking, text, tool calls
 * with large outputs. A follower process of its own follows after each round, so its figures are the follow's alone. Needs the build
 * (`pnpm --filter @orchardworks/agent-provider-claude build`).
 */
const rounds = Number(process.env.ARC_FOLLOW_ROUNDS ?? 20), roundMegabytes = Number(process.env.ARC_FOLLOW_ROUND_MB ?? 25);

/** One turn whose tool output is about `outputKilobytes` KB of source-listing-like lines. */
function writeTurn(builder: TranscriptBuilder, n: number, outputKilobytes: number): void {
  builder.prompt(`Please look into module ${n} and report what the build prints.`);
  builder.assistant(`msg-${n}-a`, [{ type: 'thinking', thinking: `The request names module ${n}; the build output is the place to start. `.repeat(6) }, { type: 'text', text: `I will run the build for module ${n} and read what it prints.` }]);
  builder.assistant(`msg-${n}-b`, [{ type: 'tool_use', id: `toolu-${n}`, name: 'Bash', input: { command: `pnpm --filter module-${n} build`, description: `Build module ${n}` } }]);
  const lines = Array.from({ length: Math.ceil(outputKilobytes * 1024 / 72) }, (_, at) => `src/module-${n % 97}/part-${at % 211}.ts:${(at * 7) % 900}: const total${at} = compute(${n}, ${at});`);
  builder.result(`toolu-${n}`, lines.join('\n'));
  builder.assistant(`msg-${n}-c`, [{ type: 'text', text: `The build of module ${n} printed ${lines.length} lines and finished without a failure.` }]);
}

describe.skipIf(process.env.ARC_FOLLOW_MEASURE !== '1')('followClaudeTranscript over a transcript that grows to hundreds of MB', () => {
  it('follows each round of appends in flat memory and time in proportion to the new bytes, and resumes from a saved cursor', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'claude-follow-measure-'));
    const path = join(directory, `${SESSION}.jsonl`);
    const child = fileURLToPath(new URL('./test-utils/follow-measure-child.mjs', import.meta.url));
    const run = (extra: string[] = []) => spawn(process.execPath, [child, path, SESSION, ...extra], { stdio: ['pipe', 'pipe', 'inherit'],
      env: { ...process.env, FOLLOW_MODULE: new URL('../dist/transcript-follow.js', import.meta.url).href, FILE_MODULE: new URL('../dist/transcript-file.js', import.meta.url).href } });
    try {
      await writeFile(path, '');
      const follower = run();
      const answers = createInterface({ input: follower.stdout })[Symbol.asyncIterator]();
      const next = async () => JSON.parse((await answers.next()).value as string);
      await next();
      const builder = new TranscriptBuilder();
      let saved: { round: number; cursor: string; size: number } | undefined;
      const table: string[] = [];
      let previous = 0;
      for (let round = 1; round <= rounds; round++) {
        const target = roundMegabytes * 1048576;
        for (let written = 0, n = round * 10_000; written < target; n++) {
          writeTurn(builder, n, 40 + (n % 7) * 120);
          if (builder.lines.length >= 40) { const text = builder.text(); builder.lines.length = 0; written += Buffer.byteLength(text); await appendFile(path, text); }
        }
        await appendFile(path, builder.text()); builder.lines.length = 0;
        const size = (await stat(path)).size;
        follower.stdin.write(`${JSON.stringify({ round, mark: round > Math.floor(rounds / 2) })}\n`);
        const figures = await next();
        expect(figures.resets).toBe(0);
        if (round === Math.floor(rounds / 2)) saved = { round, cursor: figures.cursor, size };
        const added = (size - previous) / 1048576;
        previous = size;
        table.push(`${String(round).padStart(2)} | ${(size / 1048576).toFixed(0).padStart(4)} MB | +${added.toFixed(1)} MB | ${figures.wallMs.toFixed(0).padStart(6)} ms | ${figures.cpuSeconds.toFixed(2).padStart(6)} s | ${(figures.cpuSeconds / added).toFixed(3)} s/MB | ${figures.peakRssMiB.toFixed(0).padStart(5)} MiB | ${String(figures.observations).padStart(6)} | ${figures.calls} | ${figures.cursorChars}`);
      }
      follower.stdin.write(`${JSON.stringify({ end: true })}\n`);
      const uninterrupted = await next();
      follower.kill();
      const resumed = run([saved!.cursor]);
      const resumedLines = createInterface({ input: resumed.stdout })[Symbol.asyncIterator]();
      const after = JSON.parse((await resumedLines.next()).value as string);
      resumed.kill();
      // eslint-disable-next-line no-console
      console.log(`round | file | appended | wall | cpu | cpu per appended MB | peak RSS | observations | calls | cursor chars\n${table.join('\n')}\n`
        + `resume from round ${saved!.round} (offset ${saved!.size} B): ${after.marked} observations in ${after.calls} calls, wall ${after.wallMs.toFixed(0)} ms, cpu ${after.cpuSeconds.toFixed(2)} s, peak RSS ${after.peakRssMiB.toFixed(0)} MiB, digest equal ${after.digest === uninterrupted.digest} (${uninterrupted.marked} observations in the uninterrupted run)`);
      expect(after.resets).toBe(0);
      expect(after.digest).toBe(uninterrupted.digest);
      expect(after.marked).toBe(uninterrupted.marked);
    } finally { await rm(directory, { recursive: true, force: true }); }
  }, 3_600_000);
});
