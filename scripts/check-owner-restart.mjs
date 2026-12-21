// Cross-platform process deadlines for the isolated owner rehearsal.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
const root = resolve(import.meta.dirname, '..');
const controller = resolve(root, 'packages/agent-controller');
const require = createRequire(resolve(controller, 'package.json'));
function run(cwd, args, timeout) {
  const child = spawnSync(process.execPath, args, { cwd, stdio: 'inherit', timeout, windowsHide: true });
  if (child.error) throw child.error;
  if (child.status !== 0) process.exit(child.status ?? 1);
}
run(controller, [resolve(dirname(require.resolve('vitest/package.json')), 'vitest.mjs'),
  'run', '--testTimeout=10000', '--maxWorkers=1', 'src/local-owner-key.test.ts', 'src/local-owner.test.ts',
  'src/update-command.test.ts', 'src/controller-update.test.ts'], 90000);
run(root, ['--test', '--test-timeout=52000', 'scripts/owner-restart-drill.mjs'], 65000);
