// Generate a single Worker binding from an independently reviewed list of pseudonymous registrations.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const hash = parts => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

export function initialDrainBinding({ count, writers }) {
  if (!Array.isArray(writers) || writers.length !== count || count < 1 || count > 128) throw Error();
  const selected = writers.map(({ host, installation }) => {
    if (!digest(host) || !digest(installation)) throw Error();
    return host + installation;
  }).sort();
  if (new Set(writers.map(row => row.host)).size !== count || new Set(writers.map(row => row.installation)).size !== count) throw Error();
  return ['v2', hash(selected), ...selected].join(':');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { console.log(initialDrainBinding(JSON.parse(readFileSync(0, 'utf8')))); }
  catch {
    console.error('Invalid Team drain inventory. Supply a reviewed count and unique hashed registrations.');
    process.exitCode = 1;
  }
}
