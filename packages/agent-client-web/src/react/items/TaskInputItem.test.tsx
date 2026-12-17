// @vitest-environment jsdom
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { parseTaskInputs, BOT_INSTRUCTIONS_VERSION, busyNoteText, appendSessionReferences, assistantMessageText, chiefChangedText, stoppedText, restartedText, itemChangedText, itemTagText, joinTaskInputs, workLogText, personWroteText, standingInstructionsText, roomTurnText, taskBriefText, routineText, taskResultText, taskUpdateText, withCutReplyNote } from '@orchardworks/agent-remote-protocol';
import { TaskDirectoryContext } from '../TaskDirectory.js';
import { render } from '../../test/setup.js';
import { UserMessageItem } from './MessageItem.js';
import { foldedEventCount, onlyFoldedEvents } from './TaskInputItem.js';

const message = (text: string) => ({ type: 'user_message' as const, text });

it('shows a sub-session result the Relay wrote as a card with its state and summary, not as the person\'s bubble', async () => {
  const container = await render(<UserMessageItem item={message(taskResultText({ taskId: 't1', outcome: 'finished', title: 'Collect logs', summary: 'The logs are in **/tmp/logs**.' }))} />);
  const card = container.querySelector('.agent-task-input')!;
  expect(card.getAttribute('data-task-kind')).toBe('done');
  expect(card.getAttribute('aria-label')).toBe('Sub-session Collect logs');
  expect(card.textContent).toContain('Sub-session reported');
  expect(card.querySelector('strong')?.textContent).toBe('/tmp/logs');
  // The guidance written for the model stays out of the person's view.
  expect(card.textContent).not.toContain('Check what matters');
  expect(container.querySelector('.agent-message-user')).toBeNull();
});

it('shows a sub-session its first work with who asked, also when a reference note follows it', async () => {
  const text = appendSessionReferences(taskBriefText({ taskId: 't1', from: 'Chief', title: 'Collect logs', brief: 'Collect the build logs.' }),
    { revision: 1, references: [{ address: 'host/codex/main', title: 'Chief', origin: 'source' }] });
  const container = await render(<UserMessageItem item={message(text)} />);
  const card = container.querySelector('.agent-task-input')!;
  expect(card.getAttribute('data-task-kind')).toBe('brief');
  expect(card.textContent).toContain('Work from Chief');
  expect(card.textContent).toContain('Collect the build logs.');
});

it('folds a bot\'s standing instructions into one quiet line, never the person\'s bubble', async () => {
  const container = await render(<UserMessageItem item={message(standingInstructionsText('Watch the build.'))} />);
  const folded = container.querySelector(`details[data-standing-version="${BOT_INSTRUCTIONS_VERSION}"]`)!;
  expect(folded.querySelector('summary')?.textContent).toBe('Standing instructions updated');
  expect(folded.textContent).toContain('Watch the build.');
  expect(container.querySelector('.agent-message-user')).toBeNull();
});

it('folds a due quiet routine into one quiet line that opens to the bot\'s open work', async () => {
  const container = await render(<UserMessageItem item={message(routineText({ name: 'work', detail: 'quiet', quiet: true, items: [{ title: 'Release notes', status: 'waiting', report: 'Publish' }] }))} />);
  const folded = container.querySelector('details[data-routine="work"]')!;
  expect(folded.querySelector('summary')?.textContent).toBe('Routine "work" is due');
  expect(folded.textContent).toContain('Release notes · waiting · Publish');
  expect(container.querySelector('.agent-message-user')).toBeNull();
});

it('folds what the person wrote to a bot into one quiet line that opens to their words', async () => {
  const container = await render(<UserMessageItem item={message(personWroteText({ bot: 'QA', text: 'Skip the flaky test.' }))} />);
  const folded = container.querySelector('details[data-person-wrote="QA"]')!;
  expect(folded.querySelector('summary')?.textContent).toBe('The person wrote to QA');
  expect(folded.textContent).toContain('Skip the flaky test.');
  expect(container.querySelector('.agent-message-user')).toBeNull();
});

it('folds the work log a bot\'s main session is told of into one quiet line that opens to the entries', async () => {
  const container = await render(<UserMessageItem item={message(workLogText({ lines: ['2026-11-28 10:00 · in "Notes" · the person asked: Ready? → Yes.'], total: 1 }))} />);
  const folded = container.querySelector('details[data-work-log-new="1"]')!;
  expect(folded.querySelector('summary')?.textContent).toBe('Work log: 1 new entry');
  expect(folded.textContent).toContain('Ready? → Yes.');
  expect(container.querySelector('.agent-message-user')).toBeNull();
});

it('keeps a sub-session\'s result a card, and shows what needs the person and what the person wrote to it as cards too', async () => {
  const text = joinTaskInputs([taskUpdateText({ taskId: 't1', kind: 'needs_you', label: 'Logs', body: 'Run npm test?' }), taskUpdateText({ taskId: 't1', kind: 'told', label: 'Logs', body: 'Skip the docs.' }),
    taskUpdateText({ taskId: 't1', kind: 'progress', label: 'Logs', body: 'Found logs.' }),
    taskUpdateText({ taskId: 't1', kind: 'blocked', label: 'Logs', body: 'Need scope.' }),
    taskResultText({ taskId: 't1', outcome: 'interrupted', title: 'Logs', summary: 'The turn was interrupted.' })]);
  const container = await render(<UserMessageItem item={message(text)} />);
  expect([...container.querySelectorAll('.agent-task-input')].map(card => [card.getAttribute('data-task-kind'), card.querySelector('.agent-task-kicker')?.textContent])).toEqual([
    ['needs_you', 'A sub-session needs you'], ['told', 'You wrote to a sub-session'], ['progress', 'Sub-session progress'], ['blocked', 'Sub-session blocked'], ['interrupted', 'Sub-session was interrupted']]);
});

it('keeps text the person typed as their own bubble, even when it looks like a frame', async () => {
  const container = await render(<UserMessageItem item={message('[Sub-session t1 · result · Collect logs]\nAll good.')} />);
  expect(container.querySelector('.agent-task-input')).toBeNull();
  expect(container.querySelector('.agent-message-user')?.textContent).toContain('All good.');
});

it('shows updates that arrived together as one group of cards, each opening its sub-session where the page can', async () => {
  const opened: string[] = [];
  const text = joinTaskInputs([taskUpdateText({ taskId: 't2', kind: 'needs_you', label: 'Deploy', body: 'Run npm test?' }),
    taskResultText({ taskId: 't1', outcome: 'failed', title: 'Collect logs', summary: 'The runner is offline.' })]);
  const container = await render(<TaskDirectoryContext.Provider value={{ canOpen: id => id === 't1', open: id => { opened.push(id); }, owned: () => [] }}>
    <UserMessageItem item={message(text)} /></TaskDirectoryContext.Provider>);
  const cards = [...container.querySelectorAll('.agent-task-input')];
  expect(cards.map(card => [card.getAttribute('data-task-kind'), card.querySelector('.agent-task-kicker')?.textContent])).toEqual([['needs_you', 'A sub-session needs you'], ['failed', 'Sub-session could not finish']]);
  expect(cards[0]!.querySelector('.agent-task-open')).toBeNull();
  (cards[1]!.querySelector('.agent-task-open') as HTMLButtonElement).click();
  expect(opened).toEqual(['t1']);
});

it('offers no Open on a brief, which is already in the sub-session\'s conversation', async () => {
  const text = taskBriefText({ taskId: 't1', from: 'Chief', title: 'Collect logs', brief: 'Collect them.' });
  const container = await render(<TaskDirectoryContext.Provider value={{ canOpen: () => true, open: () => {}, owned: () => [] }}><UserMessageItem item={message(text)} /></TaskDirectoryContext.Provider>);
  expect(container.querySelector('.agent-task-input')).not.toBeNull();
  expect(container.querySelector('.agent-task-open')).toBeNull();
});

it('folds messages from another assistant into one line per sender beside task cards', async () => {
  const text = joinTaskInputs([taskResultText({ taskId: 't1', outcome: 'finished', title: 'Collect logs', summary: 'Attached.' }),
    assistantMessageText({ messageId: 'm000000000001', from: 'Tracker', body: 'Branch is cut.' }), assistantMessageText({ messageId: 'm000000000002', from: 'Tracker', replyTo: 'm00000000000a', body: 'Tag pushed.' })]);
  const container = await render(<UserMessageItem item={message(text)} />);
  expect(container.querySelectorAll('.agent-task-input')).toHaveLength(1);
  const folded = container.querySelector('details.agent-assistant-messages')!;
  expect(folded.querySelector('summary')?.textContent).toBe('2 messages from Tracker');
  expect(folded.hasAttribute('open')).toBe(false);
  expect(folded.textContent).toContain('Tag pushed.');
});

it('folds a room\'s turn into one line naming the room', async () => {
  const container = await render(<UserMessageItem item={message(roomTurnText({ roomId: 'r1', name: 'Release', messages: [{ name: 'Chief', text: 'Ready?' }], minutesLeft: 5 }))} />);
  expect(container.querySelector('details[data-room-id="r1"] summary')?.textContent).toBe('Your turn in Release · 1 new message');
});

it('folds two or more bookkeeping events of one entry into one Activity line, and shows each plainly once it is open', async () => {
  const text = joinTaskInputs([itemChangedText({ title: 'Track main', what: 'retitled to "Track trunk"; brief changed' }), chiefChangedText({ to: 'bot', bot: 'Tracker', from: 'Chief', chief: 'Reviewer' })]);
  const container = await render(<UserMessageItem item={message(text)} />);
  const group = container.querySelector('.orchard-activity-group')!;
  expect(group.querySelector('.orchard-disclosure-button')?.textContent).toBe('2 background events');
  expect(container.querySelector('details[data-item-change]')).toBeNull();
  await act(async () => (group.querySelector('.orchard-disclosure-button') as HTMLButtonElement).click());
  const lines = [...container.querySelectorAll('details[data-item-change]')];
  expect(lines.map(line => line.getAttribute('data-item-change'))).toEqual(['item_changed', 'chief_changed']);
  expect(lines.map(line => line.querySelector('summary')?.textContent)).toEqual(['Item "Track main" changed', 'Chief changed']);
  expect(lines[0]!.textContent).toContain('retitled to "Track trunk"; brief changed');
  expect(lines[1]!.textContent).toContain('your chief is now Reviewer');
  expect(container.querySelector('.agent-message-user')).toBeNull();
});

it('shows a stop of everything the bot ran as one quiet line naming who stopped it (coordination gaps design 1)', async () => {
  const container = await render(<UserMessageItem item={message(stoppedText({ by: 'the person', turns: 1, subSessions: 2, runs: 0, messages: 3, reason: 'Wrong branch.' }))} />);
  const line = container.querySelector('details[data-item-change="stopped"]')!;
  expect(line.querySelector('summary')?.textContent).toBe('Stopped by the person');
  expect(line.textContent).toContain('1 turn, 2 sub-sessions, 3 messages withdrawn · Wrong branch.');
  expect(container.querySelector('.agent-message-user')).toBeNull();
});

it('shows the notice of a Controller restart as one line saying since when by the person\'s own clock, with what ended beneath (sub-session results R9, timeline-turns C22)', async () => {
  // The person is in Shanghai (UTC+8), whatever zone the test machine has: 11:00 UTC is their 19:00, a minute before now.
  const zone = process.env.TZ;
  process.env.TZ = 'Asia/Shanghai';
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.parse('2026-12-10T11:01:00Z'));
  const container = await render(<UserMessageItem item={message(restartedText({ since: '2026-12-10T11:00Z', turn: true, background: 1 }))} />)
    .finally(() => { vi.useRealTimers(); if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; });
  const line = container.querySelector('details[data-item-change="restarted"]')!;
  expect(line.querySelector('summary')?.textContent).toBe('Controller restarted · Today 19:00 · work ended');
  expect(line.querySelector('summary')?.textContent).not.toContain('2026-12-10T11:00Z');
  expect(line.textContent).toContain('your running turn and 1 background task');
  expect(container.querySelector('.agent-message-user')).toBeNull();
});

it('never shows the note of a cut reply the Controller gave the runtime: the restart stays one line and the person\'s bubble their own words (IM audit N26)', async () => {
  const words = 'The keeper climbed the stairs';
  const restart = await render(<UserMessageItem item={message(withCutReplyNote(restartedText({ since: '2026-12-10T11:00Z', turn: true, background: 0 }), words))} />);
  expect(restart.querySelectorAll('details[data-item-change="restarted"]')).toHaveLength(1);
  expect(restart.textContent).not.toContain(words);
  expect(restart.querySelector('.agent-message-user')).toBeNull();
  const note = { revision: 1, references: [{ address: 'host/codex/main', title: 'Chief', origin: 'source' as const }] };
  for (const item of [message(withCutReplyNote('Please continue the story.', words)), message(withCutReplyNote(appendSessionReferences('Please continue the story.', note), words)),
    { ...message(withCutReplyNote('Please continue the story.', words)), content: [{ type: 'text' as const, text: 'Please continue the story.' }, { type: 'text' as const, text: withCutReplyNote('', words) }] }]) {
    const person = await render(<UserMessageItem item={item} />);
    expect(person.querySelector('.agent-message-user')?.textContent).toContain('Please continue the story.');
    expect(person.textContent).not.toContain(words);
    expect(person.textContent).not.toContain('cut-reply');
  }
});

it('shows no line for the first standing instructions a session is given, which ride with a restart\'s notice; a change is still shown (IM audit N26)', async () => {
  const restart = restartedText({ since: '2026-12-10T11:00Z', turn: true, background: 0 });
  const first = await render(<UserMessageItem item={message(joinTaskInputs([standingInstructionsText(undefined, undefined, undefined, undefined, undefined, true), restart]))} />);
  expect(first.querySelectorAll('details[data-item-change="restarted"]')).toHaveLength(1);
  expect(first.querySelector('[data-standing-version]')).toBeNull();
  expect(first.textContent).not.toContain('Standing instructions updated');
  expect(foldedEventCount(parseTaskInputs(standingInstructionsText(undefined, undefined, undefined, undefined, undefined, true))!)).toBe(0);
  const changed = await render(<UserMessageItem item={message(joinTaskInputs([standingInstructionsText('Ship on Friday.'), restart]))} />);
  expect(changed.querySelectorAll('[data-standing-version]')).toHaveLength(1);
});

it('keeps a single event as its own line, and cards beside folded events stay visible', async () => {
  const single = await render(<UserMessageItem item={message(itemChangedText({ title: 'Track main', what: 'brief changed' }))} />);
  expect(single.querySelector('.orchard-activity-group')).toBeNull();
  expect(single.querySelector('details[data-item-change] summary')?.textContent).toBe('Item "Track main" changed');
  const text = joinTaskInputs([taskUpdateText({ taskId: 't1', kind: 'needs_you', label: 'Logs', body: 'Run npm test?' }), standingInstructionsText('Watch.'), itemChangedText({ title: 'T', what: 'w' })]);
  const mixed = await render(<UserMessageItem item={message(text)} />);
  expect(mixed.querySelector('.agent-task-input')).not.toBeNull();
  expect(mixed.querySelector('.orchard-activity-group .orchard-disclosure-button')?.textContent).toBe('2 background events');
});

it('keeps the restart line in sight beside folded events, and an entry with one never joins a run of background events', async () => {
  const text = joinTaskInputs([standingInstructionsText('Watch.'), itemChangedText({ title: 'T', what: 'w' }), restartedText({ since: '2026-12-10T11:00Z', turn: true, background: 0 })]);
  const container = await render(<UserMessageItem item={message(text)} />);
  expect(container.querySelector('.orchard-activity-group .orchard-disclosure-button')?.textContent).toBe('2 background events');
  const line = container.querySelector('details[data-item-change="restarted"]')!;
  expect(line.closest('.orchard-activity-group')).toBeNull();
  expect(line.querySelector('summary')?.textContent).toMatch(/^Controller restarted · .+ · work ended$/);
  const inputs = parseTaskInputs(text)!;
  expect(onlyFoldedEvents(inputs)).toBe(false);
  expect(foldedEventCount(inputs)).toBe(2);
});

it('names the item an assignment serves in the folded line, and off the text, for a message and a brief', async () => {
  const tag = itemTagText({ key: 7, title: 'Run the regression', from: 'Chief' });
  const container = await render(<UserMessageItem item={message(assistantMessageText({ messageId: 'm123456789abc', from: 'Chief', tag, body: 'Watch the build.' }))} />);
  const folded = container.querySelector('details[data-message-ids]')!;
  expect(folded.querySelector('summary')?.textContent).toBe('Message from Chief · Item 7');
  expect(folded.querySelector('.agent-task-item')?.textContent).toBe('Item 7 · Run the regression');
  expect(folded.textContent).not.toContain('[Item');
  const brief = await render(<UserMessageItem item={message(taskBriefText({ taskId: 't1', from: 'Chief', title: 'Regression', brief: 'Run it.', tag }))} />);
  expect(brief.querySelector('.agent-task-input .agent-task-item')?.textContent).toBe('Item 7 · Run the regression');
  expect(brief.querySelector('.agent-task-input')?.textContent).not.toContain('[Item');
});

it('shows the note that a bot\'s own main session is busy too long as one quiet line, never the person\'s bubble (operating model 2.5)', async () => {
  const container = await render(<UserMessageItem item={message(busyNoteText({ turnMs: 12 * 60_000, stepMs: 3 * 60_000, over: 'both' }))} />);
  expect(container.querySelector('[data-busy-turn="12"]')?.textContent).toBe('Main session busy: 12 min in this turn, 3 min in this step');
  expect(container.textContent).not.toContain('create_sub_session');
  expect(container.querySelector('.agent-message-user')).toBeNull();
});
