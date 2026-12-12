import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import type { ProviderObservation } from '@orchardworks/agent-provider-sdk';
import { followClaudeTranscript } from './transcript-follow.js';
import { growingFile, rereadTranscript, SESSION, withoutTime } from './test-utils/transcript-lines.js';

/**
 * Local checks of the transcript follow against real transcripts, which only this machine has: `ARC_FOLLOW_SAMPLES` names transcript files
 * (a colon-separated list, each without a compaction), each is rewritten under the test session's id and followed in uneven chunks.
 * Only counts and the verdict are reported; the content of a transcript is never printed.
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
    // A reset is the answer to a branch switch: what is given between resets is then not the reread's whole, but each given item is one the reread holds unless its row left the conversation.
    if (resets === 0) expect(same).toBe(true);
    else expect(found).toBeGreaterThan(followed.length * 0.9);
  }, 600_000);
});
