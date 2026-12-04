/**
 * The names of Hosts: the one a person gives a computer, the one the machine reports, and how a list tells two equal names apart.
 *
 * Contract: pure functions. A person's name is account-owned display data kept by the Relay; it never replaces what the machine
 * reports, and a Controller that registers again does not change it. `effectiveHostName` is what every surface shows.
 * `disambiguateHostNames` returns one display label per Host id; only Hosts whose names collide (ignoring case and surrounding
 * space) get the last four characters of their id appended, so a label stays stable while its Host keeps its name.
 */
export const HOST_NAME_LIMIT = 64;
export const HOST_NAME_SUFFIX_LENGTH = 4;

/** A name as it is stored, or undefined when it is not text, is empty once cleaned, or is longer than the limit. */
export function normalizeHostName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const cleaned = value.replace(/[\u0000-\u001f\u007f]+/g, match => match.includes('\n') || match.includes('\t') ? ' ' : '').replace(/\s+/g, ' ').trim();
  return cleaned.length > 0 && cleaned.length <= HOST_NAME_LIMIT ? cleaned : undefined;
}

export function effectiveHostName(host: { name: string; customName?: string | undefined }): string {
  return host.customName ?? host.name;
}

export function disambiguateHostNames(hosts: ReadonlyArray<{ id: string; name: string }>): Map<string, string> {
  const key = (name: string) => name.trim().toLowerCase();
  const counts = new Map<string, number>();
  for (const host of hosts) counts.set(key(host.name), (counts.get(key(host.name)) ?? 0) + 1);
  return new Map(hosts.map(host => [host.id, counts.get(key(host.name))! > 1 ? `${host.name.trim()} · ${host.id.slice(-HOST_NAME_SUFFIX_LENGTH)}` : host.name]));
}
