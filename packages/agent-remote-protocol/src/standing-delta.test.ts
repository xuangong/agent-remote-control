import { describe, expect, it } from 'vitest';
import { BOT_INSTRUCTIONS_VERSION, botInstructions, coreInstructions, parseTaskInputs, standingDelta, standingUpdateText, toldOf, type AccountContext, type BotFact } from './index.js';

const fact = (n: number, text = `Fact ${n}.`): BotFact => ({ id: `f${String(n).padStart(8, '0')}`, text });
const account: AccountContext = { about: [{ id: 'f0000000a', text: 'Prefers short answers.' }], timeZone: 'Europe/Berlin', skills: [{ name: 'release-notes', description: 'Write release notes.' }] };

describe('the standing update note', () => {
  it('is absent when nothing the session holds changed', () => {
    const memory = [fact(1), fact(2)];
    expect(standingDelta(toldOf(memory, account), memory, account)).toEqual({ kind: 'none' });
  });

  it('lists what was added, replaced and removed in memory, about the person and skills, and nothing else', () => {
    const told = toldOf([fact(1), fact(2)], account);
    const next: AccountContext = { about: [{ id: 'f0000000a', text: 'Prefers long answers.' }, { id: 'f0000000b', text: 'Lives in Berlin.' }], timeZone: 'Europe/Berlin', skills: [] };
    const delta = standingDelta(told, [fact(1, 'Fact 1 changed.'), fact(3)], next);
    expect(delta.kind).toBe('note');
    const text = (delta as { text: string }).text;
    expect(text.split('\n')[0]).toBe(`[Your standing instructions · v${BOT_INSTRUCTIONS_VERSION} · update]`);
    expect(text).toContain('the latest wins');
    expect(text).toContain('~ f00000001 · Fact 1 changed.'.replace('f00000001', fact(1).id));
    expect(text).toContain(`+ ${fact(3).id} · Fact 3.`);
    expect(text).toContain(`- ${fact(2).id}`);
    expect(text).toContain('~ f0000000a · Prefers long answers.');
    expect(text).toContain('+ f0000000b · Lives in Berlin.');
    expect(text).toContain('- release-notes');
    expect(text).not.toContain('Europe/Berlin');
    expect(text).not.toContain('Your mission');
  });

  it('tells a changed time zone as a line of the about section', () => {
    const told = toldOf([], account);
    const delta = standingDelta(told, [], { ...account, timeZone: 'Asia/Tokyo' });
    expect((delta as { text: string }).text).toContain('~ timezone · Time zone: Asia/Tokyo');
  });

  it('falls back to the full text when the note would be longer than half of the base instructions and the lists', () => {
    const memory = [fact(1)];
    const told = toldOf(memory, {});
    // Only the profile is sent: 24 entries in 4,000 characters of the bot's and as many of the person's.
    const many = Array.from({ length: 24 }, (_, i) => fact(i + 1, `${'A fact that changed. '.repeat(7)}${i}`));
    expect(standingDelta(told, many, { about: many.map(item => ({ ...item, id: `f1${item.id.slice(2)}` })) })).toEqual({ kind: 'full' });
  });

  it('falls back to the full text after forty lines', () => {
    const facts = Array.from({ length: 20 }, (_, i) => fact(i + 1, 'x'.repeat(200)));
    const told = toldOf(facts, { about: facts.map(item => ({ ...item, id: `f1${item.id.slice(2)}` })) });
    expect(standingDelta(told, [], {})).toEqual({ kind: 'full' });
  });

  it('parses as the standing frame with update set, so it shows as one collapsed line', () => {
    const text = standingUpdateText('Memory:\n+ f1 · A.');
    const [input] = parseTaskInputs(text)!;
    expect(input).toMatchObject({ kind: 'standing', version: BOT_INSTRUCTIONS_VERSION, update: true });
    expect((input as { body: string }).body.endsWith('the latest wins.\nMemory:\n+ f1 · A.')).toBe(true);
    expect(parseTaskInputs(`[Your standing instructions · v${BOT_INSTRUCTIONS_VERSION}]\nbody`)).toEqual([{ kind: 'standing', version: BOT_INSTRUCTIONS_VERSION, body: 'body' }]);
  });
});

describe('the core part of the standing text', () => {
  it('holds the base, the primary role and the mission and nothing the shared sections hold', () => {
    const core = coreInstructions('Lead.', { primary: true });
    expect(core).toContain('Your mission:\nLead.');
    expect(core).toContain('primary bot');
    expect(core).not.toContain('Your memory');
    expect(core).not.toContain('About the person');
  });
});
