import {SESSION_CAPACITY_CLOSE_CODE, SESSION_OWNED_CLOSE_CODE} from '../session-channel-wire.js';
import type {NativeRefusal, NativeSessionOwner} from '../session-control.js';
/** Public attach failures use fixed copy rather than arbitrary native error text. */
const sessionErrors: Readonly<Record<string, string>> = {
  native_file_limit: 'The shared Codex daemon reached its file descriptor limit. Review active work before restarting it on the Host computer.',
  native_runtime_unavailable: 'The native runtime connection is unavailable. Check the native daemon and the Controller socket configuration, then reopen the session.',
  native_session_unavailable: 'The native runtime could not find this session. Check the Controller log and whether the session is available in the native client.',
  native_resume_timeout: 'The native runtime did not finish resuming the session before its deadline. Check the Controller log, then reopen the session.',
  native_history_timeout: 'The native runtime did not finish reading session history before its deadline. Check the Controller log, then reopen the session.',
  native_request_timeout: 'The native runtime did not answer a request before its deadline. Check the Controller log and try again.',
  native_usage_limited: 'The native CLI reached its usage limit. Reopen the session once the limit resets.',
  native_auth_missing: 'The native CLI is not signed in on the Host computer. Sign in there, then reopen the session.',
  native_exited: 'The native CLI stopped while it worked on the session. Check the Controller log, then reopen the session.',
  native_unresponsive: 'The native CLI stopped answering. Check the Controller log, then reopen the session.',
  native_sandbox_unavailable: 'This computer requires a sandbox for this session\'s permission mode, and its sandbox tools (bubblewrap and socat) are not installed. Install them on that computer, or allow the session\'s folder to run in YOLO mode, which needs no sandbox; then reopen the session.',
  native_session_owned: 'This session is controlled by another native client. Take control to interrupt it and resume here.',
  native_session_released: 'This session was handed to the native CLI. Take control to reopen it here.',
  native_owner_changed: 'Native ownership changed. Refresh the session before taking control again.',
  native_owner_busy: 'Native ownership is changing. Wait briefly, then check the session.',
  native_handoff_unknown: 'Native release was not confirmed. No new writer was started. Check the Controller log before retrying.',
  session_in_use: 'This session is in use by another native client. Close that client, then reopen the session.',
  local_execution_policy: 'The Controller workspace policy does not allow this session. Check its local workspace settings.',
  workspace_missing: 'The working directory of this session no longer exists on its computer, so it cannot be resumed there.',
  session_unavailable: 'The native session is unavailable. Refresh the session list and check whether it is still available in the native client.',
  session_attach_failed: 'The Host could not open the native session. Check the Controller log and reopen it from the session list.',
  process_spawn_failed: 'The native CLI process could not be started on the Host computer. Check that it is installed and signed in, then reopen the session.',
  resume_rejected: 'The native CLI refused to resume this session. Check the Controller log, then reopen the session.',
  release_timeout: 'The earlier runtime of this session did not finish closing in time. Wait a moment, then reopen the session.',
  close_timeout: 'The old runtime of this session did not stop in time. Wait a moment, then reopen the session.',
  relay_register_failed: 'The Host opened the session but could not register it with the Relay. Reopen the session.',
  open_hung: 'Opening the session did not finish in time. The Controller recorded what it was still waiting for; check the recent problems of this computer.',
  send_hung: 'Sending to the session did not finish in time. The Controller recorded what it was still waiting for; check the recent problems of this computer.',
  send_failed: 'The message could not be sent to the session. Check the recent problems of this computer.',
  reported: 'This problem was reported from the page. The record holds the request and the state of the session at that time.',
  interaction_stale: 'An answer to a request that waits for the person was refused as no longer pending. The record holds which requests the page and the session each held.',
  session_binding_conflict: 'The session binding conflicts with an existing binding. Refresh the session list and reopen the session.',
  parent_binding_missing: 'Open the parent session before opening this child session.',
  child_attachment_unavailable: 'This provider does not support opening native child sessions.',
  host_closed: 'The Controller stopped while opening the session. Reconnect it, then reopen the session.',
  invalid_provider: 'The selected provider is unavailable on this Host. Refresh the Host and provider list.',
  workspace_unavailable: 'The session workspace is unavailable to the Controller. Check its local workspace settings.',
};

/** The same words in Chinese, for the codes a person can meet; a code without an entry shows its English words. */
const sessionErrorsZh: Readonly<Record<string, string>> = {
  native_unresponsive: '本机上的命令行不再响应。请查看 Controller 日志，然后重新打开会话。',
  native_sandbox_unavailable: '这台电脑要求这个会话的权限模式在沙箱中运行，但沙箱工具（bubblewrap 和 socat）没有安装。请在那台电脑上安装它们，或允许这个会话的文件夹以 YOLO 模式运行（不需要沙箱），然后重新打开会话。',
  native_owner_busy: '会话的控制权正在切换。请稍等片刻再查看会话。',
  native_session_owned: '这个会话正由另一个原生客户端控制。接管后才能在这里继续。',
  native_exited: '处理会话时命令行已退出。请查看 Controller 日志，然后重新打开会话。',
  native_resume_timeout: '原生运行时没有在期限内恢复会话。请查看 Controller 日志，然后重新打开会话。',
  session_in_use: '这个会话正被另一个原生客户端使用。请先关闭它，再重新打开会话。',
  session_attach_failed: '主机无法打开这个会话。请查看 Controller 日志，并从会话列表重新打开。',
  process_spawn_failed: '无法在主机上启动命令行进程。请确认它已安装并已登录，然后重新打开会话。',
  resume_rejected: '命令行拒绝恢复这个会话。请查看 Controller 日志，然后重新打开会话。',
  release_timeout: '这个会话之前的运行时没有及时关闭。请稍等片刻，然后重新打开会话。',
  close_timeout: '这个会话的旧运行时没有及时停止。请稍等片刻，然后重新打开会话。',
  relay_register_failed: '主机已打开会话，但无法向中继注册。请重新打开会话。',
  host_closed: '打开会话时 Controller 停止了。请重新连接，然后重新打开会话。',
  open_hung: '打开会话没有及时完成。Controller 已记录它仍在等待的内容，请查看这台电脑的近期问题。',
  send_hung: '向会话发送没有及时完成。Controller 已记录它仍在等待的内容，请查看这台电脑的近期问题。',
  send_failed: '消息无法发送到会话。请查看这台电脑的近期问题。',
  reported: '这个问题已从页面报告。记录中有当时的请求和会话状态。',
  interaction_stale: '对等待回复的请求所作的回答被当作已失效而拒绝。记录中有页面和会话各自当时持有的请求。',
};

/** The person-readable words of a session failure code in both languages; undefined for a code this build does not know. */
export function sessionErrorWords(code: string): { en: string; zh: string } | undefined {
  if (!Object.hasOwn(sessionErrors, code)) return undefined;
  return { en: sessionErrors[code]!, zh: sessionErrorsZh[code] ?? sessionErrors[code]! };
}

/** The fixed words of a session in use, by the reason the CLI gave. */
const inUseErrors: Readonly<Record<NativeRefusal['reason'], string>> = {
  writer_elsewhere: 'Another process is the active writer of this session, and its CLI lets one process write at a time. The conversation stays readable here; retry once that process has finished.',
  turn_running: 'The CLI is running a turn of this session and takes no other client meanwhile. Retry once the turn has ended.',
};

/** The CLI's own reason for refusing a session in use, and when to try again, when the Host gives valid ones. */
export function nativeRefusalOf(value: unknown): NativeRefusal | undefined {
  const candidate = value as { reason?: unknown; retryAfterMs?: unknown } | undefined;
  if (candidate?.reason !== 'writer_elsewhere' && candidate?.reason !== 'turn_running') return undefined;
  const wait = candidate.retryAfterMs;
  return { reason: candidate.reason, ...(Number.isSafeInteger(wait) && (wait as number) >= 0 ? { retryAfterMs: wait as number } : {}) };
}

export function sessionAttachFailure(body: string): { code: string; error: string; nativeOwner?: NativeSessionOwner; nativeRefusal?: NativeRefusal; resetsAt?: number } {
  let code: unknown, owner: unknown, value: unknown;
  try { value = JSON.parse(body); code = (value as { code?: unknown } | null)?.code; owner = (value as { nativeOwner?: unknown } | null)?.nativeOwner; } catch { /* Older Hosts may return a non-JSON failure. */ }
  const candidate = owner as Partial<NativeSessionOwner> | undefined;
  const nativeOwner = candidate && (candidate.kind === 'native_cli' || candidate.kind === 'controller') && typeof candidate.generation === 'string' && /^[a-f\d-]{36}$/i.test(candidate.generation)
    ? {kind: candidate.kind, generation: candidate.generation} : undefined;
  const nativeRefusal = code === 'session_in_use' ? nativeRefusalOf(value) : undefined;
  if (nativeRefusal) return { code: 'session_in_use', error: inUseErrors[nativeRefusal.reason], nativeRefusal };
  // A usage limit keeps the time it resets, when the Host gives a valid one (gap 3).
  const resetsAt = (value as { resetsAt?: unknown } | null)?.resetsAt;
  const reset = code === 'native_usage_limited' && Number.isSafeInteger(resetsAt) && (resetsAt as number) >= 0 ? { resetsAt: resetsAt as number } : {};
  if (typeof code === 'string' && Object.hasOwn(sessionErrors, code)) return { code, error: sessionErrors[code]!, ...(['native_session_owned','native_session_released','native_owner_changed'].includes(code) && nativeOwner ? {nativeOwner} : {}), ...reset };
  return { code: 'session_attach_failed', error: sessionErrors.session_attach_failed! };
}

/** Missing and inaccessible bindings deliberately share the same response. */
export function unavailableRoute(path: string): { code: string; error: string } {
  return /^\/v1\/sessions\/[^/]+(?:\/|$)/.test(path)
    ? { code: 'session_binding_unavailable', error: 'This session link has no accessible remote binding. Open the session from the Host session list; if it is missing, check your Host access.' }
    : { code: 'route_not_found', error: 'This Remote Host route is unavailable. Refresh the page and check that the client and Relay versions are compatible.' };
}

/**
 * A refused subscription closes with 1008 when retrying cannot help and 1013 when it may, carrying the public reason.
 * Stream capacity has its own code so clients can say why the session waits instead of only reconnecting, and so has a session another native
 * client holds: the person may take control, and the client checks again, since the refusal ends when that client does.
 */
export async function sessionSubscriptionRefusal(response: Response | undefined): Promise<{ code: number; reason: string }> {
  const status = response?.status ?? 404;
  let reason = 'Session subscription is unavailable.', failure: unknown;
  try {
    const body = await response?.json() as { error?: unknown; code?: unknown } | undefined;
    failure = body?.code;
    if (typeof body?.error === 'string' && body.error.trim()) reason = body.error.length > 240 ? `${body.error.slice(0, 237)}...` : body.error;
  } catch { /* Bodyless and non-JSON refusals keep the generic reason. */ }
  if (status === 409 && failure === 'native_session_owned') return { code: SESSION_OWNED_CLOSE_CODE, reason };
  return { code: status === 429 ? SESSION_CAPACITY_CLOSE_CODE : status >= 500 || status === 408 ? 1013 : 1008, reason };
}
