import { describe, expect, it } from 'vitest';
import { LocaleContext } from '@orchardworks/agent-client-web/react';
import { translator } from '@orchardworks/agent-client';
import { HostUninstallationsContext, NO_UNINSTALLATIONS } from './host-uninstallations.js';
import { render } from '../test/setup.js';
import { DirectoryError } from './directory-client.js';
import { SessionConnectionNotice, sessionConnectionFailure } from './SessionConnectionNotice.js';

it('shows an attach deadline as unconfirmed waiting with optional diagnostic details', async () => {
  const notice = sessionConnectionFailure(new DirectoryError('Relay timeout', 'session_attach_timeout', 504, 'request-1'), true);
  const container = await render(<SessionConnectionNotice notice={notice} />);
  expect(container.querySelector('[role="status"]')?.textContent).toContain('may still be opening');
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.textContent).toContain('Retrying automatically');
  expect(container.querySelector('details')?.open).toBe(false);
  expect(container.querySelector('details')?.textContent).toContain('session_attach_timeout');
  expect(container.querySelector('details')?.textContent).toContain('request-1');
  expect(container.querySelector('details')?.textContent).toContain('504');
});

it('keeps confirmed native failures distinct from waiting, including during automatic retry', async () => {
  const notice = sessionConnectionFailure(new DirectoryError('History deadline', 'native_history_timeout', 503), true);
  const container = await render(<SessionConnectionNotice notice={notice} />);
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('reading session history');
  expect(container.textContent).not.toContain('may still be opening');
});

it('explains legacy Host timeouts in the context of opening an existing session', () => {
  expect(sessionConnectionFailure(new DirectoryError('outcome unknown', 'host_timeout', 504), false))
    .toMatchObject({ tone: 'status', message: expect.stringContaining('reopen the same session') });
});

it('offers daemon recovery only for a classified native file limit', async () => {
  const notice = sessionConnectionFailure(new DirectoryError('file limit', 'native_file_limit', 503), false);
  const container = await render(<SessionConnectionNotice notice={notice} />);
  expect(container.textContent).toContain('file descriptor');
  expect(container.textContent).toContain('Copy restart command');
});

it('names the computer a failed open was on, as the page names it, in both languages', async () => {
  const failure = Object.assign(new DirectoryError('Something new broke.', 'something_new', 503, 'req-1'), { hostId: 'mac' });
  const notice = sessionConnectionFailure(failure, false);
  const places = { ...NO_UNINSTALLATIONS, hostPlace: (id: string) => id === 'mac' ? { label: 'Mac mini', online: true } : undefined };
  for (const [locale, words] of [['en', 'This happened on Mac mini.'], ['zh', '问题出在 Mac mini 上。']] as const) {
    const container = await render(<LocaleContext.Provider value={locale}><HostUninstallationsContext.Provider value={places}><SessionConnectionNotice notice={notice} /></HostUninstallationsContext.Provider></LocaleContext.Provider>);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(words);
  }
  const unknown = await render(<SessionConnectionNotice notice={notice} />);
  expect(unknown.querySelector('[role="alert"]')?.textContent).not.toContain('happened on');
});

const CODES = ['native_unresponsive', 'native_sandbox_unavailable', 'native_session_owned', 'native_owner_changed', 'native_stop_unconfirmed', 'resume_rejected', 'session_attach_failed', 'session_extensions_mismatch', 'provider_unavailable'];

describe('what a failed open says, by its code', () => {
  const places = { ...NO_UNINSTALLATIONS, hostPlace: (id: string) => id === 'mac' ? { label: 'Mac mini', online: true, providers: { claude: 'Claude' } } : undefined };
  const failure = (code: string, english = 'The Controller said this in English.') => Object.assign(new DirectoryError(english, code, 503, 'req-1'), { hostId: 'mac', providerId: 'claude' });
  const alertOf = async (error: DirectoryError, locale: 'en' | 'zh') => (await render(<LocaleContext.Provider value={locale}><HostUninstallationsContext.Provider value={places}>
    <SessionConnectionNotice notice={sessionConnectionFailure(error, false, translator(locale))} /></HostUninstallationsContext.Provider></LocaleContext.Provider>)).querySelector('[role="alert"]')!.textContent!;

  it.each(CODES)('words %s in the reader\'s language, naming the agent and the computer, and never sends the person to a log', async code => {
    const zh = await alertOf(failure(code), 'zh');
    expect(zh).toMatch(/[\u4e00-\u9fff]/);
    expect(zh).toContain('Mac mini');
    if (code !== 'native_owner_changed') expect(zh).toContain('Claude');
    expect(zh).not.toContain('The Controller said');
    const en = await alertOf(failure(code), 'en');
    expect(en).toContain('Mac mini');
    if (code !== 'native_owner_changed') expect(en).toContain('Claude');
    expect(en).not.toContain('The Controller said');
    for (const text of [en, zh]) expect(text).not.toMatch(/Controller log|Controller 日志/);
  });

  it('says what happened and what to do, in Chinese and in English, for a CLI that stopped answering', async () => {
    expect(await alertOf(failure('native_unresponsive'), 'zh')).toBe('Mac mini 上的 Claude 没有响应。可以重试；如果一直这样，在电脑页面里处理（重启 Controller 或结束卡住的进程）。');
    expect(await alertOf(failure('native_unresponsive'), 'en')).toBe("Claude on Mac mini stopped answering. Try again; if it keeps happening, handle it on the computer's page (restart its Controller or end the stuck process).");
  });

  it('names the missing sandbox tools and both ways out, in Chinese and in English', async () => {
    expect(await alertOf(failure('native_sandbox_unavailable'), 'en')).toBe("Mac mini requires a sandbox for this session's permission mode, and Claude cannot start one there: the sandbox tools bubblewrap and socat are not installed. Install them on Mac mini, or allow the session's folder to run in YOLO mode, which needs no sandbox; then reopen the session.");
    expect(await alertOf(failure('native_sandbox_unavailable'), 'zh')).toBe('Mac mini 要求这个会话的权限模式在沙箱中运行，但 Claude 无法在那里启动沙箱：沙箱工具 bubblewrap 和 socat 没有安装。请在 Mac mini 上安装它们，或允许这个会话的文件夹以 YOLO 模式运行（不需要沙箱），然后重新打开会话。');
  });

  it('keeps the Controller\'s own message for a code this page does not know, with the computer named', async () => {
    expect(await alertOf(failure('something_new', 'Something new broke.'), 'en')).toBe('Something new broke. This happened on Mac mini.');
  });

  it('words a failure with no known computer or agent in general terms', async () => {
    const bare = Object.assign(new DirectoryError('x', 'native_unresponsive', 503), {});
    const text = (await render(<SessionConnectionNotice notice={sessionConnectionFailure(bare, false)} />)).querySelector('[role="alert"]')!.textContent!;
    expect(text).toContain('stopped answering');
    expect(text).not.toContain('undefined');
  });
});

it('says a reconnecting Host is back in a moment, as waiting and not as a failure, in English and Chinese', () => {
  const error = new DirectoryError('The Host is reconnecting.', 'host_reconnecting', 503);
  expect(sessionConnectionFailure(error, false)).toMatchObject({ tone: 'status', message: expect.stringContaining('The Host is reconnecting. Try again in a moment.') });
  expect(sessionConnectionFailure(error, false, translator('zh'))).toMatchObject({ tone: 'status', message: expect.stringContaining('Host 正在重新连接，请稍后再试。') });
});
