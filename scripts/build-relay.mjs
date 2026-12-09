import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { copyFile, cp, mkdir, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
const root = resolve(import.meta.dirname, '..');
// `--no-package-build` bundles from the package outputs already built (the release gate's smoke beside other tiers: the package
// builds empty their dist directories first, which other tiers read while they run).
if (!process.argv.includes('--no-package-build')) {
  const build = spawn('pnpm', ['--filter', '@orchardworks/agent-remote-lab...', '--filter', '@orchardworks/agent-relay-node...', 'run', 'build'], { cwd: root, stdio: 'inherit' });
  const code = await new Promise((resolve, reject) => { build.once('error', reject); build.once('exit', resolve); });
  if (code !== 0) process.exit(code ?? 1);
}
const require = createRequire(join(root, 'packages/agent-relay-node/package.json'));
const { build: bundle } = require('esbuild');
const output = join(root, 'dist/relay');
await mkdir(output, { recursive: true });
await bundle({ entryPoints: [join(root, 'packages/agent-relay-node/src/gateway.ts')], outfile: join(output, 'gateway.mjs'),
  bundle: true, platform: 'node', format: 'esm', target: 'node22', sourcemap: true,
  external: ['bufferutil', 'utf-8-validate'],
  banner: { js: 'import { createRequire as relayCreateRequire } from "node:module"; const require = relayCreateRequire(import.meta.url);' },
});
await rm(join(output, 'web'), { recursive: true, force: true });
const web = join(root, 'packages/agent-remote-lab/dist');
for (const installer of ['install.sh', 'install.ps1']) await copyFile(join(root, installer), join(web, installer));
await cp(web, join(output, 'web'), { recursive: true });
console.log('Built standalone Relay and Controller artifacts in dist/relay.');
