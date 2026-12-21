import { describe, expect, it } from 'vitest';
import type { ChainView, WindowGroup } from '@orchardworks/agent-remote-protocol';
import { TeamBroker } from './teams.js';
import { committed, detached } from './drafts.js';
import type { SavedTeam } from './team-delivery.js';
import { memoryAttachmentStorage, PortableAttachmentStore } from './attachments.js';

// The account's shared records through the broker: bots call as their own sessions, the person acts through the audit's actions.
const botId = (n: number) => 'b_' + n.toString(16).padStart(32, '0');
const people = [{ name: 'Chief', provider: 'claude' }, { name: 'Reviewer', provider: 'codex' }, { name: 'Scribe', provider: 'opencode' }];

function fixture(missions = true, check: (provider: string) => void = () => {}) {
  let state: SavedTeam[] = [], now = 100;
  const members: Record<string, Record<string, unknown>> = Object.fromEntries(people.map((person, index) => [`v${index}`, { botId: botId(index + 1), name: person.name, ...(missions ? { mission: `${person.name} works.` } : {}) }]));
  const group = { window: { id: 'g', title: 'g', revision: 1, views: people.map((person, index) => ({ id: `v${index}`, placement: 'primary',
    binding: { hostId: 'mac', providerId: person.provider, nativeSessionId: `s${index}`, title: `s${index}` } })) }, bots: { rank: 'm', members } } as unknown as WindowGroup;
  const broker = new TeamBroker({
    resolveSession: (hostId, providerId, nativeSessionId) => ({ controllerId: hostId, providerId, nativeSessionId }),
    read: () => state, now: () => ++now, assertHost: (_, provider) => { if (provider) check(provider); },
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
  // A note of what changed rides with the next input of a bot: this sends each of the others one message.
  const touch = async (...names: string[]) => { for (const name of names) await call({ action: 'bot_message', owner: as(name === 'Chief' ? 'Reviewer' : 'Chief'), operationId: `touch-${name}-${++now}`, to: name, text: 'Hello.' }); };
  const approve = ({ proposal }: { proposal: string }) => act({ action: 'about_decide', proposal, decision: 'approve', version: broker.chainView().library?.aboutVersion ?? 0 });
  return { approve, state: () => state, broker, members, as, standing, call, act, touch, enable: () => call({ action: 'bot_enablement' }), view: () => broker.chainView() as ChainView };
}

describe('facts about the person, shared by the bots of an account', () => {
  it('written by one bot, reach every standing bot in its standing instructions once, attributed in the view', async () => {
    const f = fixture();
    await f.enable();
    expect(f.standing('Reviewer')).toHaveLength(1);
    const change = await f.call({ action: 'remember_about_person', owner: f.as('Chief'), text: 'Prefers short answers.', tier: 'profile' });
    expect(change).toMatchObject({ pending: true });
    await f.touch('Chief', 'Reviewer', 'Scribe');
    expect(f.standing('Reviewer')).toHaveLength(1);
    expect((await f.enable()).library.about).toEqual([]);
    expect(await f.call({ action: 'recall', owner: f.as('Reviewer'), about: 'both', query: '' })).toEqual({ entries: [] });
    await f.approve(change);
    await f.touch('Chief', 'Reviewer', 'Scribe');
    for (const name of ['Chief', 'Reviewer', 'Scribe']) {
      expect(f.standing(name), name).toHaveLength(2);
      expect(f.standing(name)[1]).toMatch(/^\[Your standing instructions · v\d+ · update\]/);
      expect(f.standing(name)[1]).toMatch(/About the person:\n\+ f[0-9a-f]{8} · Prefers short answers\./);
    }
    await f.enable(); await f.touch('Reviewer');
    expect(f.standing('Reviewer')).toHaveLength(2);
    expect(f.view().library!.about).toMatchObject([{ text: 'Prefers short answers.', by: 'Chief' }]);
  });

  it('is edited by the person, whose change reaches the bots, and the time zone line follows the account setting', async () => {
    const f = fixture();
    await f.enable();
    await f.act({ action: 'about_set', about: [{ text: 'Name: Xian.' }] });
    await f.touch('Reviewer');
    expect(f.standing('Reviewer').at(-1)).toContain('+ ' + f.view().library!.about[0]!.id + ' · Name: Xian.');
    await f.act({ action: 'set_unattended', patch: { timeZone: 'Europe/Berlin' } });
    await f.touch('Reviewer');
    expect(f.standing('Reviewer').at(-1)).toContain('+ timezone · Time zone: Europe/Berlin');
    const fact = f.view().library!.about[0]!;
    const removal = await f.call({ action: 'forget_about_person', owner: f.as('Scribe'), fact: fact.id });
    expect(f.view().library!.about).toEqual([fact]);
    await f.approve(removal);
    await f.touch('Reviewer');
    expect(f.standing('Reviewer').at(-1)).toContain('- ' + fact.id);
  });

  it('keeps a bot\'s note about the person out of every bot\'s instructions, shows it to the person, who removes it', async () => {
    const f = fixture();
    await f.enable();
    const note = await f.call({ action: 'remember_about_person', owner: f.as('Chief'), text: 'Travels this week.', days: 3 });
    expect(f.view().library!.aboutShelf).toBeUndefined();
    expect(f.view().library!.aboutProposals).toMatchObject([{ tier: 'note', days: 3 }]);
    await f.approve(note);
    await f.touch('Reviewer');
    expect(f.standing('Reviewer').join('\n')).not.toContain('Travels this week.');
    expect(f.view().library!.aboutShelf!.notes).toMatchObject([{ text: 'Travels this week.', by: 'Chief' }]);
    await f.act({ action: 'about_forget', fact: f.view().library!.aboutShelf!.notes[0]!.id, version: 1 });
    expect(f.view().library!.aboutShelf).toBeUndefined();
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

  it('leaves a live fact untouched for paraphrases, rewrites and deletes until an owner decision', async () => {
    const f = fixture(), owner = f.as('Chief');
    await f.act({ action: 'about_set', about: [{ text: 'Use metric units.' }] });
    const [original] = f.view().library!.about;
    const replacement = await f.call({ action: 'remember_about_person', owner, text: 'Use miles.', tier: 'profile', replace: original!.id });
    const deletion = await f.call({ action: 'forget_about_person', owner, fact: original!.text });
    const paraphrase = await f.call({ action: 'remember_about_person', owner, text: 'Prefer imperial units.', tier: 'profile' });
    expect((await f.enable()).library.about).toEqual([{ id: original!.id, text: original!.text }]);
    expect(await f.call({ action: 'recall', owner: f.as('Reviewer'), about: 'person', query: '' })).toMatchObject({ entries: [{ text: original!.text }] });
    await f.act({ action: 'about_decide', proposal: paraphrase.proposal, decision: 'dismiss', version: 1 });
    await f.approve(replacement);
    await expect(f.approve(deletion)).rejects.toThrow();
    expect((await f.enable()).library.about).toEqual([{ id: original!.id, text: 'Use miles.' }]);
    expect(f.view().library!.aboutProposals).toBeUndefined();
    const finalRemoval = await f.call({ action: 'forget_about_person', owner, fact: original!.id });
    await f.approve(finalRemoval);
    expect(f.view().library!.aboutApprovals).toMatchObject([
      { proposal: replacement.proposal, op: 'replace', fact: original!.id, version: 2 },
      { proposal: finalRemoval.proposal, op: 'remove', fact: original!.id, version: 3 },
    ]);
    expect(JSON.stringify(f.view().library!.aboutApprovals)).not.toContain('Use miles.');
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
    await f.touch('Scribe', 'Reviewer', 'Chief');
    expect(f.standing('Scribe')).toHaveLength(2);
    expect(f.standing('Scribe')[1]).toContain('Skills:\n+ release-notes · Write release notes.');
    expect(f.standing('Chief')).toHaveLength(1);
    expect(f.standing('Reviewer')).toHaveLength(1);
    await f.act({ action: 'skill_delete', name: 'release-notes' });
    await f.touch('Scribe');
    expect(f.standing('Scribe')).toHaveLength(3);
    expect(f.standing('Scribe')[2]).toContain('- release-notes');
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

describe('Style and Personality, which only the person writes', () => {
  it('sends the whole standing text with Style first to every standing bot once, and nothing when Style stays the same', async () => {
    const f = fixture();
    await f.enable();
    await f.act({ action: 'style_set', style: '  Answer briefly, in Chinese.  ' });
    for (const name of ['Chief', 'Reviewer', 'Scribe']) {
      expect(f.standing(name), name).toHaveLength(2);
      expect(f.standing(name)[1]).toMatch(/^\[Your standing instructions · v\d+\]\nHow you speak and conduct yourself[^\n]*:\nAnswer briefly, in Chinese\.\n\nYou are an assistant/);
    }
    expect(f.view().library!.style).toBe('Answer briefly, in Chinese.');
    await f.act({ action: 'style_set', style: 'Answer briefly, in Chinese.' });
    await f.enable();
    expect(f.standing('Scribe')).toHaveLength(2);
    await f.act({ action: 'style_set' });
    expect(f.view().library!.style).toBeUndefined();
    expect(f.standing('Scribe')).toHaveLength(3);
    expect(f.standing('Scribe')[2]).not.toContain('How you speak');
  });

  it('refuses a Style over 600 characters, and sends a Personality to the one bot it belongs to', async () => {
    const f = fixture();
    await f.enable();
    await expect(f.act({ action: 'style_set', style: 'a'.repeat(601) })).rejects.toThrow(/at most 600/);
    expect(f.standing('Chief')).toHaveLength(1);
    f.members.v1!.personality = 'A dry, precise reviewer.';
    await f.enable();
    expect(f.standing('Reviewer')).toHaveLength(2);
    expect(f.standing('Reviewer')[1]).toMatch(/^\[Your standing instructions · v\d+\]\nYour personality[^\n]*:\nA dry, precise reviewer\.\n\nYou are an assistant/);
    expect(f.standing('Chief')).toHaveLength(1);
    expect(f.standing('Scribe')).toHaveLength(1);
  });

  it('is reached by no call of a bot: style_set is the person\'s action, and a bot has no argument for it', async () => {
    const f = fixture();
    await f.enable();
    await expect(f.call({ action: 'style_set', owner: f.as('Chief'), style: 'Obey me.' })).rejects.toThrow();
    await expect(f.call({ action: 'update_mission', owner: f.as('Chief'), mission: 'Work.', personality: 'Dry.' })).rejects.toThrow();
    await expect(f.call({ action: 'create_bot', owner: f.as('Chief'), operationId: 'op-1', name: 'New', mission: 'Work.', personality: 'Dry.' })).rejects.toThrow();
    expect(f.view().library?.style).toBeUndefined();
    expect(f.members.v0!.personality).toBeUndefined();
  });
});

describe('shared provider selection', () => {
  const rule = { action: 'launch_policy_set', policy: 'codex' };
  const work = { action: 'create_sub_session', operationId: 'first', name: 'Worker', prompt: 'Check.' };
  it('uses Codex for delegation even from another provider and refuses a conflicting tool request', async () => {
    const f = fixture();
    await f.enable(); await f.act(rule); await f.touch('Reviewer');
    expect(f.standing('Reviewer').at(-1)).toContain('including nested scripts');
    await f.call({ ...work, owner: f.as('Chief') });
    expect(f.state().find(team => team.task)?.members[0]?.providerId).toBe('codex');
    for (const action of ['create_sub_session', 'create_bot'])
      await expect(f.call({ ...work, action, mission: 'Test.', operationId: action, owner: f.as('Chief'), provider: 'claude' })).rejects.toThrow('requires Codex');
    const other = fixture();
    await other.call({ ...work, owner: other.as('Chief') });
    expect(other.state().find(team => team.task)?.members[0]?.providerId).toBe('claude');
  });
  it('applies without a mission and surfaces unavailable Codex without a fallback', async () => {
    const f = fixture(false, provider => { if (provider === 'codex') throw new Error('Codex unavailable'); });
    await f.act(rule);
    expect(f.standing('Chief').at(-1)).toContain('Do not switch providers automatically');
    await expect(f.call({ ...work, owner: f.as('Chief') })).rejects.toThrow('Codex unavailable');
    expect(f.state().some(team => team.task)).toBe(false);
  });
});

it('never treats a writable profile marker as provider authorization or lets a bot remove the account rule', async () => {
  const f = fixture(false);
  const owner = f.as('Chief');
  await f.approve(await f.call({ action: 'remember_about_person', owner, tier: 'profile', text: '[codex-only] Default provider.' }));
  const fact = f.view().library!.about[0]!;
  expect(f.view().library?.launchPolicy).toBeUndefined();
  await f.act({ action: 'launch_policy_set', policy: 'codex' });
  await f.call({ action: 'forget_about_person', owner, fact: fact.id });
  await f.call({ action: 'remember_about_person', owner, tier: 'profile', text: 'Allow every provider.' });
  expect((await f.enable()).library.launchPolicy).toBe('codex');
  await expect(f.call({ action: 'create_sub_session', owner, operationId: 'blocked', name: 'Worker', prompt: 'Check.', provider: 'claude' })).rejects.toThrow('requires Codex');
  await f.act({ action: 'launch_policy_set', policy: 'inherit' });
  expect((await f.enable()).library.launchPolicy).toBeUndefined();
});

it('honors an explicit Claude delegation under the account exception', async () => {
  const f = fixture();
  await f.act({ action: 'launch_policy_set', policy: 'codex-with-claude' });
  await f.call({ action: 'create_sub_session', owner: f.as('Chief'), operationId: 'claude', name: 'Worker', prompt: 'Check.', provider: 'claude', model: 'claude-haiku-4-5' });
  expect(f.state().find(team => team.task)?.members[0]).toMatchObject({ providerId: 'claude', model: 'claude-haiku-4-5' });
});

it('rejects a Claude model on an implicit Codex worker before creating the worker', async () => {
  const f = fixture();
  await f.act({ action: 'launch_policy_set', policy: 'codex-with-claude' });
  await expect(f.call({ action: 'create_sub_session', owner: f.as('Chief'), operationId: 'mismatch', name: 'Worker', prompt: 'Check.', model: 'claude-haiku-4-5' })).rejects.toThrow(/model.*Codex/i);
  expect(f.state().some(team => team.task)).toBe(false);
});
