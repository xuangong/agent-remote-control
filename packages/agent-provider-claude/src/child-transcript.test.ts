import { mkdtemp, mkdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CHILD_IN_FLIGHT_MS, CHILD_RECENT_WRITE_MS, childTranscriptStatus, lastEntryKind, metaFacts, promptTitle } from './child-transcript.js';
import { readChildTranscripts } from './child-transcript-reader.js';

describe('childTranscriptStatus', () => {
  const now = 1_000_000_000;
  it.each([
    ['a finished meta record', { finished: true, modifiedAt: now, last: 'in_flight' }, 'closed'],
    ['a final answer as the last entry', { modifiedAt: now - 1_000, last: 'answer' }, 'closed'],
    ['a transcript written just now', { modifiedAt: now - 1_000, last: 'other' }, 'running'],
    ['a transcript written just now without a readable last entry', { modifiedAt: now - 1_000 }, 'running'],
    ['a tool call in flight for a while', { modifiedAt: now - CHILD_IN_FLIGHT_MS + 1, last: 'in_flight' }, 'running'],
    ['a tool call in flight for longer than any call takes', { modifiedAt: now - CHILD_IN_FLIGHT_MS, last: 'in_flight' }, 'closed'],
    ['a silent transcript whose last entry is not in flight', { modifiedAt: now - CHILD_RECENT_WRITE_MS, last: 'other' }, 'closed'],
  ] as const)('%s', (_name, facts, expected) => {
    expect(childTranscriptStatus(facts, now)).toBe(expected);
  });
});

describe('transcript entries', () => {
  it('reads tool calls, their results and model requests as in flight, and a final reply as the answer', () => {
    expect(lastEntryKind({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't' }], stop_reason: 'tool_use' } })).toBe('in_flight');
    expect(lastEntryKind({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't' }] } })).toBe('in_flight');
    expect(lastEntryKind({ type: 'api-request' })).toBe('in_flight');
    expect(lastEntryKind({ type: 'assistant', message: { content: [{ type: 'text', text: 'partial' }], stop_reason: null } })).toBe('in_flight');
    expect(lastEntryKind({ type: 'assistant', message: { content: [{ type: 'text', text: 'Done.' }], stop_reason: 'end_turn' } })).toBe('answer');
    expect(lastEntryKind({ type: 'user', message: { content: 'Prompt' } })).toBe('other');
    expect(lastEntryKind(undefined)).toBe('other');
  });
  it('reads the meta record and the first prompt', () => {
    expect(metaFacts({ description: 'Review', spawnDepth: 1, finished: true })).toEqual({ title: 'Review', nested: false, finished: true });
    expect(metaFacts({ description: 'Inner', spawnDepth: 2, parentAgentId: 'a' })).toEqual({ title: 'Inner', nested: true });
    expect(metaFacts(undefined)).toEqual({ nested: false });
    expect(promptTitle({ type: 'user', message: { content: [{ type: 'text', text: 'Fix the list' }] } })).toBe('Fix the list');
  });
});

describe('readChildTranscripts', () => {
  it('reads each subagent\'s meta record, last write and last entry without its conversation', async () => {
    const home = await mkdtemp(join(tmpdir(), 'claude-children-'));
    try {
      const session = '43f1dca1-ea0d-46f3-a1c6-83d3d635cd3c';
      const project = join(home, 'projects', 'project');
      const subagents = join(project, session, 'subagents');
      await mkdir(subagents, { recursive: true });
      await writeFile(join(project, `${session}.jsonl`), '');
      const line = (entry: unknown) => `${JSON.stringify(entry)}\n`;
      await writeFile(join(subagents, 'agent-a1.jsonl'), line({ type: 'user', message: { content: 'First prompt' } })
        + line({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't', input: { text: 'x'.repeat(100_000) } }] } }));
      await writeFile(join(subagents, 'agent-a1.meta.json'), JSON.stringify({ description: 'Background review', spawnDepth: 1, requestShape: 'background' }));
      await writeFile(join(subagents, 'agent-a2.jsonl'), line({ type: 'user', message: { content: 'Untitled task' } })
        + line({ type: 'assistant', message: { content: [{ type: 'text', text: 'Done' }], stop_reason: 'end_turn' } }));
      await writeFile(join(subagents, 'agent-a2.meta.json'), JSON.stringify({ spawnDepth: 1, finished: true }));
      await utimes(join(subagents, 'agent-a2.jsonl'), 1_700_000_000, 1_700_000_000);
      const facts = await readChildTranscripts(session, { CLAUDE_CONFIG_DIR: home });
      expect(facts.sort((a, b) => a.id.localeCompare(b.id))).toEqual([
        { id: 'a1', title: 'Background review', nested: false, modifiedAt: expect.any(Number), last: 'in_flight' },
        { id: 'a2', title: 'Untitled task', nested: false, finished: true, modifiedAt: 1_700_000_000_000, last: 'answer' },
      ]);
      expect(await readChildTranscripts(session, { CLAUDE_CONFIG_DIR: home }, ['a2'])).toHaveLength(1);
    } finally { await rm(home, { recursive: true, force: true }); }
  });
});
