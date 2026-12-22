import { spawn } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';

const cli = 'node_modules/@orchardworks/agent-remote-controller/dist/cli.js';
const status = { version: '0.3.66', operationId: 'first-activation', phase: 'restarting', updatedAt: 10 };

it.each(['early-exit', 'tagged-exit', 'pointer', 'committed'])('selects the last confirmed package after %s', async scenario => {
  const root = await mkdtemp(join(tmpdir(), 'launcher-recovery-'));
  const updates = join(root, 'controller-updates');
  const launcher = join(root, 'launcher.mjs');
  const tagged = scenario === 'tagged-exit';
  const early = tagged || scenario === 'early-exit';
  const activation = tagged ? { installationId: 'fixture', clean: false, dispatched: true } : undefined;
  const committed = scenario === 'committed';
  try {
    await cp(new URL('../../../scripts/controller-launcher.mjs', import.meta.url), launcher);
    for (const version of ['0.3.65', '0.3.66']) {
      const target = join(updates, 'packages', version, cli);
      await mkdir(join(target, '..'), { recursive: true });
      await writeFile(target, `
        const fs = require('node:fs'), state = process.env.AGENT_HOST_STATE_DIR;
        const path = state + '/controller-updates/status.json';
        fs.appendFileSync(state + '/starts', '${version}\\n');
        if (${early} && !fs.existsSync(path)) {
          fs.writeFileSync(path, JSON.stringify(${JSON.stringify({ ...status, activation })}));
          process.on('message', m => { if (m.type === 'controller-shutdown') process.exit(0); });
          process.send({ type: 'controller-update', version: '0.3.66', operationId: ${JSON.stringify(tagged ? status.operationId : undefined)} });
          setTimeout(() => process.exit(11), 3000);
        } else if (${early && version === '0.3.66'}) {
          process.send({ type: 'controller-ready', version: '0.3.66' });
          setTimeout(() => process.exit(42), 150);
        } else process.exit(0);
      `);
    }
    await writeFile(join(updates, 'current.json'), JSON.stringify({ version: early ? '0.3.65' : '0.3.66' }));
    if (!early) {
      await writeFile(join(updates, 'activation.json'), JSON.stringify({ version: status.version, savedVersion: '0.3.65', operationId: status.operationId }));
      await writeFile(join(updates, 'status.json'), JSON.stringify({ ...status, phase: committed ? 'succeeded' : 'restarting' }));
    }
    const child = spawn(process.execPath, [launcher, 'foreground'], {
      env: { HOME: root, AGENT_HOST_STATE_DIR: root, SystemRoot: process.env.SystemRoot }, timeout: 6000, stdio: 'ignore',
    });
    expect((await once(child, 'close'))[0]).toBe(0);
    expect((await readFile(join(root, 'starts'), 'utf8')).trim().split('\n')).toEqual(
      early ? ['0.3.65','0.3.66','0.3.65'] : [committed ? '0.3.66' : '0.3.65']);
    expect(JSON.parse(await readFile(join(updates, 'status.json'), 'utf8'))).toMatchObject({
      operationId: status.operationId, phase: committed ? 'succeeded' : 'failed',
    });
    expect(JSON.parse(await readFile(join(updates, 'current.json'), 'utf8')).version).toBe(committed ? '0.3.66' : '0.3.65');
    await expect(readFile(join(updates,'activation.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  } finally { await rm(root, { recursive:true, force:true, maxRetries:3 }); }
}, 9000);
