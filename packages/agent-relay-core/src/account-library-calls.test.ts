import { describe, expect, it } from 'vitest';
import type { ChainView, WindowGroup } from '@orchardworks/agent-remote-protocol';
import { TeamBroker } from './teams.js';
import { committed, detached } from './drafts.js';
import type { SavedTeam } from './team-delivery.js';
import { memoryAttachmentStorage, PortableAttachmentStore } from './attachments.js';

// The account's shared records through the broker: bots call as their own sessions, the person acts through the audit's actions.
const botId = (n: number) => 'b_' + n.toString(16).padStart(32, '0');
const people = [{ name: 'Chief', provider: 'claude' }, { name: 'Reviewer', provider: 'codex' }, { name: 'Scribe', provider: 'opencode' }];

function fixture(missions = true) {
  let state: SavedTeam[] = [], now = 100;
  const members: Record<string, Record<string, unknown>> = Object.fromEntries(people.map((person, index) => [`v${index}`, { botId: botId(index + 1), name: person.name, ...(missions ? { mission: `${person.name} works.` } : {}) }]));
  const group = { window: { id: 'g', title: 'g', revision: 1, views: people.map((person, index) => ({ id: `v${index}`, placement: 'primary',
    binding: { hostId: 'mac', providerId: person.provider, nativeSessionId: `s${index}`, title: `s${index}` } })) }, bots: { rank: 'm', members } } as unknown as WindowGroup;
  const broker = new TeamBroker({
    resolveSession: (hostId, providerId, nativeSessionId) => ({ controllerId: hostId, providerId, nativeSessionId }),
    read: () => state, now: () => ++now, assertHost: () => {},
    change: async update => { let result: unknown; state = committed.produce(state, draft => { result = structuredClone(detached(update(draft))); }); return result as never; },
    createSeat: async (_hostId, seat) => ({ ...seat.member, creation: 'ready', activity: 'idle', cwd: '/repo', ...(seat.member.nativeSessionId ? {} : { nativeSessionId: 'worker-1' }) }),
    attachments: new PortableAttachmentStore(memoryAttachmentStorage()),
    tasks: { capable: () => true, assertHost: () => {} },
    assistants: { groups: () => [group], capable: () => true, setMemory: async () => {} },
  });
  const as = (name: string) => ({ providerId: people.find(person => person.name === name)!.provider, nativeSessionId: `s${people.findIndex(person => person.name === name)}` });
  const standing = (name: string) => state.find(team => team.inbox?.botId === botId(people.findIndex(person => person.name === name) + 1))?.messages.map(message => message.text).filter(text => text.startsWith('[Your standing instructions')) ?? [];
  const call = (action: Record<string, unknown>) => broker.hostCall('mac', action as never) as Promise<any>;
  const act = (action: Record<string, unknown>) => broker.chainAction(action as never) as Promise<any>;
  return { broker, as, standing, call, act, enable: () => call({ action: 'bot_enablement' }), view: () => broker.chainView() as ChainView };
}

describe('facts about the person, shared by the bots of an account', () => {
  it('written by one bot, reach every standing bot in its standing instructions once, attributed in the view', async () => {
    const f = fixture();
    await f.enable();
    expect(f.standing('Reviewer')).toHaveLength(1);
    await f.call({ action: 'remember_about_person', owner: f.as('Chief'), text: 'Prefers short answers.' });
    for (const name of ['Chief', 'Reviewer', 'Scribe']) {
      expect(f.standing(name), name).toHaveLength(2);
      expect(f.standing(name)[1]).toMatch(/About the person[^\n]*\n- f[0-9a-f]{8} · Prefers short answers\./);
    }
    await f.enable();
    expect(f.standing('Reviewer')).toHaveLength(2);
    expect(f.view().library!.about).toMatchObject([{ text: 'Prefers short answers.', by: 'Chief' }]);
  });

  it('is edited by the person, whose change reaches the bots, and the time zone line follows the account setting', async () => {
    const f = fixture();
    await f.enable();
    await f.act({ action: 'about_set', about: [{ text: 'Name: Xian.' }] });
    expect(f.standing('Reviewer').at(-1)).toContain('Name: Xian.');
    await f.act({ action: 'set_unattended', patch: { timeZone: 'Europe/Berlin' } });
    expect(f.standing('Reviewer').at(-1)).toContain('Time zone: Europe/Berlin');
    const fact = f.view().library!.about[0]!;
    await f.call({ action: 'forget_about_person', owner: f.as('Scribe'), fact: fact.id });
    expect(f.standing('Reviewer').at(-1)).not.toContain('Name: Xian.');
  });

  it('wakes a bot that has no mission and was never sent instructions only when facts are shared, never for the time zone alone', async () => {
    const f = fixture(false);
    await f.act({ action: 'set_unattended', patch: { timeZone: 'Europe/Berlin' } });
    await f.enable();
    expect(f.standing('Reviewer')).toHaveLength(0);
    await f.act({ action: 'about_set', about: [{ text: 'Name: Xian.' }] });
    expect(f.standing('Reviewer')).toHaveLength(1);
    expect(f.standing('Reviewer').at(-1)).toContain('Name: Xian.');
  });

  it('is written by standing bots only', async () => {
    const f = fixture();
    await f.enable();
    await expect(f.call({ action: 'remember_about_person', owner: { providerId: 'codex', nativeSessionId: 'nobody' }, text: 'x' })).rejects.toThrow();
    await f.call({ action: 'create_sub_session', owner: f.as('Chief'), operationId: 'op', name: 'Helper', prompt: 'Help.' });
    await expect(f.call({ action: 'remember_about_person', owner: { providerId: 'claude', nativeSessionId: 'worker-1' }, text: 'Mine.' })).rejects.toThrow(/standing bot/);
    expect(f.view().library!.about).toEqual([]);
  });
});

describe('the skill library through the broker', () => {
  const skill = { name: 'release-notes', description: 'Write release notes.', body: 'Steps.' };
  it('is saved by one bot, read by another by name or query, and listed to a Controller in full', async () => {
    const f = fixture();
    await f.enable();
    expect(await f.call({ action: 'save_skill', owner: f.as('Chief'), ...skill })).toEqual({ name: 'release-notes', version: 1 });
    expect(await f.call({ action: 'list_skills', owner: f.as('Reviewer'), query: 'notes' })).toEqual({ skills: [{ name: 'release-notes', description: 'Write release notes.', version: 1, by: 'Chief' }] });
    expect((await f.call({ action: 'list_skills', owner: f.as('Reviewer'), name: 'release-notes' })).skill).toMatchObject({ body: 'Steps.', version: 1 });
    expect((await f.call({ action: 'skill_library' })).skills).toMatchObject([{ name: 'release-notes', body: 'Steps.', files: [] }]);
    await expect(f.call({ action: 'save_skill', owner: f.as('Reviewer'), ...skill, body: 'Other.' })).rejects.toThrow(/version 1/);
  });

  it('names its skills in the instructions of a provider whose CLI cannot load them, and tells the others nothing, so only that bot is sent a message', async () => {
    const f = fixture();
    await f.enable();
    await f.call({ action: 'save_skill', owner: f.as('Chief'), ...skill });
    expect(f.standing('Scribe')).toHaveLength(2);
    expect(f.standing('Scribe')[1]).toContain('- release-notes · Write release notes.');
    expect(f.standing('Chief')).toHaveLength(1);
    expect(f.standing('Reviewer')).toHaveLength(1);
    await f.act({ action: 'skill_delete', name: 'release-notes' });
    expect(f.standing('Scribe')).toHaveLength(3);
    expect(f.standing('Scribe')[2]).not.toContain('release-notes');
    expect((await f.call({ action: 'skill_library' })).skills).toEqual([]);
  });

  it('is edited by the person with history: an edit is a new version, a restore brings an old one back', async () => {
    const f = fixture();
    await f.call({ action: 'save_skill', owner: f.as('Chief'), ...skill });
    await f.act({ action: 'skill_save', ...skill, body: 'Edited.' });
    await f.act({ action: 'skill_restore', name: 'release-notes', version: 1 });
    expect(f.view().library!.skills[0]).toMatchObject({ version: 3, body: 'Steps.', history: [{ version: 1, by: 'Chief' }, { version: 2, body: 'Edited.' }] });
  });
});
