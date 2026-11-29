import { describe, expect, it } from 'vitest';
import type { TeamHostCall } from '@orchardworks/agent-remote-protocol';
import { BotTools } from './bot-tools.js';
import type { LibrarySkill } from './skill-library.js';

// The Relay names the account's shared records with the bots; the stub answers as it would.
const owner = { providerId: 'codex', nativeSessionId: 'chief' };
const ref = (providerId: string, nativeSessionId: string) => ({ controllerId: 'controller', providerId, nativeSessionId });
function fixture() {
  const calls: TeamHostCall[] = [], synced: LibrarySkill[][] = [];
  let library: any = { about: [{ id: 'f0a1b2c3d', text: 'Prefers short answers.' }], timeZone: 'Europe/Berlin', skills: [{ name: 'release-notes', description: 'Write release notes.', version: 1 }] };
  const bots = [{ providerId: 'codex', nativeSessionId: 'chief', mission: 'Lead.' }, { providerId: 'opencode', nativeSessionId: 'scribe', mission: 'Write.' }];
  const tools = new BotTools({ tasks: () => true, takesTools: () => true, library: async skills => { synced.push([...skills]); },
    request: async call => { calls.push(call); if (call.action === 'skill_library') return { skills: library.skills.map((skill: any) => ({ ...skill, body: `Body of ${skill.name} v${skill.version}.`, files: [] })) }; return { bots, library }; } });
  return { tools, calls, synced, set: (next: any) => { library = next; } };
}

describe('what the account shares with a bot', () => {
  it('puts the facts and the time zone in the standing instructions of every bot, and the skills in those of a provider that cannot load them', async () => {
    const f = fixture();
    await f.tools.refresh('controller');
    for (const bot of [ref('codex', 'chief'), ref('opencode', 'scribe')]) expect(f.tools.standing(bot)).toMatch(/Time zone: Europe\/Berlin\n- f0a1b2c3d · Prefers short answers\./);
    expect(f.tools.standing(ref('codex', 'chief'))).not.toContain('release-notes');
    expect(f.tools.standing(ref('opencode', 'scribe'))).toContain('- release-notes · Write release notes.');
  });

  it('tells listeners when the shared facts change, so a session that opens next starts with them', async () => {
    const f = fixture();
    let changes = 0; f.tools.onChange(() => { changes++; });
    await f.tools.refresh('controller');
    await f.tools.refresh('controller');
    expect(changes).toBe(1);
    f.set({ about: [], skills: [] });
    await f.tools.refresh('controller');
    expect(changes).toBe(2);
    expect(f.tools.standing(ref('codex', 'chief'))).not.toContain('About the person');
  });
});

describe('placing the library for the native CLIs', () => {
  it('reads the skills once per change of the library and hands them to the placement', async () => {
    const f = fixture();
    await f.tools.refresh('controller');
    expect(f.synced).toHaveLength(1);
    expect(f.synced[0]).toMatchObject([{ name: 'release-notes', body: 'Body of release-notes v1.' }]);
    await f.tools.refresh('controller');
    expect(f.synced).toHaveLength(1);
    expect(f.calls.filter(call => call.action === 'skill_library')).toHaveLength(1);
    f.set({ about: [], skills: [{ name: 'release-notes', description: 'Write release notes.', version: 2 }] });
    await f.tools.refresh('controller');
    expect(f.synced).toHaveLength(2);
    expect(f.synced[1]).toMatchObject([{ body: 'Body of release-notes v2.' }]);
    f.set({ about: [], skills: [] });
    await f.tools.refresh('controller');
    expect(f.synced[2]).toEqual([]);
  });
});

describe('the bots\' tools for the shared records', () => {
  it('map to the Host calls of the calling session', async () => {
    const f = fixture();
    const tools = f.tools.namespace(() => ref('codex', 'chief'), false).tools, tool = (name: string) => tools.find(item => item.name === name)!;
    await tool('remember_about_person').execute({ text: 'Prefers short answers.', replace: 'f0a1b2c3d' });
    await tool('forget_about_person').execute({ fact: 'f0a1b2c3d' });
    await tool('list_skills').execute({ query: 'notes' });
    await tool('list_skills').execute({ name: 'release-notes' });
    await tool('save_skill').execute({ name: 'release-notes', description: 'Write release notes.', body: 'Steps.', files: [{ path: 'refs/a.md', content: 'x' }], base_version: 2 });
    expect(f.calls).toEqual([
      { action: 'remember_about_person', owner, text: 'Prefers short answers.', replace: 'f0a1b2c3d' },
      { action: 'forget_about_person', owner, fact: 'f0a1b2c3d' },
      { action: 'list_skills', owner, query: 'notes' },
      { action: 'list_skills', owner, name: 'release-notes' },
      { action: 'save_skill', owner, name: 'release-notes', description: 'Write release notes.', body: 'Steps.', files: [{ path: 'refs/a.md', content: 'x' }], baseVersion: 2 },
    ]);
    expect((tool('save_skill').inputSchema as { required: string[] }).required).toEqual(['name', 'description', 'body']);
  });
});
