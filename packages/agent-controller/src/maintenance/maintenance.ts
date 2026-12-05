import { isEndProcessRequest, isEndProgramRequest, isRestartRequest, type DiagnosticsBundle, type HostActionEntry, type HostActionHistory, type HostActionNote, type HostMaintenanceAction, type HostMaintenanceRefusal, type MachineStatus } from '@orchardworks/agent-remote-protocol';
import type { MaintenanceAnswer } from './end-process.js';

/**
 * Host maintenance: the five fixed actions of a Host as one set of Controller routes.
 *
 * Contract. `control(request)` answers a `/remote/maintenance/<action>` request or `undefined` for any other path, so the next handler is tried.
 * - `GET status` (recorded when `?record=1`; `?watch=1` renews the sampling lease and returns the history), `GET history`, `POST restart`, `POST end-process`, `POST end-program`, `POST diagnostics`. Any other action name is 404 and a wrong method 405.
 * - A body is exactly the action's fixed shape: a restart's operation id, an end-process target (a pid or an address), an end-program group key, nothing for diagnostics; anything else is 400 and the action
 *   does not run. There is no field that takes a command, a path or a signal.
 * - A diagnostics bundle is recorded as completed or failed; its failure answers 500 without the cause, which may name a path.
 *
 * Ports: status, history, record, restart, endProcess, endProgram, diagnostics. Mutable state: none.
 */
export interface HostMaintenancePorts {
  /** `watch` asks for the recent history and keeps the Controller sampling while the page keeps asking. */
  status(request: { watch: boolean }): Promise<MachineStatus>;
  history(): Promise<HostActionHistory>;
  record(entry: { action: HostMaintenanceAction; outcome: HostActionEntry['outcome']; note: HostActionNote }): Promise<string>;
  restart: { request(body: { operationId: string }): Promise<MaintenanceAnswer> };
  endProcess: { request(body: { pid: number } | { address: string }): Promise<MaintenanceAnswer> };
  endProgram: { request(body: { group: string }): Promise<MaintenanceAnswer> };
  diagnostics(): Promise<{ filename: string; zip: Buffer; shortened: string[] }>;
}

export interface ControlRequest { method: string; path: string; body?: string }
const reply = (status: number, body: unknown) => ({ status, body: JSON.stringify(body) });
const refusal = (status: number, error: string) => reply(status, { code: 'invalid_target', error } satisfies HostMaintenanceRefusal);

export function createHostMaintenance(ports: HostMaintenancePorts) {
  return {
    async control(request: ControlRequest): Promise<{ status: number; body: string } | undefined> {
      const [pathname = '', query = ''] = request.path.split('?', 2);
      const match = /^\/remote\/maintenance\/([a-z-]+)$/.exec(pathname);
      if (!match) return undefined;
      const action = match[1]!;
      const methods: Record<string, string> = { status: 'GET', history: 'GET', restart: 'POST', 'end-process': 'POST', 'end-program': 'POST', diagnostics: 'POST' };
      if (!(action in methods)) return { status: 404, body: '' };
      if (request.method !== methods[action]) return { status: 405, body: '' };
      let body: unknown;
      if (request.method === 'POST') { try { body = JSON.parse(request.body ?? 'null'); } catch { body = undefined; } }
      if (action === 'status') {
        const status = await ports.status({ watch: new URLSearchParams(query).get('watch') === '1' });
        if (new URLSearchParams(query).get('record') === '1') await ports.record({ action: 'status', outcome: 'completed', note: { code: 'status_read' } }).catch(() => undefined);
        return reply(200, status);
      }
      if (action === 'history') return reply(200, await ports.history());
      if (action === 'restart') return isRestartRequest(body) ? asReply(await ports.restart.request(body)) : refusal(400, 'A restart takes an operation id and nothing else.');
      if (action === 'end-process') return isEndProcessRequest(body) ? asReply(await ports.endProcess.request(body)) : refusal(400, 'End a process by its pid or its session address, and nothing else.');
      if (action === 'end-program') return isEndProgramRequest(body) ? asReply(await ports.endProgram.request(body)) : refusal(400, 'End a program by its group key and nothing else.');
      if (!body || typeof body !== 'object' || Object.keys(body).length) return refusal(400, 'A diagnostics bundle takes no options.');
      try {
        const bundle = await ports.diagnostics();
        await ports.record({ action: 'diagnostics', outcome: 'completed', note: { code: 'diagnostics_built', bytes: bundle.zip.length, shortened: bundle.shortened.length } });
        return reply(200, { filename: bundle.filename, bytes: bundle.zip.length, zipBase64: bundle.zip.toString('base64'), shortened: bundle.shortened } satisfies DiagnosticsBundle);
      } catch {
        await ports.record({ action: 'diagnostics', outcome: 'failed', note: { code: 'diagnostics_failed' } }).catch(() => undefined);
        return reply(500, { code: 'bundle_too_large', error: 'The diagnostics bundle could not be built.' } satisfies HostMaintenanceRefusal);
      }
    },
  };
}
const asReply = (answer: MaintenanceAnswer) => reply(answer.status, answer.body);
