import { describe, expect, it } from 'vitest';
import { BotMove, BOT_MOVES_KEPT, isMoveStatus, MOVE_REFUSALS, MOVE_REFUSAL_WORDS, moveCheckpointText, moveOpeningText, moveRefusal } from './index.js';
import { MOVE_REFUSAL_VECTORS } from './testing.js';
import { Value } from '@sinclair/typebox/value';

describe('moveRefusal', () => {
  it.each(MOVE_REFUSAL_VECTORS.map(row => [row.name, row] as const))('%s', (_name, row) => {
    expect(moveRefusal(row.facts)).toBe(row.refusal);
  });

  it('has a row and English words for every refusal', () => {
    for (const refusal of MOVE_REFUSALS) {
      expect(MOVE_REFUSAL_VECTORS.some(row => row.refusal === refusal), refusal).toBe(true);
      expect(MOVE_REFUSAL_WORDS[refusal]).toMatch(/\.$/);
    }
  });
});

describe('the move records', () => {
  const place = (hostId: string) => ({ hostId, providerId: 'claude', nativeSessionId: `${hostId}-session` });
  it('keeps a move with from, to, when and who', () => {
    expect(Value.Check(BotMove, { at: 1, from: place('mac'), to: place('linux'), by: 'person' })).toBe(true);
    expect(Value.Check(BotMove, { at: 1, from: place('mac'), to: place('linux'), by: 'robot' })).toBe(false);
  });
  it('reads a status with at most the kept moves', () => {
    const move = { at: 1, from: place('mac'), to: place('linux'), by: 'bot' as const };
    expect(isMoveStatus({ botId: 'b_1', current: { hostId: 'mac', providerId: 'claude' }, moves: Array.from({ length: BOT_MOVES_KEPT }, () => move) })).toBe(true);
    expect(isMoveStatus({ botId: 'b_1', current: { hostId: 'mac', providerId: 'claude' }, moves: Array.from({ length: BOT_MOVES_KEPT + 1 }, () => move) })).toBe(false);
    expect(isMoveStatus({ botId: 'b_1', current: { hostId: 'mac', providerId: 'claude' }, moves: [], move: { phase: 'checkpoint', target: { hostId: 'linux', providerId: 'codex', cwd: '/repo' }, by: 'person', startedAt: 1, updatedAt: 1, deadline: 2 } })).toBe(true);
  });
});

describe('what the bot reads', () => {
  it('asks for the checkpoint and names the tool that reports it', () => {
    const text = moveCheckpointText({ target: 'Linux box', provider: 'Codex', by: 'person' });
    expect(text.split('\n')[0]).toBe('[Move · checkpoint · the person moves you to Linux box with Codex]');
    expect(text).toContain('report_move_readiness');
    expect(text).toContain('sub-sessions running');
  });
  it('opens the new session with the handoff note, the board, the gist and how to read more', () => {
    const text = moveOpeningText({ name: 'Atlas', from: { host: 'Mac', provider: 'Claude Code' }, to: { host: 'Linux', provider: 'Codex' }, at: '2026-12-07T10:00:00.000Z',
      handoff: 'Finish the parser.', branch: 'feat/parser', board: [{ key: 3, title: 'Parser', status: 'working' }], gist: [{ role: 'person', text: 'Please finish the parser.' }, { role: 'bot', text: 'On it.' }] });
    expect(text.split('\n')[0]).toBe('[Move · you moved here · Atlas from Mac (Claude Code) to Linux (Codex) at 2026-12-07T10:00:00.000Z]');
    for (const part of ['Finish the parser.', 'feat/parser', '- 3. Parser (working)', '- Person: Please finish the parser.', '- You: On it.', 'read_predecessor']) expect(text).toContain(part);
  });
});
