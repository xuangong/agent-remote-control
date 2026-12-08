import {ClaudeNativeProcess} from './native-process.js';
import { describe, expect, it, vi } from 'vitest';
import { ClaudeAgentProvider } from './provider.js';
import { Channel } from './channel.js';

describe('Claude provider catalog', () => {
  it('maps native catalog identity, title, workspace and timestamps', async () => {
    const provider = new ClaudeAgentProvider({ catalog: {
      async list() { return [{ sessionId: 'native', summary: 'First prompt', customTitle: 'Project notes', cwd: '/work', lastModified: 2000, createdAt: 1000 }]; },
      async info() { return undefined; }, async messages() { return []; },
    } });
    expect(await provider.listSessions()).toEqual([{ nativeSessionId: 'native', providerId: 'claude', title: 'Project notes', workspace: '/work',
      createdAt: '1970-01-01T00:00:01.000Z', updatedAt: '1970-01-01T00:00:02.000Z', state: 'unknown' }]);
  });

  it('refuses foreign, malformed and nonexistent native persistence handles before spawning', async () => {
    const provider = new ClaudeAgentProvider({ catalog: { async list() { return []; }, async info() { return undefined; }, async messages() { return []; } },
      query() { throw new Error('Must not spawn'); } });
    await expect(provider.resumeSession({ providerId: 'codex', sessionId: 'x', opaque: '{}' })).rejects.toThrow(/provider/);
    await expect(provider.resumeSession({ providerId: 'claude', sessionId: '../session', opaque: '{}' })).rejects.toThrow(/identity/);
    await expect(provider.resumeSession({ providerId: 'claude', sessionId: '00000000-0000-4000-8000-000000000000', opaque: '{}' })).rejects.toThrow(/unavailable/);
  });
});


it('reserves a native parent during resume, releases failed loads, and keeps the owner until disposal', async () => {
  let queries = 0;
  let fail = true;
  const provider = new ClaudeAgentProvider({ catalog: { list: async () => [], info: async () => ({ cwd: process.cwd() }) as any,
    messages: async () => [], childStates: async () => [] }, query: () => {
    queries++;
    const events = new Channel<any>();
    return { [Symbol.asyncIterator]: () => events[Symbol.asyncIterator](), initializationResult: async () => {
      if (fail) throw new Error('fixture initialization failed'); return {};
    }, close: () => events.close(), interrupt: async () => {}, setPermissionMode: async () => {} } as any;
  } });
  const id = '11111111-1111-1111-1111-111111111111';
  const handle = { providerId: 'claude', sessionId: id, opaque: '{}' };
  await expect(provider.resumeSession(handle)).rejects.toThrow('fixture initialization failed');
  fail = false;
  const results = await Promise.allSettled([provider.resumeSession(handle), provider.resumeSession(handle)]);
  const owners = results.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []);
  try {
    expect(owners).toHaveLength(1);
    expect(queries).toBe(2);
    expect(results.find((result) => result.status === 'rejected')).toMatchObject({ reason: expect.objectContaining({ message: 'Claude session is already loaded.' }) });
    await expect(provider.openChildSession(id, 'child')).rejects.toThrow('not a direct child');
    await expect(provider.resumeSession(handle)).rejects.toThrow('already loaded');
  } finally { await Promise.all(owners.map((owner) => owner.dispose())); }
  const reopened = await provider.resumeSession(handle);
  try { expect(queries).toBe(3); } finally { await reopened.dispose(); }
}, 10000);

it.each(['acceptEdits', 'bypassPermissions'] as const)('resumes %s and retains it across a saved planning session', async (mode) => {
  const launched: any[] = [];
  const modes: string[] = [];
  const provider = new ClaudeAgentProvider({ catalog: { list: async () => [], info: async () => ({ cwd: process.cwd() }) as any,
    messages: async () => [], childStates: async () => [] }, query: ({ options }) => {
    launched.push(options);
    const events = new Channel<any>();
    return { [Symbol.asyncIterator]: () => events[Symbol.asyncIterator](), initializationResult: async () => ({ models: [] }),
      setPermissionMode: async (next: string) => { modes.push(next); }, close: () => events.close() } as any;
  } });
  const first = await provider.createSession({ sessionId: 'proposed' });
  await first.setSessionSetting!('permissions', mode);
  await first.setPlanning!(true);
  const handle = (await first.runtimeInfo()).persistence!;
  await first.dispose();
  const resumed = await provider.resumeSession(handle);
  try {
    expect(launched[1].permissionMode).toBe('plan');
    await resumed.setPlanning!(false);
    expect(modes).toEqual([mode, 'plan', mode]);
  } finally { await resumed.dispose(); }
});

it('reopens a session cold in the mode the Host remembered, while a handle that carries a mode wins', async () => {
  const launched: any[] = [];
  const saved = new Map<string, string>();
  const permissionModes = { read: async (id: string) => saved.get(id) as any, write: async (id: string, mode: string) => { saved.set(id, mode); } };
  const provider = new ClaudeAgentProvider({ restrictedNative: true, permissionModes, catalog: { list: async () => [], info: async () => ({ cwd: process.cwd() }) as any,
    messages: async () => [], childStates: async () => [] }, query: ({ options }) => {
    launched.push(options);
    const events = new Channel<any>();
    return { [Symbol.asyncIterator]: () => events[Symbol.asyncIterator](), initializationResult: async () => ({ models: [] }),
      setPermissionMode: async () => {}, applyFlagSettings: async () => {}, close: () => events.close() } as any;
  } });
  const first = await provider.createSession({ sessionId: 'proposed' });
  const id = (await first.runtimeInfo()).sessionId;
  await first.setSessionSetting!('permissions', 'bypassPermissions');
  await first.dispose();
  await expect.poll(() => saved.get(id)).toBe('bypassPermissions');
  // A Controller restart opens the session without the mode in its handle.
  const reopened = await provider.resumeSession({ providerId: 'claude', sessionId: id, opaque: '{}' });
  try {
    expect(launched.at(-1)).toMatchObject({ permissionMode: 'bypassPermissions', sandbox: { enabled: false } });
    expect((await reopened.runtimeInfo()).settings).toContainEqual(expect.objectContaining({ id: 'permissions', value: 'bypassPermissions' }));
  } finally { await reopened.dispose(); }
  const fromHandle = await provider.resumeSession({ providerId: 'claude', sessionId: id, opaque: JSON.stringify({ permissionMode: 'acceptEdits' }) });
  try { expect(launched.at(-1).permissionMode).toBe('acceptEdits'); } finally { await fromHandle.dispose(); }
});

it('keeps a new YOLO session in YOLO after an idle release, without any change of mode', async () => {
  const launched: any[] = [];
  const saved = new Map<string, string>();
  const permissionModes = { read: async (id: string) => saved.get(id) as any, write: async (id: string, mode: string) => { saved.set(id, mode); } };
  const provider = new ClaudeAgentProvider({ restrictedNative: true, permissionModes, catalog: { list: async () => [], info: async () => ({ cwd: process.cwd() }) as any,
    messages: async () => [], childStates: async () => [] }, query: ({ options }) => {
    launched.push(options);
    const events = new Channel<any>();
    return { [Symbol.asyncIterator]: () => events[Symbol.asyncIterator](), initializationResult: async () => ({ models: [] }),
      setPermissionMode: async () => {}, applyFlagSettings: async () => {}, close: () => events.close() } as any;
  } });
  const first = await provider.createSession({ sessionId: 'proposed', yolo: true });
  const id = (await first.runtimeInfo()).sessionId;
  await first.dispose();
  await expect.poll(() => saved.get(id)).toBe('bypassPermissions');
  const reopened = await provider.resumeSession({ providerId: 'claude', sessionId: id, opaque: '{}' });
  try { expect(launched.at(-1)).toMatchObject({ permissionMode: 'bypassPermissions', sandbox: { enabled: false } }); }
  finally { await reopened.dispose(); }
});

it('reopens a session that saved no mode in the mode its creation record holds, and saves it for later opens', async () => {
  const launched: any[] = [];
  const saved = new Map<string, string>();
  const permissionModes = { read: async (id: string) => saved.get(id) as any, write: async (id: string, mode: string) => { saved.set(id, mode); } };
  const records = new Map<string, any>();
  const provider = new ClaudeAgentProvider({ restrictedNative: true, permissionModes, creationHandles: { get: async (id: string) => records.get(id) },
    catalog: { list: async () => [], info: async () => ({ cwd: process.cwd() }) as any, messages: async () => [], childStates: async () => [] }, query: ({ options }) => {
    launched.push(options);
    const events = new Channel<any>();
    return { [Symbol.asyncIterator]: () => events[Symbol.asyncIterator](), initializationResult: async () => ({ models: [] }),
      setPermissionMode: async () => {}, applyFlagSettings: async () => {}, close: () => events.close() } as any;
  } });
  // A YOLO session created before the opened session recorded its mode: only the Host's creation record holds it.
  const id = '00000000-0000-4000-8000-000000000002';
  records.set(id, { providerId: 'claude', sessionId: id, opaque: JSON.stringify({ cwd: process.cwd(), planning: false, permissionMode: 'bypassPermissions' }) });
  const cold = await provider.resumeSession({ providerId: 'claude', sessionId: id, opaque: '{}' });
  try { expect(launched.at(-1)).toMatchObject({ permissionMode: 'bypassPermissions', sandbox: { enabled: false } }); } finally { await cold.dispose(); }
  await expect.poll(() => saved.get(id)).toBe('bypassPermissions');
  // A mode the owner chose later wins over the creation record.
  saved.set(id, 'acceptEdits');
  const again = await provider.resumeSession({ providerId: 'claude', sessionId: id, opaque: '{}' });
  try { expect(launched.at(-1).permissionMode).toBe('acceptEdits'); } finally { await again.dispose(); }
});

it('remembers the mode a resume handle carries, so a later cold resume keeps it', async () => {
  const launched: any[] = [];
  const saved = new Map<string, string>();
  const permissionModes = { read: async (id: string) => saved.get(id) as any, write: async (id: string, mode: string) => { saved.set(id, mode); } };
  const provider = new ClaudeAgentProvider({ permissionModes, catalog: { list: async () => [], info: async () => ({ cwd: process.cwd() }) as any,
    messages: async () => [], childStates: async () => [] }, query: ({ options }) => {
    launched.push(options);
    const events = new Channel<any>();
    return { [Symbol.asyncIterator]: () => events[Symbol.asyncIterator](), initializationResult: async () => ({ models: [] }),
      setPermissionMode: async () => {}, applyFlagSettings: async () => {}, close: () => events.close() } as any;
  } });
  const id = '00000000-0000-4000-8000-000000000001';
  const warm = await provider.resumeSession({ providerId: 'claude', sessionId: id, opaque: JSON.stringify({ permissionMode: 'acceptEdits' }) });
  await warm.dispose();
  await expect.poll(() => saved.get(id)).toBe('acceptEdits');
  const cold = await provider.resumeSession({ providerId: 'claude', sessionId: id, opaque: '{}' });
  try { expect(launched.at(-1).permissionMode).toBe('acceptEdits'); } finally { await cold.dispose(); }
});

it('resumes with the default mode after the native runtime reported an unrecognized one', async () => {
  const launched: any[] = [];
  const natives: Channel<any>[] = [];
  const provider = new ClaudeAgentProvider({ catalog: { list: async () => [], info: async () => ({ cwd: process.cwd() }) as any,
    messages: async () => [], childStates: async () => [] }, query: ({ options }) => {
    launched.push(options);
    const events = new Channel<any>();
    natives.push(events);
    return { [Symbol.asyncIterator]: () => events[Symbol.asyncIterator](), initializationResult: async () => ({ models: [] }),
      setPermissionMode: async () => {}, close: () => events.close() } as any;
  } });
  const first = await provider.createSession({ sessionId: 'proposed' });
  await first.setSessionSetting!('permissions', 'acceptEdits');
  natives[0]!.push({ type: 'system', subtype: 'status', permissionMode: 'auto' });
  await expect.poll(async () => (await first.runtimeInfo()).settings!.find(setting => setting.id === 'permissions')!.value).toBe('auto');
  const handle = (await first.runtimeInfo()).persistence!;
  await first.dispose();
  const resumed = await provider.resumeSession(handle);
  try { expect(launched[1].permissionMode).toBe('default'); } finally { await resumed.dispose(); }
});

it('ignores an unrecognized stored permission mode and resumes with the default', async () => {
  const launched: any[] = [];
  const provider = new ClaudeAgentProvider({ catalog: { list: async () => [], info: async () => ({ cwd: process.cwd() }) as any,
    messages: async () => [], childStates: async () => [] }, query: ({ options }) => {
    launched.push(options);
    const events = new Channel<any>();
    return { [Symbol.asyncIterator]: () => events[Symbol.asyncIterator](), initializationResult: async () => ({ models: [] }),
      setPermissionMode: async () => {}, close: () => events.close() } as any;
  } });
  const handle = { providerId: 'claude', sessionId: '11111111-1111-4111-8111-111111111111', opaque: JSON.stringify({ cwd: process.cwd(), permissionMode: 'auto' }) };
  const resumed = await provider.resumeSession(handle);
  try { expect(launched[0].permissionMode).toBe('default'); } finally { await resumed.dispose(); }
});

it('resolves workspace by native ID even when the catalog list omits it', async () => {
 const provider=new ClaudeAgentProvider({catalog:{list:async()=>[],info:async id=>({sessionId:id,cwd:process.cwd()}) as any,messages:async()=>[]}});
 expect(await provider.sessionWorkspace('11111111-1111-1111-1111-111111111111')).toBe(process.cwd());
});

it('refuses cold resume without a native or stored workspace before starting a Query', async () => {
 const provider=new ClaudeAgentProvider({catalog:{list:async()=>[],info:async()=>({}) as any,messages:async()=>[]},query:()=>{throw new Error('Query must not start');}});
 await expect(provider.resumeSession({providerId:'claude',sessionId:'11111111-1111-1111-1111-111111111111',opaque:'{}'})).rejects.toThrow('workspace is unavailable');
});

it('retains failed initialization until native exit can be confirmed, then allows resume', async () => {
  const started=vi.spyOn(ClaudeNativeProcess.prototype,'started','get').mockReturnValue(true);
  let canExit=false, failStartup=true;
  const exit=vi.spyOn(ClaudeNativeProcess.prototype,'waitForExit').mockImplementation(async()=>{if(!canExit)throw new Error('Native shutdown deadline');});
  const terminate=vi.spyOn(ClaudeNativeProcess.prototype,'terminate').mockImplementation(async()=>{if(!canExit)throw new Error('Native shutdown deadline');return 'exited';});
  const provider=new ClaudeAgentProvider({catalog:{list:async()=>[],info:async()=>({cwd:process.cwd()}) as any,messages:async()=>[],children:async()=>[]},query:()=>{
    const events=new Channel<any>();return {[Symbol.asyncIterator]:()=>events[Symbol.asyncIterator](),initializationResult:async()=>{if(failStartup)throw new Error('Initialization failed');return {models:[]};},close:()=>events.close()} as any;
  }});
  const handle={providerId:'claude',sessionId:'11111111-1111-4111-8111-111111111111',opaque:'{}'};
  try {
    await expect(provider.resumeSession(handle)).rejects.toThrow(/shutdown/i);
    await expect(provider.resumeSession(handle)).rejects.toThrow(/already loaded/i);
    await expect(provider.releaseSession(handle.sessionId)).rejects.toThrow(/shutdown/i);
    canExit=true;await provider.releaseSession(handle.sessionId);
    failStartup=false;const reopened=await provider.resumeSession(handle);
    expect((await reopened.runtimeInfo()).sessionId).toBe(handle.sessionId);
    await reopened.dispose();
  } finally {canExit=true;await provider.dispose();started.mockRestore();exit.mockRestore();terminate.mockRestore();}
});

it('renames Claude native metadata once without starting a query and reads it back', async () => {
  const id='11111111-1111-1111-1111-111111111111'; let title='Original';
  const rename=vi.fn(async (_id: string, name: string) => {title=name;});
  const query=vi.fn(() => {throw new Error('Must not start a query');});
  const provider=new ClaudeAgentProvider({query, catalog:{list:async()=>[],messages:async()=>[],
    info:async()=>({sessionId:id,summary:'Summary',customTitle:title,lastModified:1}),rename}});
  expect(await provider.renameSession(id,'  New name  ')).toBe('New name');
  expect(await provider.renameSession(id,'New name')).toBe('New name');
  expect(await provider.readSessionTitle(id)).toBe('New name');
  expect(rename).toHaveBeenCalledTimes(1);expect(query).not.toHaveBeenCalled();
  rename.mockImplementation(async()=>{});
  await expect(provider.renameSession(id,'Unconfirmed')).rejects.toThrow(/confirmed/);
  for(const name of ['', 'x'.repeat(513), 'line\nline']) await expect(provider.renameSession(id,name)).rejects.toThrow(/name/i);
  await expect(provider.renameSession('../bad','New')).rejects.toThrow(/identity/);
});

describe('Claude prompt editing', () => {
  const source = '11111111-1111-4111-8111-111111111111', branch = '22222222-2222-4222-8222-222222222222';
  const target = { nativeSessionId: source, turnId: '33333333-3333-4333-8333-333333333333', messageId: '33333333-3333-4333-8333-333333333333' };
  async function fixture(forked: string | null) {
    const { realpath } = await import('node:fs/promises');
    const cwd = await realpath(process.cwd());
    const calls: string[] = [];
    const launched: any[] = [];
    const provider = new ClaudeAgentProvider({ catalog: { list: async () => [], info: async (id) => id === branch || id === source ? { cwd } as any : undefined,
      messages: async () => [], childStates: async () => [],
      promptEdit: {
        inspect: async () => { calls.push('inspect'); return { cwd, forkPoint: forked ? 'previous-entry' : null }; },
        fork: async () => { calls.push('fork'); return { cwd, sessionId: forked }; },
        verify: async (_target, candidate) => { calls.push(`verify:${candidate === branch ? 'branch' : 'empty'}`); },
      } }, query: ({ options }) => {
      launched.push(options); calls.push('open');
      const events = new Channel<any>();
      return { [Symbol.asyncIterator]: () => events[Symbol.asyncIterator](), initializationResult: async () => ({ models: [] }),
        setPermissionMode: async () => {}, interrupt: async () => {}, close: () => events.close() } as any;
    } });
    return { provider, calls, launched, cwd };
  }

  it('checkpoints the branch before verifying and opening it, and leaves the source unchanged', async () => {
    const { provider, calls, launched, cwd } = await fixture(branch);
    const handles: any[] = [];
    const session = await provider.nativePrefix!.create(target, {}, async handle => { calls.push('checkpoint'); handles.push(handle); });
    try {
      expect(calls).toEqual(['inspect', 'fork', 'checkpoint', 'inspect', 'verify:branch', 'open']);
      expect(handles[0]).toMatchObject({ providerId: 'claude', sessionId: branch });
      expect(JSON.parse(handles[0].opaque)).toMatchObject({ cwd });
      expect(launched[0]).toMatchObject({ resume: branch });
      expect((await session.runtimeInfo()).sessionId).toBe(branch);
    } finally { await session.dispose(); }
  });

  it('starts an empty conversation when the first prompt is edited', async () => {
    const { provider, calls, launched } = await fixture(null);
    const handles: any[] = [];
    const session = await provider.nativePrefix!.create(target, {}, async handle => { calls.push('checkpoint'); handles.push(handle); });
    try {
      expect(calls).toEqual(['inspect', 'fork', 'checkpoint', 'open']);
      expect(JSON.parse(handles[0].opaque)).toMatchObject({ kind: 'claude-empty-session', sessionId: handles[0].sessionId });
      expect(handles[0].sessionId).not.toBe(source);
      expect(launched[0].resume).toBeUndefined();
      await expect(provider.nativePrefix!.verify(target, handles[0])).resolves.toBeUndefined();
      expect(calls.at(-1)).toBe('verify:empty');
    } finally { await session.dispose(); }
  });

  it('refuses to branch while the loaded source is still working', async () => {
    const { provider, calls } = await fixture(branch);
    const loaded = await provider.resumeSession({ providerId: 'claude', sessionId: source, opaque: '{}' });
    try {
      await loaded.sendMessage('Still running');
      await expect(provider.nativePrefix!.validate(target)).rejects.toThrow('Wait for Claude to finish');
      await expect(provider.nativePrefix!.create(target, {}, async () => {})).rejects.toThrow('Wait for Claude to finish');
      expect(calls).not.toContain('fork');
    } finally { await loaded.dispose(); }
  });

  it('offers no native prefix without a catalog that can fork transcripts', () => {
    expect(new ClaudeAgentProvider({ catalog: { list: async () => [], info: async () => undefined, messages: async () => [] } }).nativePrefix).toBeUndefined();
  });
});

it('ends the process of a loaded session by force, and signals nothing for a session it does not hold', async () => {
  const provider=new ClaudeAgentProvider({catalog:{list:async()=>[],info:async()=>({cwd:process.cwd()}) as any,messages:async()=>[],children:async()=>[]},query:()=>{
    const events=new Channel<any>();return {[Symbol.asyncIterator]:()=>events[Symbol.asyncIterator](),initializationResult:async()=>({models:[]}),close:()=>events.close()} as any;
  }});
  const terminate=vi.spyOn(ClaudeNativeProcess.prototype,'terminate').mockResolvedValue('killed');
  const handle={providerId:'claude',sessionId:'11111111-1111-4111-8111-111111111111',opaque:'{}'};
  try {
    await expect(provider.terminateSession(handle.sessionId,50)).resolves.toMatch(/^(exited|terminated|killed)$/);
    expect(terminate).not.toHaveBeenCalled();
    const session=await provider.resumeSession(handle);
    await provider.terminateSession(handle.sessionId,50);
    expect(terminate).toHaveBeenCalledWith(50);
    await session.dispose();
  } finally {await provider.dispose();terminate.mockRestore();}
});
