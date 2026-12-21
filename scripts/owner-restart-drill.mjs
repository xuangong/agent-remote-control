// Synthetic daemon and loopback transport only. Never inherit the operator environment.
import { test } from 'node:test';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { createConnection } from 'node:net';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { createRequire } from 'node:module';
import { generateKeyPairSync, sign, createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { localCommand } from '../packages/agent-controller/dist/command-client.js';
import { summarize } from './team-owner-review.mjs';
import { begin, createRelease, finish } from './lib/owner-release.mjs';
import { ownerEvidence, repairApproval } from './lib/owner-restart-evidence.mjs';
const { WebSocketServer } = createRequire(resolve('packages/agent-controller/package.json'))('ws');
const publicSetting = k => k.publicKey.export({type:'spki',format:'der'}).toString('base64');
const digest = text => createHash('sha256').update(text).digest('hex');
const keypair = () => generateKeyPairSync('ed25519');
const host = 'synthetic-local-156';
const windows = process.platform === 'win32';
const platformEnv = root => windows ? { SystemRoot: process.env.SystemRoot, USERPROFILE: root, APPDATA: root,
  LOCALAPPDATA: root, TEMP: root, TMP: root, AGENT_HOST_SUPERVISOR: 'windows' }
  : process.platform === 'darwin' ? { AGENT_HOST_LAUNCHD: '1' } : { AGENT_HOST_SUPERVISOR: 'systemd' };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function removeFixtureDir(dir) {
  const retryable = new Set(['EBUSY', 'EPERM', 'ENOTEMPTY']);
  let lastError;
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      await rm(dir, { recursive: true, force: true });
      return;
    } catch (error) {
      lastError = error;
      if (!windows || !retryable.has(error?.code) || attempt === 5) throw error;
      await sleep(150 * (attempt + 1));
    }
  }
  throw lastError;
}
const start = async (root, port) => {
  const child = spawn(process.execPath,[resolve('packages/agent-controller/dist/cli.js'),'_serve'],{
    cwd:root, stdio:['ignore','ignore','ignore','ipc'], windowsHide:true,
    env:{HOME:root, TMPDIR:root, PATH: '/usr/bin:/bin', AGENT_HOST_WORKSPACE:root, AGENT_HOST_STATE_DIR:root,
      AGENT_HOST_CODEX_ONLY:'1',AGENT_HOST_PROVIDERS:'codex',AGENT_HOST_CODEX:join(root,'codex.cjs'),
      AGENT_HOST_CODEX_AUTO_START:'0',AGENT_HOST_CODEX_USER_SKILLS:'0',
      AGENT_HOST_OPENCODE_AUTO_START:'0',AGENT_HOST_SERVER:'http://127.0.0.1:'+port,
      AGENT_HOST_REMOTE_KEY:'synthetic-loopback', AGENT_HOST_MANAGED_UPDATES:'1',
      ...platformEnv(root)}
  });
  const exit = once(child,'exit');
  const terminate = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    if (windows) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    else child.kill('SIGKILL');
    await exit;
  };
  try {
    const ready = await Promise.race([once(child,'message',{signal:AbortSignal.timeout(10000)}),exit]);
    assert.equal(ready[0]?.type,'controller-ready');
    const daemon=JSON.parse(await readFile(join(root,'daemon.json'),'utf8'));
    assert.equal(daemon.pid,child.pid);
    const send = payload => new Promise((resolve,reject)=>{
      const socket=createConnection(daemon.socket);
      let response='';
      socket.setTimeout(3000,()=>socket.destroy(Error('timeout')));
      socket.on('error',reject);
      socket.on('connect',()=>{
        const text=JSON.stringify({...payload,token:daemon.token});
        if(windows)socket.write(text+'\n');
        else socket.end(text);
      });
      socket.on('data',chunk=>{response+=chunk;});
      socket.on('end',()=>{try{resolve(JSON.parse(response));}catch{reject(Error('reply'));}});
    });
    return {pid:child.pid, send, async stop(){
      if(child.connected) child.send({type:'controller-shutdown'});
      const timer=setTimeout(()=>{
        if (windows) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
        else child.kill('SIGKILL');
      }, 4500);
      try {assert.equal((await exit)[0],0);}finally{clearTimeout(timer);}
    }};
  } catch(error) {await terminate();throw error;}
};

test('independent owner repair while the daemon is offline restores signed local management after restart', async () => {
  const server=new WebSocketServer({host:'127.0.0.1',port:0});
  await once(server,'listening');
  let installation;
  server.on('connection',socket=>socket.on('message',raw=>{
    const message=JSON.parse(String(raw));
    if(message.type!=='register')return;
    installation ??=message.installationId;
    assert.equal(message.installationId,installation);
    socket.send(JSON.stringify({uplinkVersion:2,type:'registered',hostId:host,pairingPurpose:'host-only',heartbeat:{intervalMs:30000,timeoutMs:10000}}));
  }));
  const root=await mkdtemp(join(windows ? tmpdir() : '/tmp','owner-test-'));
  const supervisor=await mkdtemp(join(tmpdir(),'repair-test-'));
  const setting=join(root,'owner-public-key.spki');
  const owner=keypair(), recovery=keypair();
  const request={command:'team-status'};
  const signer = key => async line=>{
    const [domain,id,nonce,command]=JSON.parse(line);
    assert.equal(domain,'arc-local-host-v1');
    assert.equal(id,installation);
    assert.deepEqual(command,request);
    assert.ok(nonce);
    return sign(null,Buffer.from(line),key.privateKey).toString('base64');
  };
  const approve=signer(owner);
  const boot=async()=>start(root,server.address().port);
  const check = key => spawnSync(process.execPath,[resolve('packages/agent-controller/dist/cli.js'),'owner-key-check',
    digest(Buffer.from(publicSetting(key),'base64'))], {timeout:10000, cwd:root, windowsHide:true,
    env:{...platformEnv(root), HOME:root, AGENT_HOST_STATE_DIR:root}}).status;
  let daemon;
  try {
    await writeFile(join(root,'codex.cjs'),"console.log('codex-cli 0.155.0');");
    await writeFile(setting,publicSetting(owner),{mode:0o600});
    assert.equal(check(owner),0);
    daemon=await boot();
    const original=daemon.pid;
    assert.equal((await daemon.send({action:'controller-info'})).ownerKeyReady,true);
    const rotated=keypair();
    await writeFile(setting,publicSetting(rotated));
    assert.notEqual(check(owner),0);
    assert.equal((await daemon.send({action:'controller-info'})).ownerKeyReady,false);
    assert.equal((await localCommand('host',request,daemon.send,signer(rotated))).error.code,'forbidden');
    assert.equal((await localCommand('host',request,daemon.send,approve)).result.hostId,host);
    await daemon.stop(); daemon=undefined;
    daemon=await boot();
    assert.equal((await localCommand('host',request,daemon.send,approve)).error.code,'forbidden');
    assert.equal((await localCommand('host',request,daemon.send,signer(rotated))).result.hostId,host);
    assert.equal((await daemon.send({action:'controller-info'})).ownerKeyReady,true);
    const outstanding=await daemon.send({action:'owner-challenge'});
    assert.ok(outstanding.result?.nonce);
    await daemon.stop(); daemon=undefined;
    await rm(setting);
    assert.notEqual(check(owner),0);
    daemon=await boot();
    const broken=daemon.pid;
    assert.notEqual(original,broken);
    assert.equal((await localCommand('host',request,daemon.send,approve)).error.code,'forbidden');
    assert.ok((await localCommand('host',{command:'read'},daemon.send,approve)).result.host);
    await daemon.stop(); daemon=undefined;
    // Independent fixture launcher, no target process or Team API required.
    const registration = id => digest(JSON.stringify([id]));
    const release = createRelease({releaseId:'offline-fixture',targetCommit:'a'.repeat(40),
      hosts:[{host:registration(host),installation:registration(installation),generation:2,baselineCommit:'b'.repeat(40)}]},'c'.repeat(64));
    const attempt = begin(release,'recover');
    const context = { request:attempt, startedAt:Date.now() };
    const authority = keypair(), management = keypair();
    const ports = {
      active:async()=>context, now:Date.now,
      publicKeys:{ownerAuthorized:authority.publicKey, managementAfterRestart:management.publicKey, recoveryAfterRestart:recovery.publicKey},
      retain:async(name,bytes)=>{
        const path=join(supervisor,name);
        try { await writeFile(path,bytes,{flag:'wx',mode:0o600}); }
        catch(error){ if(error.code!=='EEXIST')throw error; }
        return readFile(path);
      },
    };
    function report(role,result,signer) {
      const at=Date.now();
      const body={domain:'arc-release-owner-v1',request:attempt,role,at,result};
      if(role!=='ownerAuthorized') Object.assign(body,{previousBoot:context.previousBoot,currentBoot:context.currentBoot});
      return {body,at,signature:sign(null,Buffer.from(JSON.stringify(body)),signer.privateKey)};
    }
    const wrong=report('ownerAuthorized','owner-approved-attempt',owner);
    assert.equal((await repairApproval(attempt,wrong,ports)).failureReason,'invalid-owner-report');
    const authorization=report('ownerAuthorized','owner-approved-attempt',authority);
    assert.equal((await repairApproval(attempt,authorization,ports)).failureReason,null);
    await writeFile(setting,publicSetting(owner),{flag:'wx',mode:0o600});
    daemon=await boot();
    assert.notEqual(daemon.pid,broken);
    assert.equal((await daemon.send({action:'controller-info'})).ownerKeyReady,true);
    const {result}=await localCommand('host',request,daemon.send,approve);
    assert.equal(result?.hostId,host);
    const summary=summarize(result,host,'synthetic-review',Date.now());
    assert.equal(summary.observation,'local-inventory');
    assert.deepEqual(summary.isolated,[]);
    context.previousBoot='fixture-boot-'+broken;
    context.currentBoot='fixture-boot-'+daemon.pid;
    assert.equal(await readFile(setting,'utf8'),publicSetting(owner));
    const reports={
      ownerAuthorized:authorization,
      managementAfterRestart:report('managementAfterRestart','protected-management-confirmed',management),
      recoveryAfterRestart:report('recoveryAfterRestart','independent-repair-confirmed',recovery),
    };
    const partial=await ownerEvidence(attempt,reports,ports);
    assert.equal(partial.failureReason,null);
    assert.equal(Object.keys(partial.evidence).length,3);
    finish(release,attempt,{...attempt,...partial});
    assert.equal(release.status,'failed');
    assert.equal(release.history.at(-1).failureReason,'missing-reconciled');
    console.log('offline repair verified, three reports retained and checked, missing reconciliation stopped progression');
  }finally{
    if(daemon)await daemon.stop();
    for(const client of server.clients)client.terminate();
    server.close();
    await Promise.all([root,supervisor].map(removeFixtureDir));
  }
});
