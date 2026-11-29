import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ClaudeAgentSession } from './session.js';
import { nativeFixture, nativeReply } from './test-utils/native-fixture.js';

/**
 * The native assumption check of the account's library skills (`pnpm test:native:claude`): the installed Claude Code lists the skills of a
 * plugin directory given to the session, from `skills/arc-<name>/SKILL.md` with the Controller's frontmatter, and nothing is written into the person's home. The CLI runs against a scripted model, nothing signs in, and the check reads what the model was told.
 */
const executable = process.env.AGENT_CLAUDE_TEST_EXECUTABLE ?? 'claude';
const installed = /^(\d+\.\d+\.\d+) \(Claude Code\)/m.exec(execFileSync(executable, ['--version'], { encoding: 'utf8', timeout: 5000 }))?.[1];
const DESCRIPTION = 'Write release notes from merged pull requests in the changelog voice.';

describe(`the installed Claude Code (${installed ?? 'no version'}) and the library skills of a plugin`, () => {
  it('tells the model the name and description of each arc- skill in the plugin directory it was given', async () => {
    const fixture = await nativeFixture((_body, response) => nativeReply(response, [{ type: 'text', text: 'OK' }]));
    const plugin = await mkdtemp(join(tmpdir(), 'claude-library-plugin-'));
    await mkdir(join(plugin, '.claude-plugin'), { recursive: true }); await mkdir(join(plugin, 'skills', 'arc-release-notes'), { recursive: true });
    await writeFile(join(plugin, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'agent-remote', description: 'Library', version: '1.0.0' }));
    await writeFile(join(plugin, 'skills', 'arc-release-notes', 'SKILL.md'),
      `---\nname: arc-release-notes\ndescription: ${JSON.stringify(DESCRIPTION)}\nmetadata:\n  arc-managed: true\n---\n\n1. List the pull requests.\n`);
    const session = await ClaudeAgentSession.open({ sessionId: randomUUID(), cwd: fixture.cwd, model: 'claude-sonnet-4-5-20250929',
      hostAccess: { environment: {}, unixSockets: [], skills: plugin } },
      { ...fixture.options, env: { ...fixture.options.env, ANTHROPIC_AUTH_TOKEN: 'local-claude-test' } });
    const events: any[] = [];
    const pump = (async () => { for await (const item of session.observe()) if (item.type === 'observation') events.push(item.event); })();
    try {
      await session.sendMessage('LIST_SKILLS');
      await expect.poll(() => events.some(event => event.type === 'turn_completed'), { timeout: 60_000 }).toBe(true);
      const told = JSON.stringify(fixture.bodies[0]);
      expect(told, 'the skill\'s name reaches the model').toContain('arc-release-notes');
      expect(told, 'and its description').toContain('Write release notes from merged pull requests');
    } finally { await session.dispose(); await pump; await fixture.close(); await rm(plugin, { recursive: true, force: true }); }
  }, 120_000);
});
