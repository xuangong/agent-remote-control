import { describe, expect, it } from 'vitest';
import { translator } from '@orchardworks/agent-client';
import { HOST_ACTION_NOTE_CODES, type HostActionNote } from '@orchardworks/agent-remote-protocol';
import { actionNoteWords } from './maintenance-words.js';

const notes: HostActionNote[] = [
  { code: 'status_read' }, { code: 'restart_unsupervised' }, { code: 'restart_started', supervisor: 'launchd' }, { code: 'restart_back', version: '0.3.30' }, { code: 'restart_back' },
  { code: 'restart_failed' }, { code: 'end_not_owned', pid: 77 }, { code: 'end_not_running' }, { code: 'end_invalid_target' }, { code: 'end_survived', pid: 77 },
  { code: 'end_done', pid: 12, provider: 'claude', session: 'abcd1234', ended: 'terminated' }, { code: 'diagnostics_built', bytes: 20480, shortened: 0 },
  { code: 'diagnostics_built', bytes: 20480, shortened: 2 }, { code: 'diagnostics_failed' },
];

describe('the words of a history note', () => {
  it('covers every note code in both languages with every parameter filled and no placeholder left', () => {
    expect(new Set(notes.map(note => note.code))).toEqual(new Set(HOST_ACTION_NOTE_CODES));
    for (const locale of ['en', 'zh'] as const) for (const note of notes) {
      const words = actionNoteWords(note, translator(locale));
      expect(words, `${locale} ${note.code}`).not.toMatch(/\{|hosts\.maintenance/);
      expect(words.length).toBeGreaterThan(5);
    }
  });
  it('writes the same note in the reader\'s language', () => {
    const done: HostActionNote = { code: 'end_done', pid: 12, provider: 'claude', session: 'abcd1234', ended: 'killed' };
    expect(actionNoteWords(done, translator('en'))).toBe('Ended process 12 of claude session abcd1234 (stopped by force); the session is released.');
    expect(actionNoteWords(done, translator('zh'))).toBe('已结束 claude 会话 abcd1234 的进程 12（强制结束），会话已释放。');
  });
});
