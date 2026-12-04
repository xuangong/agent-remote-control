import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach, describe, expect, it, vi} from 'vitest';
import type {AgentSession} from '@orchardworks/agent-provider-sdk';
import {createManagedStdioDirectory} from './stdio-directory.js';

afterEach(() => { vi.useRealTimers(); });

/** A runtime whose shutdown either never finishes or finishes at once, and a provider that can end its process. */
async function fixture(options: { terminate?: 'ends the process' | 'fails'; resume?: 'answers' | 'hangs first' } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'arc-stdio-dispose-'));
  const terminated: Array<[string, number]> = []; const diagnostics: string[] = []; const forced: string[] = []; const disposed: AgentSession[] = [];
  let resumes = 0;
  const native = (hangOnDispose: boolean): AgentSession => {
    const session: AgentSession = {
      capabilities: {history:true,sendMessage:true,steer:false,cancel:false,readResource:false,interactions:{question:false,planApproval:false,toolApproval:false}},
      async *observe() { yield {type:'history_boundary'}; },
      async runtimeInfo() { return {providerId:'claude',sessionId:'session',status:'idle',persistence:{providerId:'claude',sessionId:'session',opaque:'{}'}}; },
      async sendMessage() {}, async respondToInteraction() {},
      dispose: () => { disposed.push(session); return hangOnDispose ? new Promise<void>(() => {}) : Promise.resolve(); },
    };
    return session;
  };
  const directory = createManagedStdioDirectory('claude', 'Claude', {
    listSessions: async () => [], createSession: async () => native(true),
    resumeSession: async () => { resumes++; return options.resume === 'hangs first' && resumes === 1 ? new Promise<AgentSession>(() => {}) : native(resumes === 1); },
    async terminateSession(id: string, grace: number) { terminated.push([id, grace]); if (options.terminate === 'fails') throw new Error('process survived SIGKILL'); return 'terminated' as const; },
  }, [], { root, terminateAfterMs: 5000, terminateGraceMs: 2000, onDiagnostic: event => diagnostics.push(event.event) });
  directory.setDisposeForcedHandler?.(id => forced.push(id));
  return { directory, terminated, diagnostics, forced, disposed, get resumes() { return resumes; }, cleanup: () => rm(root, {recursive: true, force: true}) };
}

describe('a runtime whose dispose never finishes', () => {
  it('is ended by force after its deadline, marked gone, and the dispose settles (D1)', async () => {
    const f = await fixture(); vi.useFakeTimers();
    try {
      const session = await f.directory.open('session');
      const disposing = session.dispose();
      await vi.advanceTimersByTimeAsync(4999);
      expect(f.terminated).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      await expect(disposing).resolves.toBeUndefined();
      expect(f.terminated).toEqual([['session', 2000]]);
      expect(f.diagnostics).toContain('native_dispose_forced');
      expect(f.forced).toEqual(['session']);
    } finally { vi.useRealTimers(); await f.cleanup(); }
  });
  it('is held, and the dispose fails, when its process cannot be confirmed gone (D1)', async () => {
    const f = await fixture({ terminate: 'fails' }); vi.useFakeTimers();
    try {
      const session = await f.directory.open('session');
      const disposing = expect(session.dispose()).rejects.toMatchObject({ code: 'native_stop_unconfirmed' });
      await vi.advanceTimersByTimeAsync(5000);
      await disposing;
      expect(f.forced).toEqual([]);
    } finally { vi.useRealTimers(); await f.cleanup(); }
  });
  it('lets the next open start a new runtime at once instead of waiting behind the dead dispose (D2)', async () => {
    const f = await fixture(); vi.useFakeTimers();
    try {
      const first = await f.directory.open('session');
      void first.dispose().catch(() => undefined);
      await vi.advanceTimersByTimeAsync(5000);
      const reopened = f.directory.open('session');
      await vi.advanceTimersByTimeAsync(0);
      const second = await reopened;
      expect(second).not.toBe(first);
      expect(f.resumes).toBe(2);
    } finally { vi.useRealTimers(); await f.cleanup(); }
  });
  it('does not make a reopen wait for the dispose a first reopen started: both settle within one deadline plus grace (D2)', async () => {
    const f = await fixture(); vi.useFakeTimers();
    try {
      const first = await f.directory.open('session');
      void first.dispose().catch(() => undefined);
      const reopened = f.directory.open('session');
      await vi.advanceTimersByTimeAsync(5000 + 2000);
      await expect(reopened).resolves.toBeDefined();
    } finally { vi.useRealTimers(); await f.cleanup(); }
  });
});

describe('opens of one session', () => {
  it('join one in-flight open instead of stacking resumes (D3)', async () => {
    const f = await fixture();
    try {
      const [a, b, c] = await Promise.all([f.directory.open('session'), f.directory.open('session'), f.directory.open('session')]);
      expect(a).toBe(b); expect(b).toBe(c);
      expect(f.resumes).toBe(1);
    } finally { await f.cleanup(); }
  });
  it('stop joining an open that never finishes, so a later open starts again and succeeds (D3)', async () => {
    const f = await fixture({ resume: 'hangs first' }); vi.useFakeTimers();
    try {
      void f.directory.open('session').catch(() => undefined);
      await vi.advanceTimersByTimeAsync(1000);
      void f.directory.open('session').catch(() => undefined);
      await vi.advanceTimersByTimeAsync(1000);
      expect(f.resumes).toBe(1);
      await vi.advanceTimersByTimeAsync(30_000);
      const later = f.directory.open('session');
      await vi.advanceTimersByTimeAsync(0);
      await expect(later).resolves.toBeDefined();
      expect(f.resumes).toBe(2);
    } finally { vi.useRealTimers(); await f.cleanup(); }
  });
});

describe('a runtime whose process is ended from outside', () => {
  it('is ended through the provider, forgotten, and the next open resumes the session (E1)', async () => {
    const f = await fixture();
    try {
      const first = await f.directory.open('session');
      await expect(f.directory.endNativeProcess!('session', 1500)).resolves.toBe('terminated');
      expect(f.terminated).toEqual([['session', 1500]]);
      expect(f.diagnostics).not.toContain('native_stop_deadline_exceeded');
      // What still holds the old runtime can dispose it without waiting for a process that is gone.
      await expect(first.dispose()).resolves.toBeUndefined();
      expect(f.disposed).toEqual([]);
      const second = await f.directory.open('session');
      expect(second).not.toBe(first);
      expect(f.resumes).toBe(2);
    } finally { await f.cleanup(); }
  });
  it('fails, and holds the runtime as it was, when the process cannot be confirmed gone (E2)', async () => {
    const f = await fixture({ terminate: 'fails' });
    try {
      const first = await f.directory.open('session');
      await expect(f.directory.endNativeProcess!('session', 1500)).rejects.toMatchObject({ code: 'native_stop_unconfirmed' });
      expect(await f.directory.open('session')).toBe(first);
      expect(f.resumes).toBe(1);
    } finally { await f.cleanup(); }
  });
});
