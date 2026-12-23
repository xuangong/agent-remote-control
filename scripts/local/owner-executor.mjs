// Exercise the installed CLI across process death. The private socket belongs to this drill only.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../owner-release.mjs', import.meta.url));

export async function ownerExecutor(t, root, plan, dispatch) {
  const directory = join(root, 'owner');
  await mkdir(directory, { mode: 0o700 });
  const planPath = join(directory, 'plan');
  await writeFile(planPath, JSON.stringify(plan));
  const socketPath = join(directory, 'control');
  assert.ok(Buffer.byteLength(socketPath) < 104);
  await writeFile(join(directory, 'driver'), `#!${process.execPath}
const socket = require('node:net').connect('control');
socket.on('connect', () => socket.write(require('node:fs').readFileSync(0, 'utf8') + '\\n'));
socket.pipe(process.stdout);
socket.setTimeout(55000, () => process.exit(1));
`, { mode: 0o700 });
  const service = createServer(socket => {
    let buffer = '';
    socket.on('error', () => socket.destroy());
    socket.on('data', chunk => {
      buffer += chunk;
      if (!buffer.endsWith('\n')) return;
      socket.pause();
      dispatch(JSON.parse(buffer)).then(result => socket.end(JSON.stringify(result)), error => {
        t.diagnostic(error.stack);
        socket.destroy();
      });
    });
  });
  service.listen(socketPath);
  await once(service, 'listening');
  t.after(() => service.close());
  function start(command) {
    const child = spawn(process.execPath, [cli, command, directory, ...(command === 'init' ? [planPath] : [])],
      { stdio: ['ignore', 'pipe', 'pipe'], timeout: 85000, killSignal: 'SIGKILL' });
    let output = '', error = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { error += chunk; });
    const closed = once(child, 'close');
    return {
      async kill() {
        assert.ok(child.kill('SIGKILL'));
        assert.equal((await closed)[1], 'SIGKILL');
      },
      async read(expected) {
        const [code] = await closed;
        assert.equal(code, expected, error + output.slice(-600));
        return JSON.parse(output);
      },
    };
  }
  const run = (command, expected = 0) => start(command).read(expected);
  await run('init');
  return { start, run };
}
