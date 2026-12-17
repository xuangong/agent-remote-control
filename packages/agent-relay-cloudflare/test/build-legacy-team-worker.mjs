// Optional cross-version rehearsal. Build an isolated format-4 fixture using the legacy checkout's own sources.
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [root, output] = process.argv.slice(2);
if (!root || !output) throw Error('Supply the legacy checkout root and a disposable output filename.');
const { workspaceSourceEsbuild } = await import(pathToFileURL(resolve(root, 'scripts/lib/workspace-source.mjs')));
await build({
  stdin: {
    resolveDir: resolve(root, 'packages/agent-relay-cloudflare'),
    loader: 'ts',
    contents: `
      import worker, { RelayObject as Previous } from './src/worker.ts';
      import { SqliteRelayStore } from './src/storage.ts';
      export class RelayObject extends Previous {
        constructor(context, env) {
          super(context, env);
          this.storage = context.storage;
          this.auth = { origin: env.AGENT_REMOTE_RELAY_URL, issuer: env.AGENT_REMOTE_ISSUER, secret: env.AGENT_REMOTE_SIGNING_SECRET };
        }
        async fetch(request) {
          const path = new URL(request.url).pathname;
          if (path === '/_fixture/codec/snapshot') return Response.json(new SqliteRelayStore(this.storage, this.auth).initial);
          if (path === '/_fixture/codec/seed') {
            await new SqliteRelayStore(this.storage, this.auth).commit(await request.json());
            return new Response('ok');
          }
          return super.fetch(request);
        }
      }
      export default worker;
    `,
  },
  outfile: output, bundle: true, format: 'esm', platform: 'browser',
  conditions: ['workerd', 'worker', 'import'], mainFields: ['browser', 'module', 'main'],
  external: ['node:*', 'cloudflare:*'], plugins: [workspaceSourceEsbuild()],
});
