import { expect, it } from 'vitest';
import { translator } from '@orchardworks/agent-client';
import { formatDuration, incidentCodeWords, incidentStageWords, successRateText } from './incident-words.js';

it('says a failure code in the reader\'s language, and in generic words for a code this page does not know', () => {
  const en = translator('en'), zh = translator('zh');
  expect(incidentCodeWords('native_unresponsive', 'en', en)).toBe('The native CLI stopped answering. Check the Controller log, then reopen the session.');
  expect(incidentCodeWords('native_unresponsive', 'zh', zh)).toBe('本机上的命令行不再响应。请查看 Controller 日志，然后重新打开会话。');
  expect(incidentCodeWords('brand_new_code', 'en', en)).toBe('The session request failed.');
  expect(incidentCodeWords('brand_new_code', 'zh', zh)).toBe('会话请求失败了。');
});

it('says where an open stopped, and keeps the name of a stage it does not know', () => {
  expect(incidentStageWords('start', translator('en'))).toBe('Starting');
  expect(incidentStageWords('start', translator('zh'))).toBe('启动会话');
  expect(incidentStageWords('warm_up', translator('en'))).toBe('warm_up');
});

it('formats a duration the way a person reads it', () => {
  expect([12, 999, 1_000, 15_048, 59_999, 125_000].map(formatDuration)).toEqual(['12 ms', '999 ms', '1 s', '15 s', '60 s', '2 min 5 s']);
});

it('rounds a success rate down, so 99.6 per cent never reads as all of them', () => {
  expect([0.73, 0.996, 1, 0].map(successRateText)).toEqual(['73%', '99%', '100%', '0%']);
});
