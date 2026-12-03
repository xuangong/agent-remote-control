import {mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {expect, it} from 'vitest';
import {acquireNativeSession, inspectNativeOwner} from './native-session-owner.js';
import {runManagedStdioCommand} from './stdio-command.js';

it('ends a terminal CLI that ignores the stop request with SIGKILL, so a web takeover completes as forced', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'arc-command-'));
  const script = join(profile, 'stubborn-cli.mjs');
  const ready = join(profile, 'ignoring-sigterm');
  // The stub says when it ignores SIGTERM, so the takeover never signals it before then.
  await writeFile(script, `import {writeFileSync} from 'node:fs';process.on('SIGTERM',()=>{});writeFileSync(${JSON.stringify(ready)},'');setInterval(()=>{},1000);`);
  const key = {root: join(await realpath(profile), '.arc-session-owners'), providerId: 'claude', sessionId: 'session-under-takeover'};
  const running = runManagedStdioCommand({providerId: 'claude', executable: script, profile, env: process.env, nativeArgs: [], resume: key.sessionId,
    takeover: false, verifyReleased: async () => {}, killAfterMs: 100});
  try {
    await expect.poll(() => inspectNativeOwner(key), {timeout: 3000}).toMatchObject({kind: 'native_cli'});
    await expect.poll(() => readFile(ready).then(() => true, () => false), {timeout: 3000}).toBe(true);
    const owner = await inspectNativeOwner(key);
    const web = await acquireNativeSession({...key, kind: 'controller', takeOver: owner!.generation, requestTimeoutMs: 5000});
    try { expect(web.previousOutcome).toBe('forced'); } finally { await web.release(); }
    expect(await running).toBe(0);
  } finally { await rm(profile, {recursive: true, force: true}); }
}, 10000);
