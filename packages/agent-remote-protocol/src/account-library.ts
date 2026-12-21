import { Type, type Static } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';
import { BotFact, BotId, LaunchPolicy, STYLE_LIMIT, type AccountContext } from './bots.js';
import { MemoryShelf, MemoryTier, NOTE_DAYS_MAX } from './memory-tiers.js';

/**
 * What an account keeps for all its bots (shared-memory-and-skills design): facts about the person, and a library of skills.
 * Skills are instructions that run with the permissions of the bot that loads them, so each write keeps the revision it replaced.
 */
const strict = { additionalProperties: false } as const;
const time = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });

export const ABOUT_FACTS = 30;
export const SKILL_LIMIT = 50;
export const SKILL_BODY_BYTES = 32 * 1024;
export const SKILL_FILES = 8;
export const SKILL_FILE_BYTES = 32 * 1024;
export const SKILL_LIBRARY_BYTES = 1024 * 1024;
export const SKILL_HISTORY = 10;
/** The providers whose native CLI loads the library's skills from a folder; the others read them from their instructions. */
export const NATIVE_SKILL_PROVIDERS: readonly string[] = ['claude', 'codex'];
/** Names the Controller keeps for its own skills. */
export const RESERVED_SKILL_NAMES: readonly string[] = ['agent-remote'];

/** Who wrote a fact or a revision: a bot's name when a bot did, absent for the person. */
const Author = Type.Optional(Type.String({ minLength: 1, maxLength: 60 }));
export const AboutFact = Type.Object({ id: BotFact.properties.id, text: BotFact.properties.text, by: Author, at: time, via: Type.Optional(Type.Literal('review')) }, strict);
export type AboutFact = Static<typeof AboutFact>;

export const SkillName = Type.String({ pattern: '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$' });
export const SkillDescription = Type.String({ minLength: 1, maxLength: 300, pattern: '^[^\\n\\r]+$' });
export const SkillBody = Type.String({ minLength: 1, maxLength: SKILL_BODY_BYTES });
export const SkillFile = Type.Object({ path: Type.String({ minLength: 1, maxLength: 120, pattern: '^[A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)*$' }), content: Type.String({ maxLength: SKILL_FILE_BYTES }) }, strict);
export type SkillFile = Static<typeof SkillFile>;
export const SkillFiles = Type.Array(SkillFile, { maxItems: SKILL_FILES });

/** One written version of a skill. */
export const SkillRevision = Type.Object({ version: Type.Integer({ minimum: 1 }), description: SkillDescription, body: SkillBody, files: SkillFiles, by: Author, at: time, via: Type.Optional(Type.Literal('review')) }, strict);
export type SkillRevision = Static<typeof SkillRevision>;
/** A skill as it stands, with the revisions it replaced (newest last). */
export const Skill = Type.Object({ name: SkillName, ...SkillRevision.properties, history: Type.Array(SkillRevision, { maxItems: SKILL_HISTORY }) }, strict);
export type Skill = Static<typeof Skill>;

// Proposals live outside every readable tier. Only the owner's chain actions can decide one.
const ProposalId = Type.String({ pattern: '^p[0-9a-f]{32}$' });
const target = Type.Object({ id: BotFact.properties.id, text: BotFact.properties.text, tier: MemoryTier }, strict);
const author = { id: ProposalId, botId: BotId, by: Type.String({ minLength: 1, maxLength: 60 }), at: time };
const write = { text: BotFact.properties.text, tier: MemoryTier, days: Type.Optional(Type.Integer({ minimum: 1, maximum: NOTE_DAYS_MAX })) };
export const AboutProposal = Type.Union([
  Type.Object({ ...author, op: Type.Literal('add'), ...write, via: Type.Optional(Type.Literal('review')) }, strict),
  Type.Object({ ...author, op: Type.Literal('replace'), ...write, target }, strict),
  Type.Object({ ...author, op: Type.Literal('remove'), target }, strict),
]);
export type AboutProposal = Static<typeof AboutProposal>;
/** A bounded record of owner approvals. Deleted fact text is never copied to this record. */
const AboutApproval = Type.Object({ proposal: ProposalId, botId: BotId, at: time, version: time,
  op: Type.Union([Type.Literal('add'), Type.Literal('replace'), Type.Literal('remove')]), fact: BotFact.properties.id }, strict);

/** `about`: the profile of facts about the person. Review proposals in any tier stay private until shared by the person. */
export const AccountLibrary = Type.Object({ launchPolicy: Type.Optional(LaunchPolicy), style: Type.Optional(Type.String({ minLength: 1, maxLength: STYLE_LIMIT })), about: Type.Array(AboutFact, { maxItems: ABOUT_FACTS }),
  aboutApprovals: Type.Optional(Type.Array(AboutApproval, { maxItems: ABOUT_FACTS })),
  aboutVersion: Type.Optional(time), aboutProposals: Type.Optional(Type.Array(AboutProposal, { maxItems: ABOUT_FACTS })),
  aboutShelf: Type.Optional(MemoryShelf), skills: Type.Array(Skill, { maxItems: SKILL_LIMIT }) }, strict);
export type AccountLibrary = Static<typeof AccountLibrary>;
export const emptyLibrary = (): AccountLibrary => ({ about: [], skills: [] });

const utf8Bytes = (text: string) => new TextEncoder().encode(text).length;
/** The bytes a skill's current revision takes. */
export const skillBytes = (skill: Pick<SkillRevision, 'description' | 'body' | 'files'>) =>
  utf8Bytes(skill.description) + utf8Bytes(skill.body) + skill.files.reduce((sum, file) => sum + utf8Bytes(file.path) + utf8Bytes(file.content), 0);
const uniqueNames = (values: ReadonlyArray<{ name: string }>) => new Set(values.map(item => item.name)).size === values.length;
const uniquePaths = (files: readonly SkillFile[]) => new Set(files.map(file => file.path)).size === files.length && files.every(file => !file.path.split('/').some(part => part === '.' || part === '..') && file.path !== 'SKILL.md');
// A saved zero version makes the account unreadable to strict readers that would share pending facts.
export function needsAboutVersion(library: AccountLibrary): boolean {
  if (library.aboutVersion !== undefined) return false;
  return !!library.aboutProposals?.length || [library.about, library.aboutShelf?.log, library.aboutShelf?.notes].some(
    entries => entries?.some(item => item.via === 'review'));
}

/** Whether the value is a library within every limit: sizes, names, paths and the total bytes. */
export function isAccountLibrary(value: unknown): value is AccountLibrary {
  if (!Value.Check(AccountLibrary, value)) return false;
  const library = value as AccountLibrary;
  const proposals = new Set(library.aboutProposals?.map(item => item.id));
  if (proposals.size !== (library.aboutProposals?.length ?? 0)) return false;
  let previous = 0;
  for (const approval of library.aboutApprovals ?? []) {
    if (approval.version <= previous || approval.version > (library.aboutVersion ?? 0) || proposals.has(approval.proposal)) return false;
    previous = approval.version;
    proposals.add(approval.proposal);
  }
  return uniqueNames(library.skills) && new Set(library.about.map(fact => fact.id)).size === library.about.length
    && library.skills.every(skill => uniquePaths(skill.files) && skill.files.length <= SKILL_FILES && skillBytes(skill) <= SKILL_BODY_BYTES + SKILL_FILES * SKILL_FILE_BYTES && !RESERVED_SKILL_NAMES.includes(skill.name))
    && library.skills.reduce((sum, skill) => sum + skillBytes(skill), 0) <= SKILL_LIBRARY_BYTES;
}
export const isSkillFiles = (value: unknown): value is SkillFile[] => Value.Check(SkillFiles, value) && uniquePaths(value as SkillFile[]);

/** The SKILL.md a native CLI reads: frontmatter, then the body. The marker says the Controller wrote the folder. */
export const SKILL_MARKER = 'arc-managed: true';
export const skillFolder = (name: string) => `arc-${name}`;
export function renderSkillMarkdown(skill: Pick<Skill, 'name' | 'description' | 'body'>): string {
  const description = skill.description.replace(/\s+/g, ' ').trim();
  return `---\nname: ${skillFolder(skill.name)}\ndescription: ${JSON.stringify(description)}\nmetadata:\n  ${SKILL_MARKER}\n  version-source: agent-remote-control\n---\n\n${skill.body.trim()}\n`;
}

/** What the person sees of the library: skills in full with the history as bare revisions. */
export interface LibraryView extends AccountLibrary { timeZone?: string }

/** The calls of the person that change the library (sent as chain actions). */
export const LibraryAction = Type.Union([
  Type.Object({ action: Type.Literal('launch_policy_set'), policy: Type.Union([LaunchPolicy, Type.Literal('inherit')]) }, strict),
  Type.Object({ action: Type.Literal('about_decide'), proposal: ProposalId, decision: Type.Union([Type.Literal('approve'), Type.Literal('dismiss')]), version: time }, strict),
  Type.Object({ action: Type.Literal('about_set'), version: Type.Optional(time), about: Type.Array(Type.Object({ id: Type.Optional(BotFact.properties.id), text: BotFact.properties.text }, strict), { maxItems: ABOUT_FACTS }) }, strict),
  // The person removes one fact about them from any tier: the profile is also set whole with about_set, the log and the notes only this way.
  Type.Object({ action: Type.Literal('about_forget'), version: Type.Optional(time), fact: BotFact.properties.id }, strict),
  Type.Object({ action: Type.Literal('style_set'), style: Type.Optional(Type.String({ maxLength: STYLE_LIMIT })) }, strict),
  Type.Object({ action: Type.Literal('skill_save'), name: SkillName, description: SkillDescription, body: SkillBody, files: Type.Optional(SkillFiles) }, strict),
  Type.Object({ action: Type.Literal('skill_delete'), name: SkillName }, strict),
  Type.Object({ action: Type.Literal('skill_restore'), name: SkillName, version: Type.Integer({ minimum: 1 }) }, strict),
]);
export type LibraryAction = Static<typeof LibraryAction>;
export const isSkillName = (value: unknown): value is string => Value.Check(SkillName, value);
export const isSkillDescription = (value: unknown): value is string => Value.Check(SkillDescription, value);
export const isSkillBody = (value: unknown): value is string => Value.Check(SkillBody, value);

/** What the Relay tells a Controller about the account: the shared facts, the time zone, and each skill's name, description and version. */
export interface AccountShare { launchPolicy?: LaunchPolicy; style?: string; about: Array<{ id: string; text: string; via?: 'review' }>; timeZone?: string; skills: Array<{ name: string; description: string; version: number }> }
/** What a bot of this provider is told: the facts and the time zone always, the skills only when its CLI cannot load them itself. */
export function accountContext(share: AccountShare | undefined, providerId: string): AccountContext {
  if (!share) return {};
  // A cached share from an older Relay can still include unconfirmed review proposals.
  const about = share.about.filter(item => !item.via).map(({ id, text }) => ({ id, text }));
  return { ...(share.launchPolicy ? { launchPolicy: share.launchPolicy } : {}), ...(share.style ? { style: share.style } : {}), ...(about.length ? { about } : {}), ...(share.timeZone ? { timeZone: share.timeZone } : {}),
    ...(!NATIVE_SKILL_PROVIDERS.includes(providerId) && share.skills.length ? { skills: share.skills.map(({ name, description }) => ({ name, description })) } : {}) };
}
