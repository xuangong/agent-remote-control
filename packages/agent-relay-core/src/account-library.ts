/**
 * What the account keeps for all its bots (shared-memory-and-skills design): facts about the person and the skill library. A bot
 * writes either as itself and the person edits both; a skill takes effect when saved, and each write keeps the revision it replaced.
 */
import { randomUUID } from 'node:crypto';
import { ABOUT_FACTS, NOTE_DAYS_DEFAULT, type AboutProposal, MEMORY_KEEP, type MemoryTier, STYLE_LIMIT, accountContext, RESERVED_SKILL_NAMES, SKILL_HISTORY, SKILL_LIBRARY_BYTES, SKILL_LIMIT, isAccountLibrary, isSkillBody, isSkillDescription, isSkillFiles, isSkillName, skillBytes,
  type AboutFact, type AccountContext, type AccountShare, type AccountLibrary, type Skill, type SkillFile, type SkillRevision } from '@orchardworks/agent-remote-protocol';
import { assertWritable, forgetIn, newFactId, rememberIn, settledTiers, type TierList } from './bot-memory.js';

export interface LibraryStore { read(): AccountLibrary; change<T>(update: (library: AccountLibrary) => T): Promise<T> }
/** An in-memory store, for a broker without saved state. */
export function memoryLibrary(): LibraryStore {
  let state: AccountLibrary = { about: [], skills: [] };
  return { read: () => state, change: async update => { const draft = structuredClone(state); const value = update(draft); state = draft; return value; } };
}

const fail = (message: string): never => { throw new Error(message); };
const SECRET = /sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY|\b(?:password|passwd|secret|token|api[_ -]?key)\s*[:=]\s*\S{6,}/i;
const fold = (text: string) => text.toLocaleLowerCase('en');
const normalizeFact = (text: string) => fold(text.replace(/\s+/g, ' ').trim());
type AboutRequest = { fact: string } | { text: string; tier: MemoryTier; days?: number; replace?: string; via?: 'review' };
const facts = (tiers: TierList) => [
  ...tiers.profile.map(item => ({ ...item, tier: 'profile' as const })),
  ...tiers.log.map(item => ({ ...item, tier: 'log' as const })),
  ...tiers.notes.map(item => ({ ...item, tier: 'note' as const })),
];
const checkVersion = (library: AccountLibrary, version: number | undefined) => {
  // An old page can have a complete unfiltered profile in its form. It cannot edit a protected snapshot.
  if (version === undefined ? library.aboutVersion !== undefined : (library.aboutVersion ?? 0) !== version) fail('About you changed. Reload before saving.');
};
const assertDistinct = (tiers: TierList, text: string) => {
  // rememberIn treats an ID as a reference even on an add, and a matching text as a move.
  if (facts(tiers).some(item => item.id === text || normalizeFact(item.text) === normalizeFact(text))) fail('A fact already matches that suggestion.');
};
const currentTarget = (item: AboutProposal, tiers: TierList) => item.op === 'add' || facts(tiers).some(row =>
  !row.via && row.id === item.target.id && row.text === item.target.text && row.tier === item.target.tier);
const sameRequest = (a: AboutProposal, b: AboutProposal) => {
  if (a.op !== b.op) return false;
  if (a.op !== 'add' && b.op !== 'add' && a.target.id !== b.target.id) return false;
  if (a.op === 'remove' || b.op === 'remove') return true;
  return normalizeFact(a.text) === normalizeFact(b.text) && a.tier === b.tier && a.days === b.days;
};
function dropProposal(library: AccountLibrary, id: string): void {
  library.aboutProposals = library.aboutProposals?.filter(item => item.id !== id);
  if (!library.aboutProposals?.length) delete library.aboutProposals;
}

export interface SkillInput { name: string; description: string; body: string; files?: readonly SkillFile[] }

export class Library {
  constructor(private readonly store: LibraryStore, private readonly now: () => number, private readonly newId: () => string = newFactId) {}
  view(): AccountLibrary { return this.store.read(); }

  /** The facts about the person by tier: the stored profile, and the log and the notes found with recall. */
  tiers(library: AccountLibrary = this.store.read()): TierList {
    return { profile: [...library.about], log: [...library.aboutShelf?.log ?? []], notes: [...library.aboutShelf?.notes ?? []] };
  }
  /** The owner's view retains review proposals, including older ones that have moved to the log. */
  sharedTiers(): TierList {
    const { profile, log, notes } = this.tiers();
    const shared = (fact: { via?: 'review' }) => fact.via !== 'review';
    return { profile: profile.filter(shared), log: log.filter(shared), notes: notes.filter(shared) };
  }
  private keep(library: AccountLibrary, tiers: TierList, now: number): void {
    library.aboutVersion = (library.aboutVersion ?? 0) + 1;
    // Invalidate competing requests on the first edit, even if a later edit restores the text.
    if (library.aboutProposals) {
      library.aboutProposals = library.aboutProposals.filter(item => currentTarget(item, tiers));
      if (!library.aboutProposals.length) delete library.aboutProposals;
    }
    library.about = tiers.profile.map(({ id, text, at, by, via }) => ({ id, text, at: at ?? now, ...(by ? { by } : {}), ...(via ? { via } : {}) }));
    if (tiers.log.length || tiers.notes.length) library.aboutShelf = { log: tiers.log, notes: tiers.notes }; else delete library.aboutShelf;
  }
  /** A direct tool or review can propose a change, never commit it. Resolve a reference once against shared entries only. */
  async propose(bot: { key: string; name: string }, input: AboutRequest): Promise<{ pending: true; proposal: string }> {
    return this.store.change(library => {
      const now = this.now(), tiers = settledTiers(this.tiers(library), now, MEMORY_KEEP.person);
      const base = { botId: bot.key, by: bot.name, at: now, id: 'p' + randomUUID().replaceAll('-', '') };
      const target = (ref: string) => {
        const rows = facts(tiers).filter(item => !item.via);
        const found = rows.find(item => item.id === ref) ?? rows.find(item => normalizeFact(item.text) === normalizeFact(ref)) ?? fail('No entry matches that reference.');
        return { id: found.id, text: found.text, tier: found.tier };
      };
      let request: AboutProposal;
      if ('fact' in input) request = { ...base, op: 'remove', target: target(input.fact) };
      else {
        assertWritable('about', input.text);
        const text = input.text.replace(/\s+/g, ' ').trim();
        if (!text || SECRET.test(text)) fail('A suggestion needs text without secrets.');
        if (input.via && input.replace !== undefined) fail('Self-review can only propose new facts.');
        const write = { text, tier: input.tier, ...(input.tier === 'note' ? { days: input.days ?? NOTE_DAYS_DEFAULT } : {}) };
        request = input.replace !== undefined ? { ...base, op: 'replace', ...write, target: target(input.replace) }
          : { ...base, op: 'add', ...write, ...(input.via ? { via: input.via } : {}) };
        assertDistinct(tiers, text);
      }
      const pending = library.aboutProposals ??= [];
      const duplicate = pending.find(item => sameRequest(item, request));
      if (duplicate) {
        if (duplicate.botId !== bot.key || ('via' in request && request.via)) fail('A matching change is already pending.');
        return { pending: true as const, proposal: duplicate.id };
      }
      if (pending.length >= ABOUT_FACTS) fail('The person must review pending suggestions first.');
      library.aboutVersion ??= 0;
      pending.push(request);
      return { pending: true as const, proposal: request.id };
    });
  }

  /** A review journal can withdraw its own outstanding proposal only. Old fact IDs never authorize a write. */
  async withdrawReview(botId: string, id: string, text: string): Promise<boolean> {
    if (!id.startsWith('p')) return false;
    return this.store.change(library => {
      const match = library.aboutProposals?.find(item => item.id === id && item.botId === botId && item.op === 'add' && item.via === 'review' && item.text === text);
      if (!match) return false;
      dropProposal(library, id);
      return true;
    });
  }

  /** Validate and apply the stored request in the same transaction that consumes its single-use ID. */
  async decide(id: string, decision: 'approve' | 'dismiss', version: number): Promise<void> {
    await this.store.change(library => {
      checkVersion(library, version);
      const item = library.aboutProposals?.find(entry => entry.id === id) ?? fail('That suggestion is no longer pending.');
      if (decision === 'approve') {
        const now = this.now(), tiers = settledTiers(this.tiers(library), now, MEMORY_KEEP.person);
        if (!currentTarget(item, tiers)) fail('The original fact changed. Dismiss this suggestion.');
        let fact: string;
        if (item.op === 'remove') {
          fact = item.target.id;
          this.keep(library, forgetIn(tiers, fact, now, MEMORY_KEEP.person).tiers, now);
        } else {
          assertDistinct(tiers, item.text);
          const input = { text: item.text, tier: item.tier, days: item.days, ...(item.op === 'replace' ? { replace: item.target.id } : {}) };
          const result = rememberIn(tiers, input, now, MEMORY_KEEP.person, this.newId, { by: item.by });
          fact = result.entry.id;
          this.keep(library, result.tiers, now);
        }
        const approval = { proposal: item.id, botId: item.botId, at: now, version: version + 1, op: item.op, fact };
        library.aboutApprovals = [...library.aboutApprovals ?? [], approval].slice(-ABOUT_FACTS);
      }
      dropProposal(library, id);
    });
  }

  async forget(ref: string, version?: number): Promise<void> {
    await this.store.change(library => {
      checkVersion(library, version);
      const now = this.now();
      this.keep(library, forgetIn(this.tiers(library), ref, now, MEMORY_KEEP.person).tiers, now);
    });
  }
  async setLaunchPolicy(policy: AccountLibrary['launchPolicy'] | 'inherit'): Promise<void> {
    await this.store.change(library => { if (!policy || policy === 'inherit') delete library.launchPolicy; else library.launchPolicy = policy; });
  }
  /** The account's Style, written by the person only: empty clears it. */
  async setStyle(style: string | undefined): Promise<void> {
    const text = style?.replace(/\r\n?/g, '\n').trim() ?? '';
    if (text.length > STYLE_LIMIT) fail(`Style is at most ${STYLE_LIMIT} characters.`);
    await this.store.change(library => { if (text) library.style = text; else delete library.style; });
  }
  /** The person's whole list: a fact whose text is unchanged keeps its author and moment. */
  async setAbout(list: ReadonlyArray<{ id?: string; text: string }>, version?: number): Promise<void> {
    await this.store.change(library => {
      checkVersion(library, version);
      if (list.length > ABOUT_FACTS) fail(`At most ${ABOUT_FACTS} facts.`);
      if (list.some(item => SECRET.test(item.text))) fail('That looks like a secret; facts about the person are not for keys, passwords or tokens.');
      const ids = new Set<string>();
      const profile = this.merge(library.about, list.map(item => {
        const text = item.text.replace(/\s+/g, ' ').trim();
        // A stale settings page must not recreate a withdrawn proposal as a person-authored fact.
        if (item.id) {
          const old = library.about.find(fact => fact.id === item.id);
          if (!old || ids.has(item.id) || (old.via && old.text !== text)) fail('About you changed. Reload before saving.');
          ids.add(item.id);
        }
        return { id: item.id ?? this.newId(), text };
      }).filter(item => item.text), undefined);
      // What does not fit the profile moves to the log: the person's list is never cut.
      const now = this.now();
      this.keep(library, settledTiers({ ...this.tiers(library), profile }, now, MEMORY_KEEP.person), now);
    });
  }
  private merge(previous: readonly AboutFact[], next: ReadonlyArray<{ id: string; text: string }>, by: string | undefined, via?: 'review'): AboutFact[] {
    const old = new Map(previous.map(item => [item.id, item]));
    return next.map(item => { const kept = old.get(item.id); return kept && kept.text === item.text ? kept : { id: item.id, text: item.text, ...(by ? { by } : {}), ...(via ? { via } : {}), at: this.now() }; });
  }

  /** The skills whose name or description mentions the query, or all of them. */
  find(query?: string): Skill[] {
    const wanted = query ? fold(query) : '';
    return this.store.read().skills.filter(skill => !wanted || fold(`${skill.name} ${skill.description}`).includes(wanted));
  }
  get(name: string): Skill | undefined { return this.store.read().skills.find(skill => skill.name === name); }

  /**
   * Creates or updates a skill, effective at once. A bot updating one names the version it read (baseVersion); the person edits the current
   * one. The revision replaced stays in the history, the last ten.
   */
  async saveSkill(by: string | undefined, input: SkillInput, baseVersion?: number, person = false, via?: 'review'): Promise<{ name: string; version: number }> {
    if (!isSkillName(input.name)) fail('A skill name is 3 to 40 characters of lower case letters, digits and hyphens.');
    if (RESERVED_SKILL_NAMES.includes(input.name)) fail(`The name ${input.name} is reserved for the Controller.`);
    if (!isSkillDescription(input.description)) fail('A skill description is one line of at most 300 characters.');
    if (!isSkillBody(input.body)) fail('A skill body is 1 to 32768 characters.');
    const files = [...input.files ?? []];
    if (!isSkillFiles(files)) fail('A skill has at most 8 files of at most 32 KB with distinct relative paths, none named SKILL.md.');
    if (by && !person) for (const text of [input.description, input.body, ...files.map(file => file.content)]) assertWritable('skill', text);
    return this.store.change(library => {
      const at = library.skills.findIndex(skill => skill.name === input.name), current = library.skills[at];
      if (current && !person && baseVersion === undefined) fail(`A skill named ${input.name} exists at version ${current.version}; read it with list_skills and save again with base_version ${current.version}.`);
      if (current && baseVersion !== undefined && baseVersion !== current.version) fail(`${input.name} is at version ${current.version}, not ${baseVersion}; read it again before saving.`);
      if (!current && library.skills.length >= SKILL_LIMIT) fail(`The library holds ${SKILL_LIMIT} skills; ask the person to delete one.`);
      const revision: SkillRevision = { version: (current?.version ?? 0) + 1, description: input.description, body: input.body, files, ...(by ? { by } : {}), ...(via ? { via } : {}), at: this.now() };
      const history = current ? [...current.history, { version: current.version, description: current.description, body: current.body, files: current.files, ...(current.by ? { by: current.by } : {}), ...(current.via ? { via: current.via } : {}), at: current.at }].slice(-SKILL_HISTORY) : [];
      const next: Skill = { name: input.name, ...revision, history };
      if (current) library.skills[at] = next; else library.skills.push(next);
      if (library.skills.reduce((sum, skill) => sum + skillBytes(skill), 0) > SKILL_LIBRARY_BYTES) fail('The library would pass 1 MB; ask the person to delete a skill.');
      if (!isAccountLibrary(library)) fail('The skill does not fit the library.');
      return { name: next.name, version: next.version };
    });
  }
  /** An earlier revision becomes the newest version. */
  async restoreSkill(name: string, version: number): Promise<{ name: string; version: number }> {
    const skill = this.get(name) ?? fail(`No skill is named ${name}.`);
    const revision = skill.history.find(item => item.version === version) ?? fail(`No revision ${version} of ${name} is kept.`);
    return this.saveSkill(undefined, { name, description: revision.description, body: revision.body, files: revision.files }, undefined, true);
  }
  async deleteSkill(name: string): Promise<void> {
    await this.store.change(library => {
      if (!library.skills.some(skill => skill.name === name)) fail(`No skill is named ${name}.`);
      library.skills = library.skills.filter(skill => skill.name !== name);
    });
  }

  /** What the Controllers are told, and what a bot's instructions are made of. */
  share(timeZone: string | undefined): AccountShare {
    const { about, skills, style, launchPolicy } = this.store.read();
    return { ...(launchPolicy ? { launchPolicy } : {}), ...(style ? { style } : {}), about: about.filter(item => !item.via).map(({ id, text }) => ({ id, text })), ...(timeZone ? { timeZone } : {}), skills: skills.map(({ name, description, version }) => ({ name, description, version })) };
  }
  context(providerId: string, timeZone: string | undefined): AccountContext { return accountContext(this.share(timeZone), providerId); }
}
