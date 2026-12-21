/**
 * What the account keeps for all its bots (shared-memory-and-skills design): facts about the person and the skill library. A bot
 * writes either as itself and the person edits both; a skill takes effect when saved, and each write keeps the revision it replaced.
 */
import { ABOUT_FACTS, MEMORY_KEEP, type MemoryTier, type RecalledEntry, STYLE_LIMIT, accountContext, RESERVED_SKILL_NAMES, SKILL_HISTORY, SKILL_LIBRARY_BYTES, SKILL_LIMIT, isAccountLibrary, isSkillBody, isSkillDescription, isSkillFiles, isSkillName, skillBytes,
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
    library.about = tiers.profile.map(({ id, text, at, by, via }) => ({ id, text, at: at ?? now, ...(by ? { by } : {}), ...(via ? { via } : {}) }));
    if (tiers.log.length || tiers.notes.length) library.aboutShelf = { log: tiers.log, notes: tiers.notes }; else delete library.aboutShelf;
  }
  /**
   * A fact about the person, written by a bot (by) or the person, in a tier (the profile unless named); the same text is one fact, replace
   * names the fact it takes the place of, in any tier.
   */
  async remember(by: string | undefined, text: string, replace?: string, via?: 'review', tier: MemoryTier = 'profile', days?: number): Promise<{ fact: RecalledEntry; count: number; before?: string }> {
    if (by) assertWritable('about', text);
    if (SECRET.test(text)) fail('That looks like a secret; facts about the person are not for keys, passwords or tokens.');
    return this.store.change(library => {
      const all = this.tiers(library), was = [...all.profile, ...all.log, ...all.notes], now = this.now();
      // A quote verifies authorship only. A proposal must never move, replace or acquire undo rights over an existing fact.
      const matches = (ref: string, item: typeof was[number]) => item.id === ref || normalizeFact(item.text) === normalizeFact(ref);
      if (via && (replace !== undefined || was.some(item => matches(text, item)))) fail('Self-review can only propose new facts.');
      if (by && was.some(item => item.via && (matches(text, item) || (replace !== undefined && matches(replace, item))))) fail('Only the person can change a review proposal.');
      const before = replace === undefined ? undefined : was.find(item => matches(replace, item))?.text;
      const { tiers, entry } = rememberIn(all, { text, tier, ...(days !== undefined ? { days } : {}), ...(replace !== undefined ? { replace } : {}) }, now, MEMORY_KEEP.person, this.newId, { ...(by ? { by } : {}), ...(via ? { via } : {}) });
      this.keep(library, tiers, now);
      return { fact: entry, count: library.about.length, ...(before !== undefined ? { before } : {}) };
    });
  }
  async forget(ref: string, actor: 'person' | 'bot' = 'person'): Promise<{ fact: RecalledEntry; count: number }> {
    return this.store.change(library => {
      const now = this.now(), all = this.tiers(library), { tiers, entry } = forgetIn(all, ref, now, MEMORY_KEEP.person);
      if (actor === 'bot' && [...all.profile, ...all.log, ...all.notes].some(item => item.id === entry.id && item.via)) fail('Only the person can remove a review proposal.');
      this.keep(library, tiers, now);
      return { fact: entry, count: library.about.length };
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
  async setAbout(list: ReadonlyArray<{ id?: string; text: string }>): Promise<void> {
    await this.store.change(library => {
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
