import { PRESENCE_HISTORY_LIMIT, PRESENCE_HISTORY_MS, type OfflineReason, type PresenceAbnormal, type PresenceState, type PresenceTransition } from '@orchardworks/agent-remote-protocol';

/**
 * Presence ledger: the Relay's record of how each bot's presence changed, and of the abnormal episodes among those changes (`bot-presence.md`, P4 to P9).
 *
 * Contract.
 * - L1 `observe(bot, observation)` takes the bot's presence as the shared rule derived it (`derivePresence`) with what makes it abnormal. An observation equal to the current one
 *   records nothing; a different one records a transition: from, to, the reason and failure codes, the Host and provider, the time and how long the bot stayed in the state it left.
 *   An unknown presence (nothing derived) is no observation: the bot keeps its current record.
 * - L2 History keeps the last `PRESENCE_HISTORY_LIMIT` transitions of a bot and nothing older than `PRESENCE_HISTORY_MS`; the current record is never dropped. `history` is newest first.
 * - L3 An abnormal observation (offline other than the Host's reconnect grace, working with no progress, a request for the person that is no longer pending) opens one incident per
 *   cause per bot: the first transition of a cause asks the incident port, later transitions of the same cause while it is open only count a repeat on their record. The cause is the abnormal kind
 *   with its reason, not the failure code. A cause clears on the first observation that is neither abnormal nor the reconnect grace, so a Host that flaps stays one incident.
 * - L4 A cause whose Host cannot be reached (offline, uninstalled) is reported to the incident port when the Host is reachable again, with how long it lasted; the transition that began it receives the incident id then.
 *   A port that fails or answers nothing leaves the transition without an incident id and is not asked again for that episode.
 * - L5 Nothing here holds conversation content: codes, ids, words of the Relay's own table and numbers.
 *
 * Ports: the clock and the incident sink. The ledger is in memory: it is rebuilt from the next observations after a Relay restart.
 */
export interface PresenceObservation {
  readonly state: PresenceState;
  readonly reason?: OfflineReason;
  readonly failure?: string;
  readonly abnormal?: PresenceAbnormal;
  readonly hostId?: string;
  readonly providerId?: string;
  readonly reasonWords?: string;
  /** The Host can be asked now (its Controller is connected): an incident for this observation can be written at once. */
  readonly reachable: boolean;
}
export interface PresenceCurrent { readonly state: PresenceState; readonly since: number; readonly reason?: OfflineReason; readonly failure?: string; readonly reasonWords?: string; readonly hostId?: string; readonly providerId?: string; readonly abnormal?: PresenceAbnormal; readonly incidentId?: string }
/** What the incident port is told: the cause and its codes, never more. */
export interface PresenceIncidentRequest { readonly botKey: string; readonly hostId: string | undefined; readonly cause: PresenceAbnormal; readonly reason?: string; readonly failure?: string; readonly providerId?: string; readonly durationMs?: number }
export interface PresenceLedgerPorts {
  now(): number;
  /** Writes an incident for an abnormal presence and answers its id, or undefined when it could not. */
  incident(request: PresenceIncidentRequest): Promise<string | undefined>;
}

/** One run of the same abnormal cause: the transitions that entered it, and the incident that tells of it once written. */
interface Episode { key: string; transitions: PresenceTransition[]; observation: PresenceObservation; startedAt: number; reported: boolean; incidentId?: string }
interface Entry { current?: { value: PresenceCurrent; signature: string }; history: PresenceTransition[]; episode?: Episode; pending?: Episode }

const signature = (observation: PresenceObservation) => JSON.stringify([observation.state, observation.reason, observation.failure, observation.abnormal]);
const causeOf = (observation: PresenceObservation) => observation.abnormal ? `${observation.abnormal}:${observation.reason ?? ''}` : undefined;

export function createPresenceLedger(ports: PresenceLedgerPorts) {
  const entries = new Map<string, Entry>();
  const entryOf = (botKey: string): Entry => { let entry = entries.get(botKey); if (!entry) { entry = { history: [] }; entries.set(botKey, entry); } return entry; };

  function prune(entry: Entry): void {
    const oldest = ports.now() - PRESENCE_HISTORY_MS;
    while (entry.history.length && entry.history[0]!.at < oldest) entry.history.shift();
    while (entry.history.length > PRESENCE_HISTORY_LIMIT) entry.history.shift();
  }

  /** Writes the episode's incident and gives its id to the transition that began it and to the current record while it still describes the episode. */
  async function report(botKey: string, entry: Entry, episode: Episode, durationMs?: number): Promise<void> {
    episode.reported = true;
    const { observation } = episode;
    let id: string | undefined;
    try {
      id = await ports.incident({ botKey, hostId: observation.hostId, cause: observation.abnormal!, ...(observation.reason ? { reason: observation.reason } : {}), ...(observation.failure ? { failure: observation.failure } : {}),
        ...(observation.providerId ? { providerId: observation.providerId } : {}), ...(durationMs === undefined ? {} : { durationMs }) });
    } catch { id = undefined; }
    if (!id) return;
    episode.incidentId = id;
    for (const transition of episode.transitions) (transition as { incidentId?: string }).incidentId = id;
    if (entry.episode === episode && entry.current?.value.abnormal) entry.current = { ...entry.current, value: { ...entry.current.value, incidentId: id } };
  }

  return {
    observe(botKey: string, observation: PresenceObservation | undefined): PresenceTransition | undefined {
      if (!observation) return undefined;
      const entry = entryOf(botKey), now = ports.now(), sign = signature(observation), cause = causeOf(observation);
      // A Host that is reachable again reports what it could not while it was away.
      if (observation.reachable && entry.pending && entry.pending.reported === false) {
        const pending = entry.pending; entry.pending = undefined;
        void report(botKey, entry, pending, now - pending.startedAt);
      }
      // The episode ends on a reading that is neither abnormal nor the Host's grace.
      if (!cause && observation.reason !== 'reconnecting') { entry.episode = undefined; entry.pending = undefined; }
      if (entry.current?.signature === sign) { prune(entry); return undefined; }
      const previous = entry.current?.value;
      const transition: PresenceTransition = { at: now, ...(previous ? { from: previous.state, previousMs: Math.max(0, now - previous.since) } : {}), to: observation.state,
        ...(observation.reason ? { reason: observation.reason } : {}), ...(observation.failure ? { failure: observation.failure } : {}), ...(observation.reasonWords ? { reasonWords: observation.reasonWords } : {}),
        ...(observation.hostId ? { hostId: observation.hostId } : {}), ...(observation.providerId ? { providerId: observation.providerId } : {}), ...(observation.abnormal ? { abnormal: observation.abnormal } : {}) };
      const value: PresenceCurrent = { state: observation.state, since: now, ...(observation.reason ? { reason: observation.reason } : {}), ...(observation.failure ? { failure: observation.failure } : {}),
        ...(observation.reasonWords ? { reasonWords: observation.reasonWords } : {}), ...(observation.hostId ? { hostId: observation.hostId } : {}), ...(observation.providerId ? { providerId: observation.providerId } : {}),
        ...(observation.abnormal ? { abnormal: observation.abnormal } : {}) };
      entry.current = { value, signature: sign };
      if (cause) {
        const open = entry.episode;
        if (open && open.key === cause) {
          // The same cause again while its incident is open: one more repeat, the same incident.
          (transition as { repeats?: number }).repeats = open.transitions.length + 1;
          if (open.incidentId) { (transition as { incidentId?: string }).incidentId = open.incidentId; entry.current = { ...entry.current, value: { ...value, incidentId: open.incidentId } }; }
          open.transitions.push(transition); open.observation = observation;
        } else {
          const episode: Episode = { key: cause, transitions: [transition], observation, startedAt: now, reported: false };
          (transition as { repeats?: number }).repeats = 1;
          entry.episode = episode;
          if (observation.reachable) void report(botKey, entry, episode);
          else entry.pending = episode;
        }
      }
      entry.history.push(transition);
      prune(entry);
      return transition;
    },
    current(botKey: string): PresenceCurrent | undefined { const entry = entries.get(botKey); if (!entry) return undefined; prune(entry); return entry.current?.value; },
    /** Newest first. */
    history(botKey: string): PresenceTransition[] { const entry = entries.get(botKey); if (!entry) return []; prune(entry); return [...entry.history].reverse(); },
    /** A bot that is no longer in the roster has no record. */
    retain(botKeys: ReadonlySet<string>): void { for (const key of [...entries.keys()]) if (!botKeys.has(key)) entries.delete(key); },
  };
}
export type PresenceLedger = ReturnType<typeof createPresenceLedger>;
