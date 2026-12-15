import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { chmod, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { packageManager } from './lib/package-manager.mjs';
import { controllerBuildProvenance } from './lib/build-provenance.mjs';

const root = resolve(import.meta.dirname, '..');
const exec = promisify(execFile);
const args = process.argv.slice(2);
if (args.length && !(args.length === 2 && args[0] === '--out-dir')) throw new Error('Usage: node scripts/build-agent-host.mjs [--out-dir PATH]');
const output = resolve(args[1] ?? join(root, 'dist/agent-remote-controller'));
const readJson = async path => JSON.parse(await readFile(path, 'utf8'));
const manifest = await readJson(join(root, 'packages/agent-controller/package.json'));
const sdkDependencies = {};
for (const provider of ['claude', 'copilot', 'opencode', 'pi']) {
  const { dependencies } = await readJson(join(root, `packages/agent-provider-${provider}/package.json`));
  for (const [name, version] of Object.entries(dependencies)) {
    if (!version.startsWith('workspace:')) sdkDependencies[name] = version;
  }
}
console.log('Building Agent Host and its workspace dependencies...');
await exec(...packageManager('pnpm', ['--filter', '@orchardworks/agent-remote-controller...', 'run', 'build']), { cwd: root, timeout: 180000, maxBuffer: 8 * 1024 * 1024 });
const require = createRequire(join(root, 'packages/agent-remote-lab/package.json'));
const { build } = require('esbuild');
const stage = await mkdtemp(join(tmpdir(), 'agent-host-package-'));
try {
  await build({
    entryPoints: { cli: join(root, 'packages/agent-controller/src/cli.ts'), 'catalog-worker': join(root, 'packages/agent-provider-claude/src/catalog-worker.ts') },
    outdir: join(stage, 'dist'), bundle: true, platform: 'node', format: 'esm', target: 'node22',
    external: [...Object.keys(sdkDependencies), 'bufferutil', 'utf-8-validate'],
    banner: { js: 'import { createRequire as agentHostCreateRequire } from "node:module"; const require = agentHostCreateRequire(import.meta.url);' },
  });
  await cp(join(root, 'packages/agent-provider-opencode/dist/bridge-plugin.mjs'), join(stage, 'dist/bridge-plugin.mjs'));
  // Session skills, in the Claude Code plugin layout, next to the bundle that locates them.
  await cp(join(root, 'packages/agent-controller/skills'), join(stage, 'dist/skills'), { recursive: true });
  await chmod(join(stage, 'dist/cli.js'), 0o755);
  const launcherSource = await readFile(join(root, 'scripts/controller-launcher.mjs'), 'utf8');
  const launcherStamp = '/* launcher-version */ undefined';
  if (launcherSource.split(launcherStamp).length !== 2) throw new Error('The launcher version stamp is missing.');
  await writeFile(join(stage, 'dist/launcher.js'), launcherSource.replace(launcherStamp, JSON.stringify(manifest.version)));
  await chmod(join(stage, 'dist/launcher.js'), 0o755);
  await writeFile(join(stage, 'package.json'), JSON.stringify({
    name: manifest.name, version: manifest.version,
    repository: { type: 'git', url: 'git+https://github.com/xuangong/agent-remote-control.git', directory: 'packages/agent-controller' },
    publishConfig: { access: 'public', registry: 'https://registry.npmjs.org/' },
    description: 'Agent Remote Controller CLI: connect local Codex, Claude Code, Copilot, OpenCode and pi to a Relay.',
    type: 'module', bin: { 'agent-remote-controller': 'dist/launcher.js' }, engines: { node: '>=22' }, os: ['darwin', 'linux', 'win32'],
    files: ['dist', 'README.md', 'licenses', 'NOTICE', 'build-info.json'],
    dependencies: sdkDependencies, bundleDependencies: Object.keys(sdkDependencies).sort(),
  }, null, 2) + '\n');
  // The package carries its dependency tree, so installing it (first install or update) fetches nothing from a registry.
  // Optional platform packages stay out: the Claude runtime is never used, and an update carries the Host's Copilot runtime forward.
  console.log('Installing the bundled dependencies...');
  await exec(...packageManager('npm', ['install', '--omit=optional', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', '--no-package-lock']),
    { cwd: stage, timeout: 600000, maxBuffer: 8 * 1024 * 1024 });
  // Koffi is the Copilot SDK's foreign-function binding for running the CLI inside this process; the provider runs the CLI over stdio
  // and never loads it. Its prebuilt binaries are platform packages, so a bundled copy would try to compile itself at install.
  await rm(join(stage, 'node_modules/koffi'), { recursive: true, force: true });
  // The Copilot CLI's native runtime is a platform package of several hundred megabytes. A first install fetches the one for its
  // platform as an optional dependency; an update installs offline and copies the running installation's runtime.
  // The bundled loader no longer declares them itself: npm counts a package that a bundled one depends on as part of the bundle,
  // and in a global install, where it lands inside this package, it would leave that package's directory empty.
  const copilotManifest = join(stage, 'node_modules/@github/copilot/package.json');
  const copilot = await readJson(copilotManifest);
  const packageJson = await readJson(join(stage, 'package.json'));
  packageJson.optionalDependencies = copilot.optionalDependencies;
  delete copilot.optionalDependencies;
  await writeFile(copilotManifest, JSON.stringify(copilot, null, 2) + '\n');
  await writeFile(join(stage, 'package.json'), JSON.stringify(packageJson, null, 2) + '\n');
  const provenance = await controllerBuildProvenance(root);
  await writeFile(join(stage, 'build-info.json'), JSON.stringify({ version: manifest.version, ...provenance,
    builtAt: new Date().toISOString(), dependencies: sdkDependencies }, null, 2) + '\n');
  await cp(join(root, 'packages/agent-controller/README.md'), join(stage, 'README.md'));
  await cp(join(root, 'NOTICE.md'), join(stage, 'NOTICE'));
  await mkdir(join(stage, 'licenses/codex'), { recursive: true });
  for (const name of ['LICENSE', 'NOTICE']) await cp(join(root, 'packages/agent-provider-codex', name), join(stage, 'licenses/codex', name));
  await mkdir(output, { recursive: true });
  const { stdout } = await exec(...packageManager('npm', ['pack', '--offline', '--ignore-scripts', '--json', '--pack-destination', output]), { cwd: stage, timeout: 60000 });
  const [{ filename }] = JSON.parse(stdout);
  console.log(`Agent Host package: ${join(output, filename)}`);
  console.log(`Install: npm install -g ${join(output, filename)} --registry=https://mirrors.cloud.tencent.com/npm/`);
} finally { await rm(stage, { recursive: true, force: true }); }
