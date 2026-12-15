import { describe, expect, it } from 'vitest';
import { RemoteOperationError } from '../client/transport.js';
import { sessionActivityLabel, sessionNoticeWords } from '../client/session-presentation.js';
import { describe as describeSend } from '../replica/send-state.js';
import { approvalRefusalWords, errorWords, keyedError, storedWords, withMessageKey } from './error-words.js';
import { translator } from './messages.js';

const zh = translator('zh');
const en = translator('en');

describe('words of an error the client made', () => {
  it('uses the catalogue key of a keyed error and its English message without a translator', () => {
    const error = new RemoteOperationError('connection_not_ready', 'Wait for the session to reconnect, then retry.', true, undefined, 'client.error.reconnectRetry');
    expect(errorWords(error, en)).toBe('Wait for the session to reconnect, then retry.');
    expect(errorWords(error, zh)).toBe('等会话重新连上再试。');
  });

  it('fills the params of a keyed error', () => {
    const error = withMessageKey(new Error('Preview request failed (502). Check that preview tunneling is enabled for this Host.'), 'client.error.previewRequestFailed', { status: 502 });
    expect(errorWords(error, zh)).toBe('预览请求失败了（502）。请确认这台 Host 已开启预览隧道。');
  });

  it('finds a stored English message again and leaves what the Relay sent as sent', () => {
    expect(storedWords('Delivery is not confirmed. Check the conversation before sending again.', zh)).toBe('没能确认送达。再发之前先看看对话里有没有。');
    expect(storedWords('Controller said no.', zh)).toBe('Controller said no.');
    expect(errorWords(new Error('Controller said no.'), zh)).toBe('Controller said no.');
  });

  it('makes a keyed error whose message is the English of its key', () => {
    const error = keyedError('client.error.previewRequestFailed', { status: 404 });
    expect(error.message).toBe(en('client.error.previewRequestFailed', { status: 404 }));
    expect(errorWords(error, zh)).toBe(zh('client.error.previewRequestFailed', { status: 404 }));
  });

  it('says the fallback only when there are no words of the error', () => {
    const vectors: readonly [unknown, string][] = [
      [keyedError('client.error.reconnectRetry'), zh('client.error.reconnectRetry')],
      [new Error('Controller said no.'), 'Controller said no.'],
      [{ name: 'QuotaExceededError', message: 'Storage full' }, 'Storage full'],
      ['Controller said no.', zh('client.error.reconnectRetry')],
      [new Error(''), zh('client.error.reconnectRetry')],
      [new Error('   '), zh('client.error.reconnectRetry')],
      [undefined, zh('client.error.reconnectRetry')],
      [{ code: 'busy' }, zh('client.error.reconnectRetry')],
    ];
    for (const [error, words] of vectors) expect(errorWords(error, zh, 'client.error.reconnectRetry')).toBe(words);
    expect(errorWords(undefined, zh)).toBe('');
  });
});

describe('session words in Chinese', () => {
  it('says a notice, an activity label and a send state in the locale', () => {
    expect(sessionNoticeWords({ kind: 'host_offline', hostName: 'Mac mini' }, zh)).toBe('Mac mini 离线了，等它回来才能发消息。');
    expect(sessionNoticeWords({ kind: 'agent_unavailable', message: 'The agent is not available on Mac mini.' }, zh)).toBe('Mac mini 上的 Agent 暂时用不了。');
    expect(sessionNoticeWords({ kind: 'failed', message: 'boom' }, zh)).toBe('boom');
    const facts = { session: { activity: 'running', connection: 'ready', control: undefined, operations: { send_message: { allowed: true } } } } as unknown as Parameters<typeof sessionActivityLabel>[0];
    expect(sessionActivityLabel(facts, false, zh)).toBe('在忙');
    expect(describeSend('sending', undefined, zh).label).toBe('正在发送…');
  });
});

describe('words of a refused choice for a chain', () => {
  it.each([
    ['chain_unknown', 'No chain to allow for yet. Nothing changed; you can choose again.', '这一轮还没有协作链可供允许。没有生效，可以重新选择。'],
    ['chain_approval_limit', 'This chain already has the most standing allowances. Nothing changed; you can choose again.', '这条协作链的长期允许已经到上限。没有生效，可以重新选择。'],
  ])('says why and that nothing happened for %s, in both languages', (code, english, chinese) => {
    const error = new RemoteOperationError(code, 'English from the Controller', false);
    expect(approvalRefusalWords(error, en)).toBe(english);
    expect(approvalRefusalWords(error, zh)).toBe(chinese);
  });
  it('gives the Relay\'s own reason when the Relay refused the choice, and that nothing happened, in both languages', () => {
    const error = new RemoteOperationError('chain_approval_relay_refused', 'Invalid chains.', false);
    expect(approvalRefusalWords(error, en)).toBe('The Relay refused the choice: Invalid chains. Nothing changed; you can choose again.');
    expect(approvalRefusalWords(error, zh)).toBe('中继拒绝了这个选择：Invalid chains. 没有生效，可以重新选择。');
    expect(approvalRefusalWords(new RemoteOperationError('chain_approval_unreachable', 'x', false), zh)).toBe('中继没有回应，这个选择没有记下。没有生效，可以重新选择。');
  });
  it('is nothing for any other error, so those keep their own words', () => {
    expect(approvalRefusalWords(new RemoteOperationError('operation_rejected', 'x', false), en)).toBeUndefined();
    expect(approvalRefusalWords(new Error('plain'), en)).toBeUndefined();
    expect(approvalRefusalWords(undefined, en)).toBeUndefined();
  });
});
