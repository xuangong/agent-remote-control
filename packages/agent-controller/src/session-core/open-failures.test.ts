import { describe, expect, it } from 'vitest';
import { AgentRuntimeError } from '@orchardworks/agent-provider-sdk';
import { createOpenFailures, unreachableCode } from './open-failures.js';

const session = { providerId: 'claude', nativeSessionId: 'main' };

describe('open failures (O1 to O3)', () => {
  it('remembers the code of a failed open and forgets it when an open works', () => {
    const failures = createOpenFailures();
    failures.failed(session, new AgentRuntimeError('native_unresponsive', 'x'));
    expect(failures.codeOf(session)).toBe('native_unresponsive');
    failures.opened(session);
    expect(failures.codeOf(session)).toBeUndefined();
  });

  it('keeps the last outcome: a later failure replaces the code and one that is only contention clears it', () => {
    const failures = createOpenFailures();
    failures.failed(session, new AgentRuntimeError('native_unresponsive', 'x'));
    failures.failed(session, new AgentRuntimeError('native_resume_timeout', 'x'));
    expect(failures.codeOf(session)).toBe('native_resume_timeout');
    failures.failed(session, new AgentRuntimeError('native_session_unavailable', 'x'));
    expect(failures.codeOf(session)).toBe('native_session_unavailable');
  });

  it.each(['native_session_owned', 'native_owner_busy', 'native_owner_changed', 'session_in_use', 'host_closed'])('does not take %s for a failure to reach the session', code => {
    const failures = createOpenFailures();
    failures.failed(session, new AgentRuntimeError('native_exited', 'x'));
    failures.failed(session, new AgentRuntimeError(code as never, 'x'));
    expect(failures.codeOf(session)).toBeUndefined();
  });

  it('tells sessions apart and never carries text', () => {
    const failures = createOpenFailures();
    failures.failed(session, new AgentRuntimeError('native_exited', 'secret path /Users/x'));
    expect(failures.codeOf({ providerId: 'claude', nativeSessionId: 'other' })).toBeUndefined();
    expect(failures.codeOf({ providerId: 'codex', nativeSessionId: 'main' })).toBeUndefined();
    expect(unreachableCode(new Error('spawn ENOENT /secret'))).toBe('session_attach_failed');
  });
});
