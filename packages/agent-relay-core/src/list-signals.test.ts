import { expect, it } from 'vitest';
import { createListSignals, LIST_RECHECK_MS, LIST_SIGNAL_MS, type ListFingerprints, type ListSignalChannel } from './list-signals.js';

// The account's lists are stand-ins whose fingerprints the test changes; the timers and the clock are the test's.
function fixture() {
  let now = 0, id = 0;
  const timers = new Map<number, { at: number; run(): void }>();
  const lists: Record<string, ListFingerprints> = { alice: { hosts: ['h1'], teams: ['t1'], chains: [], relations: ['r1'] }, bob: { hosts: ['b1'], teams: [], chains: [], relations: [] } };
  const channels: ListSignalChannel[] = [], frames = new Map<ListSignalChannel, unknown[]>();
  const signals = createListSignals({ now: () => now, fingerprints: subject => lists[subject]!, channels: () => channels,
    timers: { setTimeout(run, delayMs) { const key = ++id; timers.set(key, { at: now + delayMs, run }); return key; }, clearTimeout(key) { timers.delete(key as number); } } });
  const open = (subject: string) => {
    const channel: ListSignalChannel = { subject, sent: new Map(), send: json => frames.get(channel)!.push(JSON.parse(json).lists) };
    frames.set(channel, []); channels.push(channel); signals.opened(channel); return channel;
  };
  /** Advances the clock, running each timer that comes due. */
  const advance = (ms: number) => {
    const until = now + ms;
    for (;;) {
      const next = [...timers].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      timers.delete(next[0]); now = next[1].at; next[1].run();
    }
    now = until;
  };
  return { signals, lists, open, frames: (channel: ListSignalChannel) => frames.get(channel)!, advance, timers: () => timers.size, close: (channel: ListSignalChannel) => channels.splice(channels.indexOf(channel), 1) };
}

it('tells each page the lists that changed, once a second at most, with versions that advance; a commit that changes no list tells nothing', () => {
  const f = fixture(), desk = f.open('alice'), phone = f.open('alice'), other = f.open('bob');
  f.signals.changed(); f.advance(LIST_SIGNAL_MS);
  expect(f.frames(desk)).toEqual([]);
  // Two changes within a second go out together.
  f.lists.alice = { ...f.lists.alice!, hosts: ['h2'] }; f.signals.changed();
  f.advance(10);
  f.lists.alice = { ...f.lists.alice!, teams: ['t2'] }; f.signals.changed();
  f.advance(LIST_SIGNAL_MS);
  expect(f.frames(desk)).toEqual([[{ list: 'hosts', version: 2 }, { list: 'teams', version: 2 }]]);
  expect(f.frames(phone)).toEqual(f.frames(desk));
  expect(f.frames(other)).toEqual([]);
  // Equal values are no change: a list is told only when what it would answer is different.
  f.lists.alice = { ...f.lists.alice!, relations: ['r1'] }; f.signals.changed(); f.advance(LIST_SIGNAL_MS);
  expect(f.frames(desk)).toHaveLength(1);
  f.lists.alice = { ...f.lists.alice!, teams: ['t3'] }; f.signals.changed(); f.advance(LIST_SIGNAL_MS);
  expect(f.frames(desk).at(-1)).toEqual([{ list: 'teams', version: 3 }]);
});

it('starts a new page at the current versions, and reads the lists again every few seconds while a page listens, then stops', () => {
  const f = fixture(), desk = f.open('alice');
  f.lists.alice = { ...f.lists.alice!, hosts: ['h2'] }; f.signals.changed(); f.advance(LIST_SIGNAL_MS);
  const late = f.open('alice');
  // A change no commit announces (a Host's reconnect grace ended) is found by the next read.
  f.lists.alice = { ...f.lists.alice!, hosts: ['h3'] };
  f.advance(LIST_RECHECK_MS);
  expect(f.frames(desk)).toEqual([[{ list: 'hosts', version: 2 }], [{ list: 'hosts', version: 3 }]]);
  expect(f.frames(late)).toEqual([[{ list: 'hosts', version: 3 }]]);
  f.close(desk); f.close(late);
  f.advance(LIST_RECHECK_MS * 3);
  expect(f.timers()).toBe(0);
});
