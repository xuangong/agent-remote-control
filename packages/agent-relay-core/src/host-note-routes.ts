import { HOST_NOTE_HISTORY, HOST_NOTE_LIMIT, HOST_NOTE_WHY_LIMIT, type HostNoteAuthor } from '@orchardworks/agent-remote-protocol';
import { type Access } from './access.js';
import { BrokerError, type Host } from './broker-types.js';
import { type BrokerState } from './broker-state.js';
import { type HostNotes } from './host-notes.js';
import { json } from './http-replies.js';
import { readBody, type RouteGroup } from './request-input.js';

/**
 * A Host's environment note over HTTP, under `/v1/remote/hosts/<id>/note`.
 *
 * Contract: GET answers the current note to anyone who may use the Host (the owner and the people it is lent to) and the edit history to the
 * owner alone; PUT `{ text, why? }` replaces the note and POST `note/restore` `{ version }` writes an earlier version again, both for the owner
 * only. An edit made here is the person's (`{ kind: 'person' }`). Every answer has the shape `{ id, note, canEdit, limit, history? }` with
 * `note` null when there is none and `history` newest first.
 */
export interface HostNoteRoutesPorts { access: Access; brokerState: BrokerState; notes: HostNotes }

export function createHostNoteRoutes({ access, brokerState, notes }: HostNoteRoutesPorts): RouteGroup {
  const person: HostNoteAuthor = { kind: 'person' };
  const answer = (host: Host, subject: string | undefined, status = 200) => json(status, {
    id: host.id, note: notes.read(host) ?? null, canEdit: access.owner(subject), limit: HOST_NOTE_LIMIT,
    ...(access.owner(subject) ? { history: notes.history(host), historyLimit: HOST_NOTE_HISTORY } : {}),
  });
  return async (request, _context, url, subject) => {
    const match = /^\/v1\/remote\/hosts\/([^/]+)\/note(\/restore)?$/.exec(url.pathname);
    if (!match) return undefined;
    access.requireAccess(match[1]!, subject);
    const host = brokerState.hosts.get(match[1]!)!;
    if (match[2]) {
      if (request.method !== 'POST') return json(405, { error: 'Method is not allowed.' });
      access.requireOwner(subject);
      const body = await readBody(request);
      if (Object.keys(body).some(key => key !== 'version') || !Number.isSafeInteger(body.version)) throw new BrokerError(400, 'invalid_request', 'Name the version to restore.');
      await notes.restore(host, { version: body.version as number, by: person });
      return answer(host, subject);
    }
    if (request.method === 'GET') return answer(host, subject);
    if (request.method !== 'PUT') return json(405, { error: 'Method is not allowed.' });
    access.requireOwner(subject);
    const body = await readBody(request);
    if (Object.keys(body).some(key => key !== 'text' && key !== 'why') || typeof body.text !== 'string' || (body.why !== undefined && typeof body.why !== 'string')) {
      throw new BrokerError(400, 'invalid_request', `Give the note as text (at most ${HOST_NOTE_LIMIT} characters) and, if you like, a reason of at most ${HOST_NOTE_WHY_LIMIT}.`);
    }
    await notes.write(host, { text: body.text, by: person, ...(body.why !== undefined ? { why: body.why } : {}) });
    return answer(host, subject);
  };
}
