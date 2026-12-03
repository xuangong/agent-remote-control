import {mkdtemp, readdir, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {afterEach, expect, it, vi} from 'vitest';
import {acquireNativeSession, inspectNativeOwner, type NativeSessionLease} from './native-session-owner.js';
const roots: string[] = [], leases: NativeSessionLease[] = [];
afterEach(async () => { await Promise.all(leases.splice(0).map(lease => lease.release())); await Promise.all(roots.splice(0).map(root => rm(root, {recursive:true, force:true}))); });
async function fixture() { const root = await mkdtemp(join(tmpdir(), 'arc-owner-')); roots.push(root); return {root, providerId:'fixture', sessionId:'same-session'}; }
async function acquire(input: Parameters<typeof acquireNativeSession>[0]) { const lease = await acquireNativeSession(input); leases.push(lease); return lease; }
it('fences the former writer before closing, transferring only after release confirmation', async () => {
  const f = await fixture(); const events: string[] = [];
  const old = await acquire({...f, kind:'native_cli'});
  let finish!: () => void; const stopped = new Promise<void>(resolve => {finish=resolve;});
  old.activate(async () => {events.push('interrupt'); await stopped; events.push('released'); return 'requested';});
  await expect(acquire({...f, kind:'controller'})).rejects.toMatchObject({code:'native_session_owned', owner:{kind:'native_cli', generation:old.generation}});
  const opening = acquire({...f, kind:'controller', takeOver:old.generation, requestTimeoutMs:2000});
  const settled = opening.then(() => undefined, () => undefined);
  try {
    await expect.poll(() => events, {timeout:1500}).toEqual(['interrupt']);
    expect(old.active).toBe(false);
  } finally { finish(); await settled; }
  const next = await opening; next.activate(async () => 'requested');
  expect(events).toEqual(['interrupt','released']); expect(next.active).toBe(true);
  await old.release(); expect((await inspectNativeOwner(f))?.generation).toBe(next.generation);
  await expect(acquire({...f, kind:'native_cli', takeOver:old.generation})).rejects.toMatchObject({code:'native_owner_changed'});
}, 5000);
it('admits one successor and does not stop the winner on competing or stale takeover', async () => {
  const f = await fixture(); const old = await acquire({...f,kind:'controller'}); let stops=0;
  old.activate(async () => {stops++; await new Promise(resolve => setTimeout(resolve, 40)); return 'requested';});
  const results = await Promise.allSettled([acquire({...f,kind:'native_cli',takeOver:old.generation}),acquire({...f,kind:'controller',takeOver:old.generation})]);
  expect(results.filter(result=>result.status==='fulfilled')).toHaveLength(1); expect(stops).toBe(1);
}, 5000);
it('rolls a handoff back completely when native release cannot be confirmed, so the owner can be asked again', async () => {
  const f = await fixture(); const old=await acquire({...f,kind:'native_cli'}); let stops=0, confirm=false;
  old.activate(async()=> {stops++; if(!confirm)throw new Error('release not confirmed'); return 'requested';});
  await expect(acquire({...f,kind:'controller',takeOver:old.generation})).rejects.toMatchObject({code:'native_handoff_unknown'});
  expect(old.active).toBe(true); expect((await inspectNativeOwner(f))?.generation).toBe(old.generation);
  await expect(acquire({...f,kind:'controller'})).rejects.toMatchObject({code:'native_session_owned'});
  confirm=true;
  const next=await acquire({...f,kind:'controller',takeOver:old.generation});
  expect(stops).toBe(2); expect(next.previousOutcome).toBe('requested');
}, 5000);
it('gives the stop of the old owner a deadline and rolls the handoff back when it is exceeded', async () => {
  const f = await fixture(); const diagnostics: string[] = [];
  const old=await acquire({...f,kind:'controller',stopDeadlineMs:50,onDiagnostic:event=>diagnostics.push(event.event)}); let stops=0, hang=true;
  old.activate(async()=> {stops++; if(hang) await new Promise<never>(()=>{}); return 'requested';});
  await expect(acquire({...f,kind:'native_cli',takeOver:old.generation})).rejects.toMatchObject({code:'native_stop_unconfirmed'});
  expect(old.active).toBe(true); expect((await inspectNativeOwner(f))?.generation).toBe(old.generation);
  expect(diagnostics).toEqual(['native_handoff_started','native_handoff_failed']);
  hang=false;
  const next=await acquire({...f,kind:'native_cli',takeOver:old.generation});
  expect(stops).toBe(2); expect(next.previousOutcome).toBe('requested'); expect(old.active).toBe(false);
}, 5000);
it('tells the requester the reason code of a refusal and what it means', async () => {
  const f = await fixture(); const old=await acquire({...f,kind:'controller',stopDeadlineMs:30});
  old.activate(async()=> new Promise<never>(()=>{}));
  const stuck=await acquire({...f,kind:'native_cli',takeOver:old.generation}).catch(error=>error as Error);
  expect(stuck.message).toMatch(/native_stop_unconfirmed/); expect(stuck.message).toMatch(/could not be stopped/i);
  const gone=await fixture(); const holder=await acquire({...gone,kind:'native_cli'}); holder.activate(async()=>'requested');
  const changed=await acquire({...gone,kind:'controller',takeOver:'00000000-0000-4000-8000-000000000000'}).catch(error=>error as Error);
  expect(changed).toMatchObject({code:'native_owner_changed'}); expect(changed.message).toMatch(/changed/i);
}, 5000);
it('records requested and forced transfers without exposing management credentials', async()=> {
  const f=await fixture(); const diagnostics: unknown[]=[];
  const old=await acquire({...f,kind:'native_cli',onDiagnostic:event=>diagnostics.push(event)}); old.activate(async()=> 'forced');
  const next=await acquire({...f,kind:'controller',takeOver:old.generation});
  expect(next.previousOutcome).toBe('forced');
  expect(diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({event:'native_handoff_completed',outcome:'forced'})]));
  expect(JSON.stringify(diagnostics)).not.toMatch(/token|port/);
},5000);

it('rejects unauthenticated loopback takeover without interrupting its owner',async()=>{
  const {readdir,readFile}=await import('node:fs/promises');
  const f=await fixture();let interrupted=false;
  const owner=await acquire({...f,kind:'native_cli'});owner.activate(async()=>{interrupted=true;return 'requested';});
  const files=await readdir(f.root);const record=JSON.parse(await readFile(join(f.root,files[0]!),'utf8'));
  const response=await fetch(`http://127.0.0.1:${record.port}/takeover`,{method:'POST',body:'{}',signal:AbortSignal.timeout(1000)});
  expect(response.status).toBe(403);expect(interrupted).toBe(false);expect(owner.active).toBe(true);
},5000);

it('classifies a dead owner as unexpected and reclaims only the ARC reservation',async()=>{
  const {spawn}=await import('node:child_process');const {resolve}=await import('node:path');const {pathToFileURL}=await import('node:url');
  const f=await fixture();const events:unknown[]=[];
  const script=`import {acquireNativeSession} from ${JSON.stringify(pathToFileURL(resolve('dist/native-session-owner.js')).href)}; const lease=await acquireNativeSession(${JSON.stringify({...f,kind:'native_cli'})});lease.activate(async()=> 'requested');console.log('ready');`;
  const child=spawn(process.execPath,['--input-type=module','-e',script],{stdio:['ignore','pipe','pipe']});
  try {
    await new Promise<void>((resolve,reject)=>{child.stdout.once('data',()=>resolve());child.once('error',reject);child.once('exit',()=>reject(new Error('Child exited before claiming ownership.')));});
    await new Promise<void>(resolve=>{child.once('exit',()=>resolve());child.kill('SIGKILL');});
    const next=await acquire({...f,kind:'controller',onDiagnostic:event=>events.push(event)});
    next.activate(async()=> 'requested');
    expect(events).toContainEqual(expect.objectContaining({event:'native_owner_exited',outcome:'unexpected'}));
  }finally {if(child.exitCode===null)child.kill('SIGKILL');}
},5000);

it('does not strand a successor reservation when release completes after the request deadline',async()=>{
  const f=await fixture();const events:string[]=[];let released=false;
  let entered!:()=>void, finish!:()=>void, cleaned!:()=>void;
  const stopEntered=new Promise<void>(resolve=>{entered=resolve;});
  const stopAllowed=new Promise<void>(resolve=>{finish=resolve;});
  const transferCleaned=new Promise<void>(resolve=>{cleaned=resolve;});
  const old=await acquire({...f,kind:'native_cli',onDiagnostic:event=>{
    events.push(event.event);if(event.event==='native_handoff_failed')cleaned();
  }});
  old.activate(async()=>{entered();await stopAllowed;released=true;return 'requested';});
  // Expire the request only after the real HTTP handler has begun native release.
  const deadline=new AbortController();
  const timeout=vi.spyOn(AbortSignal,'timeout').mockReturnValueOnce(deadline.signal);
  const opening=acquire({...f,kind:'controller',takeOver:old.generation,requestTimeoutMs:25})
    .then(lease=>({lease}),error=>({error}));
  try {
    await stopEntered;expect(timeout).toHaveBeenCalledWith(25);
    deadline.abort(new DOMException('The request deadline expired.','TimeoutError'));
    expect(await opening).toMatchObject({error:{code:'native_handoff_unknown'}});
    expect(old.active).toBe(false);expect(released).toBe(false);
    expect((await inspectNativeOwner(f))?.generation).toBe(old.generation);
    expect((await readdir(f.root)).filter(name=>name.includes('.reservation-'))).toEqual([]);
    finish();await transferCleaned;
    expect(released).toBe(true);expect(await inspectNativeOwner(f)).toBeUndefined();
    expect(events).toEqual(['native_handoff_started','native_handoff_failed']);
    const next=await acquire({...f,kind:'controller'});next.activate(async()=> 'requested');expect(next.active).toBe(true);
    await old.release();expect((await inspectNativeOwner(f))?.generation).toBe(next.generation);
  } finally {deadline.abort();finish();await opening;timeout.mockRestore();}
},5000);
