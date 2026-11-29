import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { followSession } from '@orchardworks/agent-provider-sdk/conformance';
import { CodexAppServerProvider } from './provider.js';
import { message, startResponsesFixture } from './test-utils/native-responses-fixture.js';

/**
 * The native assumption check of the account's library skills (`pnpm test:native:codex`): a skill placed in `<CODEX_HOME>/skills/arc-<name>/`
 * with the Controller's frontmatter is listed by the installed `codex app-server`, and one removed from the library is no longer listed. It
 * runs against a scripted Responses API in a temporary CODEX_HOME.
 */
const executable = process.env.BORGEE_CODEX_TEST_EXECUTABLE ?? 'codex';
const installed = /codex-cli\s+(\d+\.\d+\.\d+)/.exec(execFileSync(executable, ['--version'], { encoding: 'utf8', timeout: 5000 }))?.[1];
const skill = (name: string) => `---\nname: arc-${name}\ndescription: "Write release notes from merged pull requests."\nmetadata:\n  arc-managed: true\n---\n\n1. List the pull requests.\n`;

describe(`the installed Codex CLI (${installed ?? 'no version'}) and the library skills of its home`, () => {
  it('lists an arc- skill the Host placed in the Codex home, and stops listing it once the Host removed it', async () => {
    const f = await startResponsesFixture((_request, index) => message(`m${index}`, `OK ${index}`));
    const plugin = await mkdtemp(join(tmpdir(), 'codex-library-plugin-'));
    await mkdir(join(plugin, '.claude-plugin'), { recursive: true }); await mkdir(join(plugin, 'skills', 'arc-release-notes'), { recursive: true });
    await writeFile(join(plugin, 'skills', 'arc-release-notes', 'SKILL.md'), skill('release-notes'));
    const provider = new CodexAppServerProvider({ executable, env: f.env, requestTimeoutMs: 20_000 });
    try {
      const session = await provider.createSession({ sessionId: 'library-skills', cwd: f.cwd, model: 'mock-model', hostAccess: { environment: {}, unixSockets: [], skills: plugin } });
      const seen = followSession(session);
      await seen.boundary();
      expect(await readdir(join(f.home, 'skills'))).toContain('arc-release-notes');
      const names = async () => (await session.listCommands!()).map(command => command.id + ' ' + command.name);
      expect((await names()).join('\n')).toContain('arc-release-notes');
      await rm(join(plugin, 'skills', 'arc-release-notes'), { recursive: true });
      const second = await provider.createSession({ sessionId: 'library-skills-2', cwd: f.cwd, model: 'mock-model', hostAccess: { environment: {}, unixSockets: [], skills: plugin } });
      const after = followSession(second);
      await after.boundary();
      expect(await readdir(join(f.home, 'skills'))).not.toContain('arc-release-notes');
      expect((await second.listCommands!()).map(command => command.id + ' ' + command.name).join('\n')).not.toContain('arc-release-notes');
      await session.dispose(); await second.dispose(); await seen.done; await after.done;
    } finally { await provider.dispose?.(); await f.close(); await rm(plugin, { recursive: true, force: true }); }
  }, 120_000);
});
