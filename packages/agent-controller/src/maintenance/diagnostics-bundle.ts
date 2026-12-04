import { DIAGNOSTICS_BUNDLE_MAX_BYTES, isSessionIncident, type MachineStatus } from '@orchardworks/agent-remote-protocol';
import { writeZip, type ZipFile } from './zip.js';

/**
 * Diagnostics bundle: one zip an owner can attach to a report, built only from allow-lists.
 *
 * Contract. `buildDiagnosticsBundle(sources, { maxBytes })` returns `{ filename, zip, shortened }`.
 * - It holds `controller.log` and `relay-diagnostics.log` tails, `incidents.json`, `host-status.json`, `providers.json`, `controller-config.json`, `versions.json` and
 *   a `manifest.json`.
 * - Every field comes from an allow-list: a config field only if `CONFIG_ALLOW_LIST` names it and its value has that field's kind; a provider field only if listed; a log
 *   line only as the fields `LOG_FIELDS` names, each token-shaped (no spaces, quotes or `=`), and a line that is not a structured record is dropped; an incident only if it matches its
 *   closed public schema. A field that is not listed cannot appear, whatever its name or value, so there is no list of secret names to keep up to date.
 * - No conversation content, token, key, cookie, environment value or connection file is read by this module; its sources hand it logs, records and status.
 * - The zip is at most `maxBytes` (default the public bound, 5 MB): the log tails are shortened, halving, until it fits, and `shortened` names them.
 *
 * Ports: `DiagnosticsSources`. Mutable state: none.
 */
export interface DiagnosticsSources {
  now(): number;
  controllerLog(): Promise<string>;
  relayLog(): Promise<string>;
  incidents(): Promise<unknown[]>;
  status(): Promise<MachineStatus>;
  providers(): Promise<unknown[]>;
  /** The Controller's configuration as it holds it, secrets and all; only `CONFIG_ALLOW_LIST` leaves this module. */
  config(): Promise<unknown>;
  versions(): Promise<Record<string, string>>;
}

type Kind = 'version' | 'boolean' | 'origin' | `enum:${string}`;
const VERSION = /^\d{1,9}(?:\.\d{1,9}){1,3}(?:[-+][0-9A-Za-z.-]{1,32})?$/;
/** The configuration fields a bundle may carry, and the kind each must have. The Relay's origin is derived from its URL (`relayUrl`) and never copied whole. */
export const CONFIG_ALLOW_LIST: Record<string, Kind> = {
  controllerVersion: 'version', launcherVersion: 'version', nodeVersion: 'version',
  platform: 'enum:darwin|linux|win32', arch: 'enum:arm64|x64|arm|ia32', supervisor: 'enum:launchd|systemd|windows',
  launcherManaged: 'boolean', remoteUpdate: 'boolean', relayOrigin: 'origin',
};

function value(kind: Kind, raw: unknown): unknown {
  if (kind === 'boolean') return typeof raw === 'boolean' ? raw : undefined;
  if (kind === 'version') return typeof raw === 'string' && VERSION.test(raw) ? raw : undefined;
  if (kind === 'origin') {
    if (typeof raw !== 'string') return undefined;
    try { const url = new URL(raw); return url.protocol === 'https:' || url.protocol === 'http:' ? `${url.protocol}//${url.host}` : undefined; } catch { return undefined; }
  }
  return typeof raw === 'string' && kind.slice(5).split('|').includes(raw) ? raw : undefined;
}

export function reportConfig(source: unknown): Record<string, unknown> {
  if (!source || typeof source !== 'object' || Array.isArray(source)) return {};
  const report: Record<string, unknown> = {};
  for (const [name, kind] of Object.entries(CONFIG_ALLOW_LIST)) {
    const raw = name === 'relayOrigin' ? Object.getOwnPropertyDescriptor(source, 'relayUrl')?.value : Object.getOwnPropertyDescriptor(source, name)?.value;
    const clean = value(kind, raw);
    if (clean !== undefined) report[name] = clean;
  }
  return report;
}

const PROVIDER_FIELDS = { providerId: /^[a-z][a-z0-9_-]{0,63}$/, version: VERSION, path: /^(?:\/|[A-Za-z]:[\\/])[^\0\r\n]{0,500}$/ } as const;
export function reportProvider(source: unknown): Record<string, unknown> | undefined {
  if (!source || typeof source !== 'object') return undefined;
  const read = (name: string) => Object.getOwnPropertyDescriptor(source, name)?.value;
  const providerId = read('providerId');
  if (typeof providerId !== 'string' || !PROVIDER_FIELDS.providerId.test(providerId)) return undefined;
  const version = read('version'), path = read('path'), enabled = read('enabled');
  return { providerId, ...(typeof enabled === 'boolean' ? { enabled } : {}), ...(typeof version === 'string' && PROVIDER_FIELDS.version.test(version) ? { version } : {}),
    ...(typeof path === 'string' && PROVIDER_FIELDS.path.test(path) ? { path } : {}) };
}

/** The fields of a log record that may leave this machine. Free text such as `message` is not among them. */
const LOG_FIELDS = new Set(['timestamp', 'time', 'event', 'level', 'reason', 'code', 'status', 'state', 'outcome', 'operation', 'providerId', 'version', 'pid', 'connectionId', 'uplinkGeneration',
  'retryAttempt', 'retryDelayMs', 'closeCode', 'durationMs', 'registered', 'action']);
const TOKEN = /^[A-Za-z0-9_.:+-]{1,80}$/;

export function scrubLogLines(text: string): { text: string; dropped: number } {
  const kept: string[] = []; let dropped = 0;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let record: unknown;
    try { record = JSON.parse(line); } catch { dropped += 1; continue; }
    if (!record || typeof record !== 'object' || Array.isArray(record)) { dropped += 1; continue; }
    const clean: Record<string, string | number | boolean> = {};
    for (const [name, raw] of Object.entries(record)) {
      if (!LOG_FIELDS.has(name)) continue;
      if (typeof raw === 'number' && Number.isFinite(raw)) clean[name] = raw;
      else if (typeof raw === 'boolean') clean[name] = raw;
      else if (typeof raw === 'string' && TOKEN.test(raw)) clean[name] = raw;
    }
    if (Object.keys(clean).length) kept.push(JSON.stringify(clean)); else dropped += 1;
  }
  return { text: kept.join('\n'), dropped };
}

const LOG_TAIL_BYTES = 1024 * 1024;
/** The last whole lines of `text` that fit in `bytes`. */
function tail(text: string, bytes: number): { text: string; cut: boolean } {
  if (Buffer.byteLength(text) <= bytes) return { text, cut: false };
  const lines = text.split('\n'); const kept: string[] = []; let size = 0;
  for (let index = lines.length - 1; index >= 0; index--) {
    size += Buffer.byteLength(lines[index]!) + 1;
    if (size > bytes) break;
    kept.unshift(lines[index]!);
  }
  return { text: kept.join('\n'), cut: true };
}

export class BundleTooLargeError extends Error { constructor() { super('The diagnostics bundle does not fit its size bound.'); this.name = 'BundleTooLargeError'; } }

export async function buildDiagnosticsBundle(sources: DiagnosticsSources, options: { maxBytes?: number } = {}): Promise<{ filename: string; zip: Buffer; shortened: string[] }> {
  const maxBytes = options.maxBytes ?? DIAGNOSTICS_BUNDLE_MAX_BYTES;
  const [controller, relay, incidents, status, providers, config, versions] = await Promise.all([
    sources.controllerLog().catch(() => ''), sources.relayLog().catch(() => ''), sources.incidents().catch(() => []), sources.status(), sources.providers().catch(() => []),
    sources.config().catch(() => undefined), sources.versions().catch(() => ({})),
  ]);
  const logs = [{ name: 'controller.log', ...scrubLogLines(controller) }, { name: 'relay-diagnostics.log', ...scrubLogLines(relay) }];
  const json = (data: unknown) => Buffer.from(`${JSON.stringify(data, null, 2)}\n`);
  const fixed: ZipFile[] = [
    { name: 'host-status.json', data: json(status) },
    { name: 'incidents.json', data: json(incidents.filter(isSessionIncident)) },
    { name: 'providers.json', data: json(providers.flatMap(provider => reportProvider(provider) ?? [])) },
    { name: 'controller-config.json', data: json(reportConfig(config)) },
    { name: 'versions.json', data: json(Object.fromEntries(Object.entries(versions).filter(([, item]) => typeof item === 'string' && VERSION.test(item)))) },
  ];
  const created = new Date(sources.now()).toISOString();
  for (let budget = LOG_TAIL_BYTES; ; budget = Math.floor(budget / 2)) {
    const shortened: string[] = [];
    const files: ZipFile[] = logs.map(log => { const cut = tail(log.text, budget); if (cut.cut) shortened.push(log.name); return { name: log.name, data: Buffer.from(cut.text ? `${cut.text}\n` : '') }; });
    const manifest = json({ createdAt: created, files: [...fixed, ...files].map(file => ({ name: file.name, bytes: file.data.length })), shortened, droppedLogLines: logs.reduce((sum, log) => sum + log.dropped, 0) });
    const zip = writeZip([{ name: 'manifest.json', data: manifest }, ...fixed, ...files]);
    if (zip.length <= maxBytes) return { filename: `host-diagnostics-${created.replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}.zip`, zip, shortened };
    if (budget < 1024) throw new BundleTooLargeError();
  }
}
