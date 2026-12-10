import { describe, expect, it } from 'vitest';
import { foldTurns, turnExchanges } from '@orchardworks/agent-client';
import { TimelineRows } from '@orchardworks/agent-client/testing';
import { assistantMessageText, itemChangedText, routineText, standingInstructionsText, taskUpdateText } from '@orchardworks/agent-remote-protocol';
import { activityBlocks } from './activity-runs.js';

const at = Date.parse('2026-11-30T09:00:00Z');
const shape = (blocks: ReturnType<typeof activityBlocks>) => blocks.map(block => block.kind === 'turn' ? `turn${block.index}${block.hidePrompt ? '*' : ''}` : `activity(${block.count}:${block.turns.join(',')})`);
function blocksOf(build: (rows: TimelineRows) => void, revealed: string[] = []) {
  const rows = new TimelineRows('claude', at);
  build(rows);
  return activityBlocks(foldTurns(rows.entries, null), new Set(revealed));
}

describe('Activity runs', () => {
  it('folds the bookkeeping events before the first message into one Activity line', () => {
    const blocks = blocksOf(rows => {
      rows.user(standingInstructionsText('Watch the build.'), { key: 'e1', turnId: 't1' });
      rows.user(routineText({ name: 'work', detail: 'quiet', quiet: true, items: [] }), { key: 'e2', turnId: 't2' });
      rows.user(itemChangedText({ title: 'Track main', what: 'brief changed' }), { key: 'e3', turnId: 't3' });
      rows.user('Hello', { key: 'p1', turnId: 't4' });
      rows.assistant('Hi there.', { key: 'a1', turnId: 't4' });
    });
    expect(shape(blocks)).toEqual(['activity(3:0,1,2)', 'turn3']);
  });

  it('puts the events that opened a turn with an answer into the line before it, and leaves the turn its body', () => {
    const blocks = blocksOf(rows => {
      rows.user(standingInstructionsText('Watch.'), { key: 'e1', turnId: 't1' });
      rows.user(routineText({ name: 'work', detail: 'due', quiet: false, items: [] }), { key: 'e2', turnId: 't2' });
      rows.assistant('The routine found nothing new.', { key: 'a2', turnId: 't2' });
    });
    expect(shape(blocks)).toEqual(['activity(2:0,1)', 'turn1*']);
  });

  it('leaves a lone event on its turn, and a message between events ends a run', () => {
    expect(shape(blocksOf(rows => { rows.user(standingInstructionsText('Watch.'), { key: 'e1', turnId: 't1' }); rows.user('Hello', { key: 'p1', turnId: 't2' }); rows.assistant('Hi.', { key: 'a1', turnId: 't2' }); })))
      .toEqual(['turn0', 'turn1']);
    const blocks = blocksOf(rows => {
      rows.user(standingInstructionsText('Watch.'), { key: 'e1', turnId: 't1' }); rows.user(itemChangedText({ title: 'T', what: 'w' }), { key: 'e2', turnId: 't2' });
      rows.user('Hello', { key: 'p1', turnId: 't3' }); rows.assistant('Hi.', { key: 'a1', turnId: 't3' });
      rows.user(itemChangedText({ title: 'U', what: 'w' }), { key: 'e3', turnId: 't4' }); rows.user(standingInstructionsText('Again.'), { key: 'e4', turnId: 't5' });
    });
    expect(shape(blocks)).toEqual(['activity(2:0,1)', 'turn2', 'activity(2:3,4)']);
  });

  it('keeps what the person must see: a failure, a question card, another assistant\'s answer to them, and a folded turn a search or Trace target is in', () => {
    const failed = blocksOf(rows => {
      rows.user(standingInstructionsText('Watch.'), { key: 'e1', turnId: 't1' });
      rows.user(routineText({ name: 'work', detail: 'due', quiet: false, items: [] }), { key: 'e2', turnId: 't2' });
      rows.tool('Bash', { type: 'shell', command: 'make' }, 'failed', { key: 'x2', turnId: 't2' });
    });
    expect(shape(failed)).toEqual(['activity(2:0,1)', 'turn1*']);
    const card = blocksOf(rows => {
      rows.user(standingInstructionsText('Watch.'), { key: 'e1', turnId: 't1' });
      rows.user(taskUpdateText({ taskId: 't1', kind: 'needs_you', label: 'Logs', body: 'Run npm test?' }), { key: 'c1', turnId: 't2' });
    });
    expect(shape(card)).toEqual(['turn0', 'turn1']);
    const revealed = blocksOf(rows => {
      rows.user(standingInstructionsText('Watch.'), { key: 'e1', turnId: 't1' });
      rows.user(itemChangedText({ title: 'T', what: 'w' }), { key: 'e2', turnId: 't2' });
      rows.user(assistantMessageText({ messageId: 'm000000000001', from: 'Tracker', body: 'Branch is cut.' }), { key: 'e3', turnId: 't3' });
    }, ['e2']);
    expect(shape(revealed)).toEqual(['activity(2:0,1)', 'turn1*', 'turn2']);
  });
});

describe('Activity runs beside marker lines (two-party threads)', () => {
  const asker = 'b_' + 'a'.repeat(32), tracker = 'b_' + 'b'.repeat(32);
  const names = { nameOf: (id: string) => id === tracker ? 'Tracker' : undefined, idOf: (name: string) => name === 'Tracker' ? tracker : undefined };
  const exchangeShape = (blocks: ReturnType<typeof activityBlocks>) => blocks.map(block => block.kind === 'exchanges' ? `exchanges(${block.markers.map(marker => `${marker.direction}:${marker.count}`).join(',')}:${block.turns.join(',')})` : shape([block])[0]!);
  function exchangeBlocks(build: (rows: TimelineRows) => void, revealed: string[] = []) {
    const rows = new TimelineRows('claude', at);
    build(rows);
    const turns = foldTurns(rows.entries, null);
    return activityBlocks(turns, new Set(revealed), turnExchanges(turns, asker, [], names));
  }
  const message = (id: string) => assistantMessageText({ messageId: id, from: 'Tracker', body: `Words of ${id}.` });

  it('turns opened by nothing but other bots\' messages that said nothing are one run of marker lines, merged by bot', () => {
    const blocks = exchangeBlocks(rows => {
      rows.user(message('m000000000001'), { key: 'e1', turnId: 't1' });
      rows.user(message('m000000000002'), { key: 'e2', turnId: 't2' });
      rows.user('Hello', { key: 'p1', turnId: 't3' }); rows.assistant('Hi.', { key: 'a1', turnId: 't3' });
    });
    expect(exchangeShape(blocks)).toEqual(['exchanges(in:2:0,1)', 'turn2']);
  });
  it('a message is no event: it neither joins nor counts in an Activity run, and a run stops at a marker', () => {
    const blocks = exchangeBlocks(rows => {
      rows.user(standingInstructionsText('Watch.'), { key: 'e1', turnId: 't1' });
      rows.user(routineText({ name: 'work', detail: 'quiet', quiet: true, items: [] }), { key: 'e2', turnId: 't2' });
      rows.user(message('m000000000001'), { key: 'e3', turnId: 't3' });
      rows.user(itemChangedText({ title: 'T', what: 'w' }), { key: 'e4', turnId: 't4' });
    });
    expect(exchangeShape(blocks)).toEqual(['activity(2:0,1)', 'exchanges(in:1:2)', 'turn3']);
  });
  it('a turn opened by a message that answers keeps its body, led by its marker in place of its message', () => {
    const blocks = exchangeBlocks(rows => {
      rows.user(message('m000000000001'), { key: 'e1', turnId: 't1' });
      rows.user(message('m000000000002'), { key: 'e2', turnId: 't2' }); rows.assistant('Tracker says the branch is cut.', { key: 'a2', turnId: 't2' });
    });
    expect(exchangeShape(blocks)).toEqual(['exchanges(in:1:0)', 'turn1*']);
  });
  it('a search or Trace target keeps its turn on screen', () => {
    const blocks = exchangeBlocks(rows => {
      rows.user(message('m000000000001'), { key: 'e1', turnId: 't1' });
      rows.user(message('m000000000002'), { key: 'e2', turnId: 't2' });
    }, ['e2']);
    expect(exchangeShape(blocks)).toEqual(['exchanges(in:1:0)', 'turn1*']);
  });
});
