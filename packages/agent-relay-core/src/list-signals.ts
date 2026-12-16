import { CHANGE_SIGNAL_LISTS, encodeSessionChannelServerMessage, PROTOCOL_VERSION, type ChangeSignalList, type ListChange } from '@orchardworks/agent-remote-protocol';
import type { BrokerScheduler } from './transport.js';

/** A list's signal goes out at most this often: changes within it are told together. */
export const LIST_SIGNAL_MS = 1_000;
/** How often the lists are read again while pages listen, for changes no commit announces (a Host whose reconnect grace ended). */
export const LIST_RECHECK_MS = 5_000;

/** What each list a page reads stands at: values compared by identity (a committed record, or the text of the answer). */
export type ListFingerprints = Record<ChangeSignalList, readonly unknown[]>;
export interface ListSignalChannel { subject: string; sent: Map<ChangeSignalList, number>; send(json: string): void }
export interface ListSignalPorts {
  fingerprints(subject: string): ListFingerprints;
  /** The open channels that asked for list signals. */
  channels(): Iterable<ListSignalChannel>;
  timers: BrokerScheduler;
  now(): number;
  /** `LIST_SIGNAL_MS` and `LIST_RECHECK_MS` unless given. */
  signalMs?: number;
  recheckMs?: number;
}

const same = (a: readonly unknown[] | undefined, b: readonly unknown[]) => !!a && a.length === b.length && a.every((value, index) => value === b[index]);

/**
 * Tells pages which lists changed (`lists_changed`), so a page reads one again only then instead of polling it: each account's lists are
 * read after a commit, at most once per `LIST_SIGNAL_MS`, and every `LIST_RECHECK_MS` while a page listens; a list's version advances
 * when what it would answer changed. A channel learns the versions at open without a frame, and is sent the lists it has not seen.
 */
export function createListSignals(ports: ListSignalPorts) {
  const accounts = new Map<string, { fingerprints: ListFingerprints; versions: Map<ChangeSignalList, number>; checkedAt: number }>();
  let timer: unknown, recheck: unknown;
  const signalMs = ports.signalMs ?? LIST_SIGNAL_MS, recheckMs = ports.recheckMs ?? LIST_RECHECK_MS;
  const listening = () => [...ports.channels()];
  function account(subject: string) {
    let found = accounts.get(subject);
    if (!found) {
      found = { fingerprints: ports.fingerprints(subject), versions: new Map(CHANGE_SIGNAL_LISTS.map(list => [list, 1])), checkedAt: ports.now() };
      accounts.set(subject, found);
    }
    return found;
  }
  function check() {
    timer = undefined;
    const channels = listening(), subjects = new Set(channels.map(channel => channel.subject));
    for (const subject of [...accounts.keys()]) if (!subjects.has(subject)) accounts.delete(subject);
    for (const subject of subjects) {
      const known = account(subject), next = ports.fingerprints(subject);
      for (const list of CHANGE_SIGNAL_LISTS) if (!same(known.fingerprints[list], next[list])) known.versions.set(list, known.versions.get(list)! + 1);
      known.fingerprints = next; known.checkedAt = ports.now();
    }
    for (const channel of channels) {
      const versions = accounts.get(channel.subject)!.versions;
      const lists: Array<ListChange & { list: ChangeSignalList }> = CHANGE_SIGNAL_LISTS.filter(list => channel.sent.get(list) !== versions.get(list)).map(list => ({ list, version: versions.get(list)! }));
      if (!lists.length) continue;
      const frame = encodeSessionChannelServerMessage({ protocolVersion: PROTOCOL_VERSION, type: 'lists_changed', lists });
      if (frame.status !== 'ok') continue;
      for (const item of lists) channel.sent.set(item.list, item.version);
      try { channel.send(frame.json); } catch { /* A closing channel is dropped by its owner. */ }
    }
    armRecheck(channels.length > 0);
  }
  function armRecheck(wanted: boolean) {
    if (!wanted) { if (recheck !== undefined) ports.timers.clearTimeout(recheck); recheck = undefined; return; }
    if (recheck !== undefined) return;
    recheck = ports.timers.setTimeout(() => { recheck = undefined; changed(); }, recheckMs);
  }
  /** State changed: the lists are read again once the last read is `LIST_SIGNAL_MS` old. */
  function changed() {
    if (timer !== undefined) return;
    const channels = listening();
    if (!channels.length) { armRecheck(false); return; }
    const last = Math.min(...channels.map(channel => accounts.get(channel.subject)?.checkedAt ?? Number.NEGATIVE_INFINITY));
    timer = ports.timers.setTimeout(check, Math.max(0, last + signalMs - ports.now()));
  }
  return {
    changed,
    /** A channel that asked for list signals opened: it starts at the account's current versions. */
    opened(channel: ListSignalChannel) {
      for (const [list, version] of account(channel.subject).versions) channel.sent.set(list, version);
      armRecheck(true);
    },
    close() { if (timer !== undefined) ports.timers.clearTimeout(timer); timer = undefined; armRecheck(false); },
  };
}
