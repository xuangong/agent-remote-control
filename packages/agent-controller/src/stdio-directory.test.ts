import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe, expect, it, vi} from 'vitest';
import {assistantMessageText, standingInstructionsText} from '@orchardworks/agent-remote-protocol';
import type {AgentSession} from '@orchardworks/agent-provider-sdk';
import {createManagedStdioDirectory} from './stdio-directory.js';
import {acquireNativeSession, inspectNativeOwner} from './native-session-owner.js';

it.each(['claude', 'copilot'])('retains the %s lease when native shutdown fails', async providerId => {
  const root = await mkdtemp(join(tmpdir(), 'arc-stdio-close-'));
  let failed = true;
  const native: AgentSession = {
    capabilities: {history:true, sendMessage:true, steer:false, cancel:false, readResource:false, interactions:{question:false,planApproval:false,toolApproval:false}},
    async *observe() {yield {type:'history_boundary'};},
    async runtimeInfo() {return {providerId, sessionId:'session', status:'idle', persistence:{providerId,sessionId:'session',opaque:'{}'}};},
    async sendMessage() {}, async respondToInteraction() {},
    async dispose() {if (failed) throw new Error('Native exit unconfirmed');},
  };
  const directory = createManagedStdioDirectory(providerId, providerId, {listSessions:async()=>[], createSession:async()=>native, resumeSession:async()=>native}, [], {root});
  const session = await directory.open('session');
  const key = {root, providerId, sessionId:'session'};
  try {
    await expect(directory.close()).rejects.toThrow(/shutdown/);
    expect(await inspectNativeOwner(key)).toMatchObject({kind:'controller'});
    await expect(acquireNativeSession({...key,kind:'native_cli'})).rejects.toMatchObject({code:'native_session_owned'});
  } finally {failed=false; await session.dispose(); await rm(root,{recursive:true,force:true});}
}, 10000);

it('preserves the latest persistence settings when returning from a managed CLI', async () => {
  const root = await mkdtemp(join(tmpdir(), 'arc-stdio-settings-'));
  const key = {root,providerId:'claude',sessionId:'session'};
  let opaque='initial'; const resumed:string[]=[];
  const native = (): AgentSession => ({
    capabilities:{history:true,sendMessage:true,steer:false,cancel:false,readResource:false,interactions:{question:false,planApproval:false,toolApproval:false}},
    async *observe(){yield {type:'history_boundary'};},
    async runtimeInfo(){return {providerId:'claude',sessionId:'session',status:'idle',persistence:{providerId:'claude',sessionId:'session',opaque}};},
    async sendMessage(){}, async respondToInteraction(){}, async dispose(){},
  });
  const directory=createManagedStdioDirectory('claude','Claude',{listSessions:async()=>[],createSession:async()=>native(),
    resumeSession:async handle=>{resumed.push(handle.opaque);return native();},releaseSession:async()=>{}},[],{root});
  let cli:Awaited<ReturnType<typeof acquireNativeSession>>|undefined;
  try {
    await directory.open('session'); opaque='changed-model-and-permissions';
    const prior=await inspectNativeOwner(key);
    cli=await acquireNativeSession({...key,kind:'native_cli',takeOver:prior!.generation});cli.activate(async()=> 'requested');
    await directory.open('session',{takeOver:cli.generation});
    expect(resumed).toEqual(['{}','changed-model-and-permissions']);
  } finally {await cli?.release();await directory.close();await rm(root,{recursive:true,force:true});}
}, 10000);

it('coalesces disposal and fences writes while native shutdown is pending', async () => {
  const root=await mkdtemp(join(tmpdir(),'arc-stdio-dispose-'));
  let finish!:()=>void; const gate=new Promise<void>(resolve=>{finish=resolve;});let disposals=0;
  const native:AgentSession={
    capabilities:{history:true,sendMessage:true,steer:false,cancel:false,readResource:false,interactions:{question:false,planApproval:false,toolApproval:false}},
    async *observe(){yield {type:'history_boundary'};},
    async runtimeInfo(){return {providerId:'claude',sessionId:'session',status:'idle',persistence:{providerId:'claude',sessionId:'session',opaque:'{}'}};},
    async sendMessage(){}, async respondToInteraction(){}, async dispose(){disposals++;await gate;},
  };
  const directory=createManagedStdioDirectory('claude','Claude',{listSessions:async()=>[],createSession:async()=>native,resumeSession:async()=>native},[],{root});
  const session=await directory.open('session');const first=session.dispose();const second=session.dispose();
  try {
    await expect(session.sendMessage('too late')).rejects.toThrow(/control|closed|ownership/);
    await expect.poll(()=>disposals).toBe(1);
  } finally {finish();await Promise.all([first,second]);await directory.close();await rm(root,{recursive:true,force:true});}
},10000);

it('keeps a failed-start lease until native cleanup succeeds before retrying resume', async () => {
  const root=await mkdtemp(join(tmpdir(),'arc-stdio-start-'));
  const key={root,providerId:'claude',sessionId:'session'};
  let canExit=false, starts=0;
  const native:AgentSession={
    capabilities:{history:true,sendMessage:true,steer:false,cancel:false,readResource:false,interactions:{question:false,planApproval:false,toolApproval:false}},
    async *observe(){yield {type:'history_boundary'};},
    async runtimeInfo(){return {providerId:'claude',sessionId:'session',status:'idle',persistence:{providerId:'claude',sessionId:'session',opaque:'{}'}};},
    async sendMessage(){},async respondToInteraction(){},async dispose(){},
  };
  const directory=createManagedStdioDirectory('claude','Claude',{listSessions:async()=>[],createSession:async()=>native,
    resumeSession:async()=>{if(++starts===1)throw new Error('Initialization cleanup unconfirmed');return native;},
    cleanupFailedSession:async()=>{if(!canExit)throw new Error('Native still running');}},[],{root});
  try {
    await expect(directory.open('session')).rejects.toThrow();
    expect(await inspectNativeOwner(key)).toMatchObject({kind:'controller'});
    await expect(directory.open('session')).rejects.toThrow(/running/);
    expect(starts).toBe(1);
    canExit=true;await directory.open('session');expect(starts).toBe(2);
  }finally{canExit=true;await directory.close();await rm(root,{recursive:true,force:true});}
},10000);

it('allows explicit recovery after a failed takeover once the old native process exits', async () => {
  const root=await mkdtemp(join(tmpdir(),'arc-stdio-retry-'));
  const key={root,providerId:'claude',sessionId:'session'};let canExit=false;
  const native=():AgentSession=>({
    capabilities:{history:true,sendMessage:true,steer:false,cancel:false,readResource:false,interactions:{question:false,planApproval:false,toolApproval:false}},
    async *observe(){yield {type:'history_boundary'};},
    async runtimeInfo(){return {providerId:'claude',sessionId:'session',status:'idle',persistence:{providerId:'claude',sessionId:'session',opaque:'{}'}};},
    async sendMessage(){},async respondToInteraction(){},async dispose(){},
  });
  const directory=createManagedStdioDirectory('claude','Claude',{listSessions:async()=>[],createSession:async()=>native(),resumeSession:async()=>native(),
    releaseSession:async()=>{if(!canExit)throw new Error('Exit unconfirmed');}},[],{root});
  try {
    await directory.open('session');const prior=await inspectNativeOwner(key);
    await expect(acquireNativeSession({...key,kind:'native_cli',takeOver:prior!.generation})).rejects.toMatchObject({code:'native_handoff_unknown'});
    canExit=true;const resumed=await directory.open('session',{takeOver:prior!.generation});
    await expect(resumed.sendMessage('after recovery')).resolves.toBeUndefined();
  }finally{canExit=true;await directory.close();await rm(root,{recursive:true,force:true});}
},10000);

it('does not use takeover release when resume rejects an unmanaged writer', async () => {
  let closedExternal=false;
  const root=await mkdtemp(join(tmpdir(),'arc-stdio-external-'));
  const directory=createManagedStdioDirectory('copilot','Copilot',{listSessions:async()=>[],createSession:async()=>{throw new Error('unused');},
    resumeSession:async()=>{throw new Error('Session in use by an external client');},releaseSession:async()=>{closedExternal=true;}},[],{root});
  try {await expect(directory.open('external')).rejects.toThrow(/external/);expect(closedExternal).toBe(false);}
  finally {await directory.close();await rm(root,{recursive:true,force:true});}
},10000);

it.each([false,true])('does not release an in-flight resume lease when the directory closes (previously opened: %s)', async previouslyOpened => {
  const root=await mkdtemp(join(tmpdir(),'arc-stdio-opening-'));
  const key={root,providerId:'claude',sessionId:'session'};
  let resolveStart!:()=>void;const started=new Promise<void>(resolve=>{resolveStart=resolve;});
  let finish!:()=>void;const gate=new Promise<void>(resolve=>{finish=resolve;});let disposed=false, resumes=0;
  const native:AgentSession={
    capabilities:{history:true,sendMessage:true,steer:false,cancel:false,readResource:false,interactions:{question:false,planApproval:false,toolApproval:false}},
    async *observe(){yield {type:'history_boundary'};},
    async runtimeInfo(){return {providerId:'claude',sessionId:'session',status:disposed?'closed':'idle',persistence:{providerId:'claude',sessionId:'session',opaque:'{}'}};},
    async sendMessage(){},async respondToInteraction(){},async dispose(){disposed=true;},
  };
  const directory=createManagedStdioDirectory('claude','Claude',{listSessions:async()=>[],createSession:async()=>native,
    resumeSession:async()=>{if(previouslyOpened && ++resumes===1)return native;resolveStart();await gate;return native;}},[],{root});
  if(previouslyOpened)await (await directory.open('session')).dispose();
  const opening=directory.open('session');await started;
  try {await directory.close();expect(await inspectNativeOwner(key)).toMatchObject({kind:'controller'});}
  finally {finish();await expect(opening).rejects.toThrow(/closed/);expect(disposed).toBe(true);await rm(root,{recursive:true,force:true});}
},10000);

it('prepares native rename through managed ownership and never takes over a CLI session', async () => {
  const root=await mkdtemp(join(tmpdir(),'arc-stdio-rename-'));
  const key={root,providerId:'copilot',sessionId:'session'};
  let opens=0, writes=0, title='Original';
  const native:AgentSession={capabilities:{history:true,sendMessage:true,steer:false,cancel:false,readResource:false,interactions:{question:false,planApproval:false,toolApproval:false}},
    async *observe(){yield {type:'history_boundary'};},async runtimeInfo(){return {providerId:'copilot',sessionId:'session',status:'idle',persistence:{providerId:'copilot',sessionId:'session',opaque:'{}'}};},
    async sendMessage(){},async respondToInteraction(){},async dispose(){}};
  const directory=createManagedStdioDirectory('copilot','Copilot',{listSessions:async()=>[],createSession:async()=>native,
    resumeSession:async()=>{opens++;return native;},sessionRenameRequiresOpen:true,
    renameSession:async(_id,name)=>{writes++;title=name;return title;},readSessionTitle:async()=>title},[],{root});
  const cli=await acquireNativeSession({...key,kind:'native_cli'});
  try {
    await expect(directory.validateSessionRename!('session', 'Renamed')).rejects.toMatchObject({code:'native_session_owned'});
    expect(opens).toBe(0);expect(writes).toBe(0);
    await cli.release();
    await directory.validateSessionRename!('session', 'Renamed');
    expect(await directory.renameSession!('session','Renamed')).toBe('Renamed');
    expect(await directory.sessionTitle!('session')).toBe('Renamed');
    await directory.validateSessionRename!('session', 'Renamed');expect(opens).toBe(1);
  } finally {await cli.release();await directory.close();await rm(root,{recursive:true,force:true});}
});

it.each(['claude', 'copilot'])('fences transferred %s content input before it reaches the native adapter', async providerId => {
  const root = await mkdtemp(join(tmpdir(), 'arc-stdio-content-')); let inputs = 0;
  const key = { root, providerId, sessionId: 'reader' };
  const native: AgentSession = { capabilities: { history: true, sendMessage: true, steer: false, cancel: false, readResource: false, interactions: { question: false, toolApproval: false, planApproval: false } },
    async *observe() { yield { type: 'history_boundary' }; }, async runtimeInfo() { return { providerId, sessionId: 'reader', status: 'idle', persistence: { providerId, sessionId: 'reader', opaque: '{}' } }; },
    async sendMessage() {}, async sendMessageContent() { inputs++; }, async respondToInteraction() {}, async dispose() {} };
  const directory = createManagedStdioDirectory(providerId, providerId, { listSessions: async () => [], createSession: async () => native, resumeSession: async () => native, releaseSession: async () => {} }, [], { root });
  let cli: Awaited<ReturnType<typeof acquireNativeSession>> | undefined;
  try {
    const session = await directory.open('reader'); await session.sendMessageContent!([{ type: 'text', text: 'allowed' }]); expect(inputs).toBe(1);
    const owner = await inspectNativeOwner(key); cli = await acquireNativeSession({ ...key, kind: 'native_cli', takeOver: owner!.generation }); cli.activate(async () => 'requested');
    await expect(session.sendMessageContent!([{ type: 'text', text: 'stale' }])).rejects.toThrow(/control|ownership/i); expect(inputs).toBe(1);
  } finally { await cli?.release(); await directory.close(); await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
}, 10000);

it('branches a Claude prompt through the native prefix capability and reopens only its original handle', async () => {
  const handle = {providerId:'claude', sessionId:'branch', opaque:'{"cwd":"/work"}'};
  const target = {nativeSessionId:'source', turnId:'prompt', messageId:'prompt'};
  const calls: string[] = [], resumed: unknown[] = [];
  const native = (): AgentSession => ({
    capabilities:{history:true,sendMessage:true,steer:false,cancel:false,readResource:false,interactions:{question:false,planApproval:false,toolApproval:false}},
    async *observe(){yield {type:'history_boundary'};},
    async runtimeInfo(){return {providerId:'claude',sessionId:'branch',status:'idle',persistence:handle};},
    async sendMessage(){}, async respondToInteraction(){}, async dispose(){},
  });
  const provider = {listSessions:async()=>[], createSession:async()=>{throw new Error('unused');},
    resumeSession:async (original: typeof handle, _extensions?: unknown, options?: unknown)=>{resumed.push({original, options}); return native();},
    nativePrefix:{createdSessionIdMaxLength:36,
      async validate(){calls.push('validate');},
      async create(_target: unknown, _extensions: unknown, checkpoint: (value: typeof handle) => Promise<void>){calls.push('create'); await checkpoint(handle); calls.push('created'); return native();},
      async verify(_target: unknown, original: typeof handle){expect(original).toEqual(handle); calls.push('verify');}}};
  const make = () => createManagedStdioDirectory('claude','Claude',provider,[]);
  const directory = make();
  try {
    expect(await directory.supportsNativePrefix!(target)).toBe(true);
    await expect(directory.createNativePrefix!(target,{},undefined,undefined as never)).rejects.toThrow(/checkpoint/);
    expect(await directory.createNativePrefix!(target,{},undefined,async original=>{expect(original).toEqual(handle); calls.push('checkpoint');})).toEqual(handle);
    expect(calls).toEqual(['validate','create','checkpoint','created']);
    await directory.open('branch',{nativePrefix:handle});
    expect(resumed).toEqual([]);
    await expect(directory.open('branch',{nativePrefix:{...handle,opaque:'changed'}})).rejects.toThrow(/prefix/);
    await directory.verifyNativePrefix!(target,handle);
    expect(calls.at(-1)).toBe('verify');
    const restored = make();
    try {
      await restored.open('branch',{nativePrefix:handle});
      // An empty first-prompt branch has no transcript until its first message; its prefix handle authorizes that state.
      expect(resumed).toEqual([{original:handle, options:{initializeEmpty:true}}]);
    } finally {await restored.close();}
  } finally {await directory.close();}
});

it('offers no Claude prompt edit without a complete capability, or in a Side or Ask conversation without source routing', async () => {
  const target = {nativeSessionId:'source', turnId:'prompt', messageId:'prompt'};
  const base = {listSessions:async()=>[], createSession:async()=>{throw new Error('unused');}, resumeSession:async()=>{throw new Error('unused');}};
  for (const nativePrefix of [undefined, {createdSessionIdMaxLength:36, async validate(){}, async create(){throw new Error('unused');}}]) {
    const directory = createManagedStdioDirectory('claude','Claude',{...base, nativePrefix: nativePrefix as never},[]);
    try { expect(directory.supportsNativePrefix).toBeUndefined(); expect(directory.createNativePrefix).toBeUndefined(); } finally {await directory.close();}
  }
  let creates = 0;
  const grant = {sourceNativeSessionId:'origin'};
  const references = {get:async(id: string)=>id==='source'?grant:undefined, resolve:async(ids: string[])=>ids.includes('source')?grant:undefined} as never;
  const directory = createManagedStdioDirectory('claude','Claude',{...base, nativePrefix:{createdSessionIdMaxLength:36, async validate(){}, async verify(){},
    async create(){creates++; throw new Error('unexpected native create');}}},[],undefined,references);
  try {
    // Without Host ancestry and binding routing, a branch could not read its source as the conversation it succeeds.
    expect(await directory.supportsNativePrefix!(target)).toBe(false);
    await expect(directory.createNativePrefix!(target,{},undefined,async()=>{})).rejects.toThrow(/Source prefix routing is unavailable/);
    // The direct prompt-edit fork has no succession to carry the source reference.
    await expect(directory.validatePromptEdit!(target)).rejects.toThrow(/side or Ask/i);
    expect(creates).toBe(0);
  } finally {await directory.close();}
});

it('titles a session after what a person asked, never after an input the Relay framed', async () => {
  const framed = assistantMessageText({messageId: 'm' + 'a'.repeat(12), from: 'Reviewer', body: 'Please look at the build.'});
  const entry = (nativeSessionId: string, title: string) => ({nativeSessionId, providerId: 'claude', title, createdAt: '2026-11-30T00:00:00Z', updatedAt: '2026-11-30T00:00:00Z', state: 'unknown' as const});
  const titles: Record<string, string> = {a: framed, b: standingInstructionsText('Review code.'), c: 'Fix the failing build'};
  const unused = async () => { throw new Error('unused'); };
  const directory = createManagedStdioDirectory('claude', 'Claude', {listSessions: async () => Object.entries(titles).map(([id, title]) => entry(id, title)), createSession: unused, resumeSession: unused,
    readSessionTitle: async (id: string) => titles[id]} as never, [], {root: tmpdir()});
  expect((await directory.list()).map(item => item.title)).toEqual(['Claude session', 'Claude session', 'Fix the failing build']);
  expect(await Promise.all(['a', 'b', 'c'].map(id => directory.sessionTitle!(id)))).toEqual([undefined, undefined, 'Fix the failing build']);
});

describe('a changed extension contract on a runtime the directory still holds', () => {
  function fixture() {
    let status: 'idle' | 'running' = 'idle'; let disposals = 0; const started: Array<string | undefined> = [];
    const native = (): AgentSession => ({
      capabilities:{history:true,sendMessage:true,steer:false,cancel:false,readResource:false,interactions:{question:false,planApproval:false,toolApproval:false}},
      async *observe(){yield {type:'history_boundary'};},
      async runtimeInfo(){return {providerId:'claude',sessionId:'session',status,persistence:{providerId:'claude',sessionId:'session',opaque:'{}'}};},
      async sendMessage(){}, async respondToInteraction(){}, async dispose(){disposals++;},
    });
    const directory = createManagedStdioDirectory('claude','Claude',{listSessions:async()=>[],createSession:async()=>native(),
      resumeSession:async (_handle, extensions)=>{started.push(extensions?.instructions);return native();}},[]);
    return { directory, started, setStatus(next: 'idle' | 'running') { status = next; }, get disposals() { return disposals; } };
  }
  it('closes an idle runtime and opens it again with the new contract', async () => {
    const f = fixture();
    try {
      const first = await f.directory.open('session', {extensions:{instructions:'core one'}});
      expect(await f.directory.open('session', {extensions:{instructions:'core one'}})).toBe(first);
      const second = await f.directory.open('session', {extensions:{instructions:'core two'}});
      expect(second).not.toBe(first);
      expect(f.started).toEqual(['core one', 'core two']);
      expect(f.disposals).toBe(1);
    } finally { await f.directory.close(); }
  });
  it('lets a busy runtime finish its turn, and opens it again with the new contract once it is idle', async () => {
    const f = fixture();
    try {
      const first = await f.directory.open('session', {extensions:{instructions:'core one'}});
      f.setStatus('running');
      expect(await f.directory.open('session', {extensions:{instructions:'core two'}})).toBe(first);
      expect(f.disposals).toBe(0);
      f.setStatus('idle');
      expect(await f.directory.open('session', {extensions:{instructions:'core two'}})).not.toBe(first);
      expect(f.started).toEqual(['core one', 'core two']);
    } finally { await f.directory.close(); }
  });
});

describe('a reopen for a changed contract whose old runtime does not finish closing', () => {
  async function fixture(terminate: 'ends the process' | 'fails') {
    const root = await mkdtemp(join(tmpdir(), 'arc-stdio-reopen-')); let status = 'idle'; const started: Array<string | undefined> = []; const terminated: number[] = [];
    const native = (hang: boolean): AgentSession => ({
      capabilities:{history:true,sendMessage:true,steer:false,cancel:false,readResource:false,interactions:{question:false,planApproval:false,toolApproval:false}},
      async *observe(){yield {type:'history_boundary'};},
      async runtimeInfo(){return {providerId:'claude',sessionId:'session',status:status as 'idle',persistence:{providerId:'claude',sessionId:'session',opaque:'{}'}};},
      async sendMessage(){}, async respondToInteraction(){}, dispose: () => hang ? new Promise<void>(() => {}) : Promise.resolve(),
    });
    const diagnostics: string[] = [];
    const directory = createManagedStdioDirectory('claude','Claude',{listSessions:async()=>[],createSession:async()=>native(true),
      resumeSession:async (_handle, extensions)=>{started.push(extensions?.instructions);return native(started.length === 1);},
      terminateSession: async (_id, grace) => { terminated.push(grace); if (terminate === 'fails') throw new Error('The process could not be ended.'); return 'terminated' as const; }},[],
      {root, onDiagnostic: event => diagnostics.push(event.event)} as never);
    return { directory, started, terminated, diagnostics };
  }
  it('ends the old process and opens the runtime again with the new contract, within the resume deadline', async () => {
    const f = await fixture('ends the process');
    vi.useFakeTimers();
    try {
      await f.directory.open('session', {extensions:{instructions:'core one'}});
      const reopened = f.directory.open('session', {extensions:{instructions:'core two'}});
      await vi.advanceTimersByTimeAsync(8000);
      await expect(reopened).resolves.toBeDefined();
      expect(f.started).toEqual(['core one', 'core two']);
      expect(f.terminated).toHaveLength(1);
      expect(f.diagnostics).toContain('session_extensions_reopen');
    } finally { vi.useRealTimers(); }
  });
  it('fails the reopen with a reason, and holds the old runtime, when the old process cannot be ended', async () => {
    const f = await fixture('fails');
    vi.useFakeTimers();
    try {
      await f.directory.open('session', {extensions:{instructions:'core one'}});
      const reopened = f.directory.open('session', {extensions:{instructions:'core two'}});
      const failure = expect(reopened).rejects.toThrow(/could not be ended/);
      await vi.advanceTimersByTimeAsync(8000);
      await failure;
      expect(f.started).toEqual(['core one']);
    } finally { vi.useRealTimers(); }
  });
});

describe('a terminal takeover of a runtime whose process does not stop', () => {
  async function fixture(terminate: 'ends the process' | 'fails') {
    const root = await mkdtemp(join(tmpdir(), 'arc-stdio-firm-'));
    const key = {root, providerId: 'claude', sessionId: 'session'};
    let exit!: () => void; const exited = new Promise<void>(resolve => { exit = resolve; });
    let hung = true; const terminated: number[] = []; let opens = 0;
    const native = (): AgentSession => ({
      capabilities:{history:true,sendMessage:true,steer:false,cancel:false,readResource:false,interactions:{question:false,planApproval:false,toolApproval:false}},
      async *observe(){yield {type:'history_boundary'};},
      async runtimeInfo(){return {providerId:'claude',sessionId:'session',status:hung?'idle':'idle',persistence:{providerId:'claude',sessionId:'session',opaque:'{}'}};},
      async sendMessage(){}, async respondToInteraction(){},
      async dispose(){ if (hung) await exited; },
    });
    const directory = createManagedStdioDirectory('claude','Claude',{listSessions:async()=>[],createSession:async()=>native(),
      resumeSession:async()=>{opens++;return native();},releaseSession:async()=>{},
      async terminateSession(_id: string, graceMs: number) { terminated.push(graceMs); if (terminate === 'fails') throw new Error('process survived SIGKILL'); hung = false; exit(); return 'killed' as const; }},
      [], {root, terminateAfterMs: 40, terminateGraceMs: 20, stopDeadlineMs: 2000});
    return {directory, key, terminated, root, get opens() { return opens; }, exit};
  }
  it('stops the process firmly after the deadline and completes the handoff as forced', async () => {
    const f = await fixture('ends the process'); let cli: Awaited<ReturnType<typeof acquireNativeSession>> | undefined;
    try {
      await f.directory.open('session');
      const prior = await inspectNativeOwner(f.key);
      cli = await acquireNativeSession({...f.key, kind:'native_cli', takeOver: prior!.generation, requestTimeoutMs: 3000});
      expect(cli.previousOutcome).toBe('forced'); expect(f.terminated).toEqual([20]);
      expect((await inspectNativeOwner(f.key))?.generation).toBe(cli.generation);
    } finally { f.exit(); await cli?.release(); await f.directory.close().catch(() => undefined); await rm(f.root,{recursive:true,force:true}); }
  }, 10000);
  it('rolls the handoff back when the process cannot be ended, so the next open needs no restart', async () => {
    const f = await fixture('fails');
    try {
      await f.directory.open('session');
      const prior = await inspectNativeOwner(f.key);
      await expect(acquireNativeSession({...f.key, kind:'native_cli', takeOver: prior!.generation, requestTimeoutMs: 3000}))
        .rejects.toMatchObject({code:'native_stop_unconfirmed'});
      expect((await inspectNativeOwner(f.key))?.generation).toBe(prior!.generation);
      f.exit();
      const again = await f.directory.open('session');
      await expect(again.sendMessage('after the failed handoff')).resolves.toBeUndefined();
      expect(f.opens).toBe(2);
    } finally { f.exit(); await f.directory.close().catch(() => undefined); await rm(f.root,{recursive:true,force:true}); }
  }, 10000);
});

describe('a terminal that opened the session with a plain CLI command', () => {
  const behaviour = { concurrency: {model: 'fork_on_divergence' as const, probe: 'process_arguments' as const, othersVisible: 'on_reread' as const},
    reread: {order: 'siblings_unordered' as const, paging: 'none' as const, withoutAttach: true, cost: 'whole_session' as const},
    resume: {cost: 'process' as const, deadlineMs: 15000}, input: {identity: 'echoes_client_id' as const, whileBusy: 'queue' as const},
    limits: {signal: 'event' as const}, failures: {runtime: [], inUse: []}, liveOnly: [] };
  async function fixture(declared = true) {
    const root = await mkdtemp(join(tmpdir(), 'arc-stdio-writers-'));
    let writers: {generation: string; description: string} | undefined = {generation: '5a5a5a5a-5a5a-4a5a-8a5a-5a5a5a5a5a5a', description: 'a Claude Code terminal, process 4242'};
    const ended: string[] = []; let opens = 0; let endError: Error | undefined;
    const native = (): AgentSession => ({
      capabilities:{history:true,sendMessage:true,steer:false,cancel:false,readResource:false,interactions:{question:false,planApproval:false,toolApproval:false}},
      async *observe(){yield {type:'history_boundary'};},
      async runtimeInfo(){return {providerId:'claude',sessionId:'session',status:'idle',persistence:{providerId:'claude',sessionId:'session',opaque:'{}'}};},
      async sendMessage(){}, async respondToInteraction(){}, async dispose(){},
    });
    const directory = createManagedStdioDirectory('claude','Claude',{listSessions:async()=>[],createSession:async()=>native(),
      ...(declared ? {descriptor: {behaviour}} : {}),
      resumeSession:async()=>{opens++;return native();},
      nativeWriters: async () => writers,
      async endNativeWriters(_id: string, generation: string, graceMs: number) { if (endError) throw endError; ended.push(`${generation}:${graceMs}`); writers = undefined; }},
      [], {root, terminateGraceMs: 25});
    return {directory, root, ended, get opens() { return opens; }, failEnding(error: Error) { endError = error; }, key: {root, providerId: 'claude', sessionId: 'session'}};
  }
  it('asks the person to take over before it opens the session, and starts nothing', async () => {
    const f = await fixture();
    try {
      await expect(f.directory.open('session')).rejects.toMatchObject({code: 'native_session_owned', owner: {kind: 'native_cli', generation: '5a5a5a5a-5a5a-4a5a-8a5a-5a5a5a5a5a5a'}, message: expect.stringContaining('process 4242')});
      expect(f.opens).toBe(0); expect(f.ended).toEqual([]);
    } finally { await f.directory.close(); await rm(f.root,{recursive:true,force:true}); }
  });
  it('ends the terminal once the person agreed, then opens the session', async () => {
    const f = await fixture();
    try {
      const session = await f.directory.open('session', {takeOver: '5a5a5a5a-5a5a-4a5a-8a5a-5a5a5a5a5a5a'});
      await expect(session.sendMessage('after the takeover')).resolves.toBeUndefined();
      expect(f.ended).toEqual(['5a5a5a5a-5a5a-4a5a-8a5a-5a5a5a5a5a5a:25']); expect(f.opens).toBe(1);
    } finally { await f.directory.close(); await rm(f.root,{recursive:true,force:true}); }
  });
  it('refuses a takeover of terminals other than those shown, and ends nothing', async () => {
    const f = await fixture();
    try {
      await expect(f.directory.open('session', {takeOver: '00000000-0000-4000-8000-000000000000'})).rejects.toMatchObject({code: 'native_owner_changed'});
      expect(f.ended).toEqual([]); expect(f.opens).toBe(0);
    } finally { await f.directory.close(); await rm(f.root,{recursive:true,force:true}); }
  });
  it('reports a terminal that cannot be ended, and opens nothing', async () => {
    const f = await fixture(); f.failEnding(Object.assign(new Error('A terminal process is still running after it was killed.'), {code: 'native_stop_unconfirmed'}));
    try {
      await expect(f.directory.open('session', {takeOver: '5a5a5a5a-5a5a-4a5a-8a5a-5a5a5a5a5a5a'})).rejects.toMatchObject({code: 'native_stop_unconfirmed'});
      expect(f.opens).toBe(0);
    } finally { await f.directory.close(); await rm(f.root,{recursive:true,force:true}); }
  });
  it('does not look for terminals when the adapter does not declare that a process list shows them', async () => {
    const f = await fixture(false);
    try { await f.directory.open('session'); expect(f.opens).toBe(1); }
    finally { await f.directory.close(); await rm(f.root,{recursive:true,force:true}); }
  });
  it('leaves a session held by a CLI of the Controller\'s own command line to the ownership record', async () => {
    const f = await fixture();
    let cli: Awaited<ReturnType<typeof acquireNativeSession>> | undefined;
    try {
      cli = await acquireNativeSession({...f.key, kind: 'native_cli'}); cli.activate(async () => 'requested');
      await expect(f.directory.open('session')).rejects.toMatchObject({code: 'native_session_owned', owner: {generation: cli.generation}});
      expect(f.ended).toEqual([]);
    } finally { await cli?.release(); await f.directory.close(); await rm(f.root,{recursive:true,force:true}); }
  });
});

describe('a takeover whose stop is held up by closing the Relay agent', () => {
  it('counts the close of the agent in the stop deadline, so a process that does not exit is still ended firmly', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arc-stdio-agent-'));
    const key = {root, providerId: 'claude', sessionId: 'session'};
    let exit!: () => void; const exited = new Promise<void>(resolve => { exit = resolve; }); let hung = true; const terminated: number[] = [];
    const native = (): AgentSession => ({
      capabilities:{history:true,sendMessage:true,steer:false,cancel:false,readResource:false,interactions:{question:false,planApproval:false,toolApproval:false}},
      async *observe(){yield {type:'history_boundary'};},
      async runtimeInfo(){return {providerId:'claude',sessionId:'session',status:'idle',persistence:{providerId:'claude',sessionId:'session',opaque:'{}'}};},
      async sendMessage(){}, async respondToInteraction(){}, async dispose(){ if (hung) await exited; },
    });
    const directory = createManagedStdioDirectory('claude','Claude',{listSessions:async()=>[],createSession:async()=>native(),resumeSession:async()=>native(),releaseSession:async()=>{},
      async terminateSession(_id: string, graceMs: number) { terminated.push(graceMs); hung = false; exit(); return 'killed' as const; }}, [], {root, terminateAfterMs: 40, terminateGraceMs: 20, stopDeadlineMs: 2000});
    // The Relay's agent is closed from the handoff handler; closing it disposes the session, as the real one does.
    let session: AgentSession | undefined;
    directory.setSessionHandoffHandler!(async () => { await session!.dispose(); });
    let cli: Awaited<ReturnType<typeof acquireNativeSession>> | undefined;
    try {
      session = await directory.open('session');
      const prior = await inspectNativeOwner(key);
      cli = await acquireNativeSession({...key, kind:'native_cli', takeOver: prior!.generation, requestTimeoutMs: 3000});
      expect(cli.previousOutcome).toBe('forced'); expect(terminated).toEqual([20]);
    } finally { exit(); await cli?.release(); await directory.close().catch(() => undefined); await rm(root,{recursive:true,force:true}); }
  }, 10000);
});
