// Temporary CLI for the loopback drill. Only package installation and release discovery are fixtures.
import { spawn } from 'node:child_process';
import { appendFile, cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
const stateDir = process.env.AGENT_HOST_STATE_DIR;
const { key, url, old, current, release, source, installationId, block } = JSON.parse(await readFile(join(stateDir, 'fixture.json')));
const updated = process.argv[1].includes('/' + release.version + '/');
const root = (updated ? current : old) + '/packages/agent-controller/dist/';
const { createAgentHost } = await import(root + 'host.js');
const { requestLauncherRestart } = await import(root + 'controller-update.js');
const { ownerKeyAtStartup } = await import(root + 'local-owner-key.js');
const pin = await ownerKeyAtStartup(stateDir);
const version = updated ? release.version : source.version;
const identity = { platform: 'darwin', arch: 'arm64', nodeMajor: 22, remoteUpdate: true,
  version, revision: updated ? release.revision : source.revision };
const host = createAgentHost({
  registrations: [], name: 'first', installationId, providerEnabled: name => name === 'codex',
  uplink: { url, remoteKey: key },
  controller: { identity, stateDir, release: async () => release, restart: requestLauncherRestart,
    async checkOwnerKey() {
      await pin.check();
      if (!block) return;
      const child = spawn(process.execPath, ['-e', `
        const fs = require('node:fs'), root = process.env.AGENT_HOST_STATE_DIR;
        const timer = setInterval(() => {
          if (fs.existsSync(root + '/release-writer')) fs.appendFileSync(root + '/late', 'write');
        }, 25);
        setTimeout(() => process.exit(0), 20000);
        fs.writeFileSync(root + '/writer', String(process.pid));
      `], { stdio: 'ignore' });
      child.unref();
      await new Promise(() => {});
    },
    async install() {
      await appendFile(join(stateDir, 'installs'), version + '\n');
      const dist = join(stateDir, 'controller-updates/packages', release.version, 'node_modules/@orchardworks/agent-remote-controller/dist');
      await mkdir(dist, { recursive: true });
      await cp(process.argv[1], join(dist, 'cli.js'));
    },
  },
});
await host.ready;
await writeFile(join(stateDir, 'controller'), String(process.pid));
process.send({ type: 'controller-ready', version });
