import { createHash, randomUUID } from 'node:crypto';
import { open, readFile, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { isTeamHostCall, type TeamHostCall } from '@orchardworks/agent-remote-protocol';
import type { AgentTurnCounter } from '@orchardworks/agent-provider-sdk';
import type { NativeTurn } from './session-core/chain-turns.js';
import { advances, fields, validCounter } from './turn-counters.js';

type Call = Extract<TeamHostCall, { action: 'chain_turn' }>;
type Owner = Call['owner'];
type Entry = { call: Call; native?: NativeTurn; prepared?: boolean };
type Stream = { ids: string[]; pending: Entry[]; counter?: NativeTurn['cumulative'] };
const digest = (items: string[]) => createHash('sha256').update(JSON.stringify(items)).digest('hex');
const key = (owner: Owner) => digest([owner.providerId, owner.nativeSessionId]);

/** Persist native terminals before transmission. Only a durable ACK can advance a session's FIFO. */
export class ChainReports {
  private streams: Record<string, Stream> = {};
  private writes = Promise.resolve();
  private sending = new Map<string, Promise<void>>();
  private warned = new Set<string>();
  private closed = false;
  private retryAt = new Map<string, number>();
  constructor(private directory: string, private request: (call: Call) => Promise<unknown>,
    private counters?: (provider: string, session: string, endingAt: string) => Promise<AgentTurnCounter[] | undefined>) {}
  async restore() {
    const read = (name: string) => readFile(join(this.directory, name), 'utf8').catch(e => {
      if (e.code !== 'ENOENT') throw e;
      return undefined;
    });
    // A failed final replacement may leave the newer, fully synced queue in the staging file.
    const json = await read('chain-reports.next') ?? await read('chain-reports.json') ?? '{}';
    const streams: Record<string, Stream> = JSON.parse(json);
    if (!streams || Array.isArray(streams) || typeof streams !== 'object') throw new Error('Invalid chain reports.');
    for (const [k, s] of Object.entries(streams)) {
      if (!/^[a-f0-9]{64}$/.test(k) || !Array.isArray(s.ids) || new Set(s.ids).size !== s.ids.length ||
          s.ids.some(id => !/^[a-f0-9]{64}$/.test(id)) || !Array.isArray(s.pending) || s.pending.length > s.ids.length ||
          s.counter && !validCounter(s.counter) || s.pending.some(({ call }, i) => {
            const n = s.ids.length - s.pending.length + i;
            return !isTeamHostCall(call) || call.action !== 'chain_turn' || key(call.owner) !== k ||
              call.receipt?.id !== s.ids[n] || call.receipt?.sequence !== n + 1;
          })) throw new Error('Invalid saved chain report.');
    }
    this.streams = streams;
  }
  private save() {
    const json = JSON.stringify(this.streams);
    const write = this.writes.then(async () => {
      const temp = join(this.directory, randomUUID() + '.tmp');
      const file = await open(temp, 'wx', 0o600);
      try {
        try { await file.writeFile(json); await file.sync(); } finally { await file.close(); }
        const staged = join(this.directory, 'chain-reports.next');
        await rename(temp, staged);
        await rename(staged, join(this.directory, 'chain-reports.json'));
      } finally { await unlink(temp).catch(() => {}); }
    });
    this.writes = write.catch(() => {});
    return write;
  }
  private warn(k: string) {
    if (!this.warned.has(k)) console.warn('Chain accounting pending for session %s. Check native counters, storage and Relay compatibility.', k.slice(0, 12));
    this.warned.add(k);
  }
  async enqueue(call: Call, native?: NativeTurn) {
    const k = key(call.owner), s = this.streams[k] ??= { ids: [], pending: [] };
    const id = digest([k, native?.id || randomUUID()]);
    if (!s.ids.includes(id)) {
      const next = { ...call, receipt: { id, sequence: s.ids.length + 1 } };
      if (!isTeamHostCall(next)) throw new Error('Invalid chain report.');
      s.ids.push(id);
      s.pending.push({ call: next, native });
    }
    try { await this.save(); } catch { this.warn(k); return; }
    void this.flush(k, s);
  }
  maintenanceStatus() {
    return Object.entries(this.streams).map(([key, stream]) => ({ key, pending: stream.pending.length,
      acknowledged: stream.ids.length - stream.pending.length, lastAck: stream.ids[stream.ids.length - stream.pending.length - 1], sending: this.sending.has(key) }));
  }
  blocked(owner: Owner) { return !!this.streams[key(owner)]?.pending.length; }
  retry() {
    for (const [k, s] of Object.entries(this.streams)) if (s.pending.length) void this.flush(k, s);
  }
  private flush(k: string, s: Stream) {
    const active = this.sending.get(k);
    if (active) return active;
    if ((this.retryAt.get(k) ?? 0) > Date.now()) return;
    this.retryAt.delete(k);
    const send = this.drain(s).then(() => { this.warned.delete(k); }, () => this.warn(k)).finally(() => this.sending.delete(k));
    this.sending.set(k, send);
    return send;
  }
  private async drain(s: Stream) {
    while (!this.closed && s.pending.length) {
      const entry = s.pending[0]!;
      if (!entry.prepared) {
        try { await this.prepare(entry.call, entry.native, s.counter); }
        catch (error) { this.retryAt.set(key(entry.call.owner), Date.now() + 30_000); throw error; }
        if (this.closed) return;
        entry.prepared = true;
      }
      await this.save();
      if (this.closed) return;
      const ack = await this.request(entry.call);
      // A restored Controller behind the Relay cannot assume its local prefix agrees with the newer cursor.
      if (ack && typeof ack === 'object' && 'stale' in ack && ack.stale) throw new Error('Check the saved chain receipt prefix.');
      if (this.closed) return;
      s.counter = entry.native?.cumulative;
      s.pending.shift();
      await this.save();
    }
  }
  async prepare(call: Call | Extract<TeamHostCall, { action: 'routine_turn' }>, native?: NativeTurn, counter?: Stream['counter']) {
    const owner = call.action === 'routine_turn' ? call.target : call.owner;
    if (owner.providerId !== 'codex' || !native?.cumulative) return;
    const current = native.cumulative, session = owner.nativeSessionId;
    if (native.session !== session || !validCounter(current)) throw new Error('Invalid native counter.');
    let previous = native.previous;
    if (!previous) {
      // At upgrade the first live total can include years of earlier chat. Charge only the named terminal.
      const turns = await this.counters?.('codex', session, native.id);
      const i = turns?.findIndex(t => t.id === native.id) ?? -1;
      const match = turns?.[i];
      if (!match || match.tokens !== current.tokens || fields.some(f => match.parts[f] !== current.parts[f])) throw new Error('Missing native baseline.');
      previous = turns?.[i - 1] ?? { tokens: 0, parts: {} };
    }
    if (!validCounter(previous) || !advances(previous, current) || counter && !advances(counter, previous)) throw new Error('Counter regression.');
    call.tokens = current.tokens - previous.tokens;
    call.usage = { ...call.usage, ...Object.fromEntries(fields.map(f => [f, (current.parts[f] ?? 0) - (previous!.parts[f] ?? 0)])) };
    if (!isTeamHostCall(call)) throw new Error('Invalid usage.');
  }
  async close() {
    this.closed = true;
    await this.writes;
  }
}
