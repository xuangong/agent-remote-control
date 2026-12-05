import { expect, it } from 'vitest';
import { translator } from '@orchardworks/agent-client';
import { HOST_ACTION_NOTE_CODES, type HostActionNote } from '@orchardworks/agent-remote-protocol';
import { actionNoteWords } from './maintenance-words.js';

const en = translator('en'), zh = translator('zh');
const ended: HostActionNote = { code: 'program_ended', program: 'Google Chrome', count: 5, stopped: 3, forced: 1, gone: 1, refused: 0, survived: 0 };

it('words the history of ending a program from its code and parameters, in English and Chinese', () => {
  expect(actionNoteWords(ended, en)).toBe('“Google Chrome”: 4 of 5 processes ended (1 by force); 1 already gone, 0 refused, 0 still running.');
  expect(actionNoteWords(ended, zh)).toBe('“Google Chrome”：5 个进程中已结束 4 个（其中 1 个被强制结束），1 个已不在，0 个被拒绝，0 个仍在运行。');
  expect(actionNoteWords({ ...ended, count: 1, stopped: 1, forced: 0, gone: 0 }, en)).toBe('“Google Chrome”: 1 of 1 process ended (0 by force); 0 already gone, 0 refused, 0 still running.');
});
it('words each refusal with the program name', () => {
  expect(actionNoteWords({ code: 'program_protected', program: 'WindowServer' }, en)).toBe('Refused to end “WindowServer”: it is part of the system.');
  expect(actionNoteWords({ code: 'program_controller', program: 'Terminal' }, zh)).toBe('拒绝结束“Terminal”：其中有 Controller 或它运行的会话。');
  expect(actionNoteWords({ code: 'program_other_user', program: 'Dock' }, en)).toBe('Refused to end “Dock”: it has processes of another user.');
  expect(actionNoteWords({ code: 'program_not_found' }, en)).toBe('Refused to end a program that was not running any more.');
});
it('has words in both languages for every note code the protocol knows', () => {
  for (const code of HOST_ACTION_NOTE_CODES) for (const t of [en, zh]) expect(actionNoteWords({ code, program: 'X', count: 2 }, t), code).not.toMatch(/^hosts\.maintenance/);
});
