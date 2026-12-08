/**
 * What a self-review writes, and how the person undoes it (reflection design R14 to R17). A review is a read-only sub-session of a bot; its
 * one tool, `record_review`, reaches the account's lists through the rules of the bot's own tools (the write scan included) and leaves a
 * journal entry for each change, which the person undoes while the item still reads what the review wrote.
 */
import { MEMORY_KEEP, fitProfile, REVIEW_LOG_KEPT, routineRunChain, REVIEW_WRITES, reviewReason, type BotFact, type RecordReview, type ReviewLogEntry, type ReviewOutcome, type TeamHostCall } from '@orchardworks/agent-remote-protocol';
import { accountDirectory, type Assistant, type AssistantBrokerPorts, type AssistantPorts } from './assistants.js';
import type { Library } from './account-library.js';
import { assertWritable, forgotten, rememberIn } from './bot-memory.js';
import type { SavedTeam } from './team-delivery.js';

type RecordCall = Extract<TeamHostCall, { action: 'record_review' }>;
const fail = (message: string): never => { throw new Error(message); };
const fold = (text: string) => text.replace(/\s+/g, ' ').trim().toLocaleLowerCase('en');
const reasonOf = (error: unknown) => (error instanceof Error ? error.message : 'could not be saved').replace(/^Not saved: /, '').replace(/\s+/g, ' ').slice(0, 160);

export interface ReviewPorts {
  /** The bot a review sub-session belongs to, and the sub-session. */
  reviewCaller(hostId: string, owner: { providerId: string; nativeSessionId: string }): { bot: Assistant; team: SavedTeam } | undefined;
  /** The run of the routine this sub-session carries out gets its reason line. */
  noteRun(chain: string, reason: string): Promise<void>;
  /** The standing bots hold the lists as they stand now: they are told what changed with their next input. */
  libraryChanged(): Promise<void>;
}

export class BotReviews {
  constructor(private readonly broker: AssistantBrokerPorts, private readonly ports: AssistantPorts, private readonly library: Library, private readonly review: ReviewPorts) {}
  private bot(key: string): Assistant { return accountDirectory(this.ports.groups()).find(item => item.key === key) ?? fail('The bot is gone.'); }
  private inbox(teams: readonly SavedTeam[], botId: string): SavedTeam | undefined { return teams.find(team => team.inbox?.botId === botId && team.status === 'active'); }
  private async journal(botId: string, entries: ReviewLogEntry[]): Promise<void> {
    if (!entries.length) return;
    await this.broker.change(teams => {
      const box = this.inbox(teams, botId)?.inbox;
      if (!box) return;
      box.reviewLog = [...box.reviewLog ?? [], ...entries].slice(-REVIEW_LOG_KEPT);
    });
  }
  /** The writes a review sub-session asks for: each is applied or rejected on its own, and the answer says which. */
  async record(hostId: string, call: RecordCall): Promise<{ saved: number; rejected: Array<{ what: string; reason: string }> }> {
    const found = this.review.reviewCaller(hostId, call.owner) ?? fail('Only a self-review records what it learned.');
    const { bot: reviewed, team } = found;
    if ((call.memory?.length ?? 0) > REVIEW_WRITES.memory || (call.about?.length ?? 0) > REVIEW_WRITES.about) fail('A review makes at most 3 memory writes, 2 about-you writes and 1 skill.');
    const chain = routineRunChain(team);
    const run = this.broker.ports.read().flatMap(item => item.inbox?.routines ?? []).flatMap(routine => routine.runs).find(item => item.chain === chain)?.n ?? 1;
    const outcome: ReviewOutcome = { saved: 0, rejected: [] }, entries: ReviewLogEntry[] = [], now = () => this.broker.ports.now();
    const reject = (what: string, error: unknown) => outcome.rejected.push({ what: what.slice(0, 60), reason: reasonOf(error) });
    for (const op of call.memory ?? []) {
      try {
        assertWritable('memory', op.text);
        const bot = this.bot(reviewed.key), setMemory = this.ports.setMemory ?? fail('Memory cannot be changed on this Relay.');
        const was = bot.memory ?? [], before = op.replace === undefined ? undefined : was.find(fact => fact.id === op.replace || fold(fact.text) === fold(op.replace!))?.text;
        // A review writes the profile; a list saved before the tiers keeps what does not fit after it, for the bot's next write to move to its log.
        const { profile, overflow } = fitProfile(was);
        const { tiers, entry: fact } = rememberIn({ profile, log: [], notes: [] }, { text: op.text, tier: 'profile', ...(op.replace !== undefined ? { replace: op.replace } : {}) }, now(), MEMORY_KEEP.bot);
        const memory: BotFact[] = [...tiers.profile.map(({ id, text, via, at }) => ({ id, text, ...(via ? { via } : {}), ...(at !== undefined ? { at } : {}) })), ...overflow];
        if (memory.map(item => item.text).join('\n') === was.map(item => item.text).join('\n')) { outcome.rejected.push({ what: op.text.slice(0, 60), reason: 'already in memory' }); continue; }
        const stamped: BotFact[] = memory.map(item => item.id === fact.id ? { ...item, via: 'review', at: now() } : item);
        await setMemory(bot.groupId, bot.viewId, stamped);
        entries.push({ at: now(), run, kind: 'memory', op: op.replace === undefined ? 'add' : 'replace', id: fact.id, ...(before !== undefined ? { before } : {}), after: fact.text });
        outcome.saved++;
      } catch (error) { reject(op.text, error); }
    }
    for (const op of call.about ?? []) {
      try {
        if (op.verified !== true) fail('the quote was not found in anything the person wrote in what this review read');
        assertWritable('about', op.text);
        const done = await this.library.remember(reviewed.name, op.text, op.replace, 'review');
        entries.push({ at: now(), run, kind: 'about', op: op.replace === undefined ? 'add' : 'replace', id: done.fact.id, ...(done.before !== undefined ? { before: done.before } : {}), after: done.fact.text });
        outcome.saved++;
      } catch (error) { reject(op.text, error); }
    }
    if (call.skill) {
      const { base_version: baseVersion, ...skill } = call.skill;
      try {
        const previous = this.library.get(skill.name);
        const done = await this.library.saveSkill(reviewed.name, skill, baseVersion, false, 'review');
        entries.push({ at: now(), run, kind: 'skill', op: previous ? 'replace' : 'add', id: done.name, ...(previous ? { before: `v${previous.version}` } : {}), after: `v${done.version}` });
        outcome.saved++;
      } catch (error) { reject(skill.name, error); }
    }
    await this.journal(reviewed.key, entries);
    if (outcome.saved) await this.review.libraryChanged();
    if (chain) await this.review.noteRun(chain, reviewReason(outcome));
    return { saved: outcome.saved, rejected: outcome.rejected };
  }
  /** The person undoes one entry of a bot's review journal: the item goes back to what it read before, only while it still reads what the review wrote. */
  async undo(botId: string, index: number): Promise<{ undone: boolean }> {
    const entry = this.inbox(this.broker.ports.read(), botId)?.inbox?.reviewLog?.[index] ?? fail('No such entry of the review journal.');
    if (entry.undone) return { undone: false };
    const same = (current: string | undefined) => current !== undefined && fold(current) === fold(entry.after);
    let undone = false;
    if (entry.kind === 'memory') {
      const bot = this.bot(botId), setMemory = this.ports.setMemory ?? fail('Memory cannot be changed on this Relay.'), memory = bot.memory ?? [], current = memory.find(fact => fact.id === entry.id);
      if (same(current?.text)) {
        const next = entry.op === 'add' ? forgotten(memory, entry.id!).memory : memory.map(fact => fact.id === entry.id ? { id: fact.id, text: entry.before! } : fact);
        await setMemory(bot.groupId, bot.viewId, next); undone = true;
      }
    } else if (entry.kind === 'about') {
      const current = this.library.view().about.find(fact => fact.id === entry.id);
      if (same(current?.text)) { if (entry.op === 'add') await this.library.forget(entry.id!); else await this.library.remember(undefined, entry.before!, entry.id); undone = true; }
    } else {
      const current = this.library.get(entry.id!);
      if (current && `v${current.version}` === entry.after) {
        if (entry.op === 'add') await this.library.deleteSkill(entry.id!); else await this.library.restoreSkill(entry.id!, Number(entry.before!.slice(1)));
        undone = true;
      }
    }
    if (undone) {
      await this.broker.change(teams => { const own = this.inbox(teams, botId)?.inbox?.reviewLog?.[index]; if (own) own.undone = true; });
      await this.review.libraryChanged();
    }
    return { undone };
  }
}
