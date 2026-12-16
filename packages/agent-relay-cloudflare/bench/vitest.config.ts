import { defineConfig } from 'vitest/config';
import { workspaceSource } from '../../../scripts/lib/workspace-source.mjs';

// The Relay load model (`load-model.bench.ts`): a measurement, not a test; run by hand with
// `pnpm --dir packages/agent-relay-cloudflare exec vitest run --config bench/vitest.config.ts` under Node 22.
export default defineConfig({
  plugins: [workspaceSource()],
  test: { include: ['bench/**/*.bench.ts'], testTimeout: 1_800_000, hookTimeout: 120_000, pool: 'forks', fileParallelism: false },
});
