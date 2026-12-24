// Serve only the pinned GitHub release from the supplied local archive.
import { readFile } from 'node:fs/promises';
const asset = 'orchardworks-agent-remote-controller-0.3.67.tgz';
const release = { asset, version: '0.3.67', revision: '51c093529481d750064ed492051c4589663a3739',
  sha256: 'ad457a883d893e2472fa393fb78bc9eb4da8021b81e28a5a31f2bf4600e994a3',
  nodeMajor: 22, protocolVersion: '1.8.0', platforms: ['darwin-arm64', 'darwin-x64'] };
globalThis.fetch = async input => {
  const url = new URL(input.url ?? input);
  if (url.hostname === 'api.github.com' && url.pathname.endsWith('/tags/controller-v0.3.67')) {
    return Response.json({ tag_name: 'controller-v0.3.67', draft: false, prerelease: false, published_at: '2026-12-23',
      assets: [{ name: 'controller-release.json' }, { name: asset }] });
  }
  if (url.hostname === 'github.com' && url.pathname.endsWith('/controller-v0.3.67/controller-release.json')) return Response.json(release);
  if (url.hostname === 'github.com' && url.pathname.endsWith('/controller-v0.3.67/' + asset)) return new Response(await readFile(process.env.TEST_ARCHIVE));
  throw Error('Unexpected test URL');
};
