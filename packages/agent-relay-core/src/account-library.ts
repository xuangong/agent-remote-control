/**
 * What the account keeps for all its bots (shared-memory-and-skills design): facts about the person and the skill library. A bot
 * writes either as itself and the person edits both; a skill takes effect when saved, and each write keeps the revision it replaced.
 */
import { ABOUT_FACTS, STYLE_LIMIT, accountContext, RESERVED_SKILL_NAMES, SKILL_HISTORY, SKILL_LIBRARY_BYTES, SKILL_LIMIT, isAccountLibrary, isSkillBody, isSkillDescription, isSkillFiles, isSkillName, skillBytes,
  type AboutFact, type AccountContext, type AccountShare, type AccountLibrary, type Skill, type SkillFile, type SkillRevision } from '@orchardworks/agent-remote-protocol';
import { assertWritable, forgotten, newFactId, remembered } from './bot-memory.js';

export interface LibraryStore { read(): AccountLibrary; change<T>(update: (library: AccountLibrary) => T): Promise<T> }
/** An in-memory store, for a broker without saved state. */
export function memoryLibrary(): LibraryStore {
  let state: AccountLibrary = { about: [], skills: [] };
  return { read: () => state, change: async update => { const draft = structuredClone(state); const value = update(draft); state = draft; return value; } };
}

const fail = (message: string): never => { throw new Error(message); };
const SECRET = /sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY|\b(?:password|passwd|secret|token|api[_ -]?key)\s*[:=]\s*\S{6,}/i;
const fold = (text: string) => text.toLocaleLowerCase('en');
export interface SkillInput { name: string; description: string; body: string; files?: readonly SkillFile[] }

export class Library {
  constructor(private readonly store: LibraryStore, private readonly now: () => number, private readonly newId: () => string = newFactId) {}
  view(): AccountLibrary { return this.store.read(); }

  /** A fact about the person, written by a bot (by) or the person; the same text is one fact, replace names the fact it takes the place of. */
  async remember(by: string | undefined, text: string, replace?: string, via?: 'review'): Promise<{ fact: AboutFact; count: number; before?: string }> {
    if (by) assertWritable('about', text);
    if (SECRET.test(text)) fail('That looks like a secret; facts about the person are not for keys, passwords or tokens.');
    return this.store.change(library => {
      const before = replace === undefined ? undefined : library.about.find(item => item.id === replace || fold(item.text) === fold(replace))?.text;
      const { memory, fact } = remembered(library.about.map(({ id, text: body }) => ({ id, text: body })), text, replace, this.newId, ABOUT_FACTS);
      library.about = this.merge(library.about, memory, by, via);
      return { fact: library.about.find(item => item.id === fact.id)!, count: library.about.length, ...(before !== undefined ? { before } : {}) };
    });
  }
  async forget(ref: string): Promise<{ fact: AboutFact; count: number }> {
    return this.store.change(library => {
      const { memory, fact } = forgotten(library.about.map(({ id, text }) => ({ id, text })), ref);
      const gone = library.about.find(item => item.id === fact.id)!;
      library.about = this.merge(library.about, memory, undefined);
      return { fact: gone, count: library.about.length };
    });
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
      library.about = this.merge(library.about, list.map(item => { const id = item.id && !ids.has(item.id) ? item.id : this.newId(); ids.add(id); return { id, text: item.text.replace(/\s+/g, ' ').trim() }; }).filter(item => item.text), undefined);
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
    const { about, skills, style } = this.store.read();
    return { ...(style ? { style } : {}), about: about.map(({ id, text, via }) => ({ id, text, ...(via ? { via } : {}) })), ...(timeZone ? { timeZone } : {}), skills: skills.map(({ name, description, version }) => ({ name, description, version })) };
  }
  context(providerId: string, timeZone: string | undefined): AccountContext { return accountContext(this.share(timeZone), providerId); }
}
