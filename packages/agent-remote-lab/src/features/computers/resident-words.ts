import { NATIVE_PROCESS_KINDS, NATIVE_RELEASE_REASONS, type MachineResident } from '@orchardworks/agent-remote-protocol';
import type { MessageKey } from '@orchardworks/agent-client';

type Translate = (key: MessageKey, values?: Record<string, string | number>) => string;

/**
 * What a computer's panel says of the native processes its Controller keeps: "Resident N/M" (no cap while there is no budget), the processes by kind that
 * are there, whether memory pressure is releasing, and the releases since the Controller started by reason. A kind or reason with none is left out.
 */
export function residentWords(resident: MachineResident, t: Translate): { line: string; releases: string } {
  const head = resident.cap === undefined ? t('hosts.maintenance.residentUncapped', { count: resident.resident }) : t('hosts.maintenance.resident', { count: resident.resident, cap: resident.cap });
  const kinds = NATIVE_PROCESS_KINDS.filter(kind => resident.kinds[kind] > 0).map(kind => t(`hosts.maintenance.kind.${kind}` as MessageKey, { count: resident.kinds[kind] }));
  const line = [head, ...kinds, resident.pressure.length ? t('hosts.maintenance.residentPressure') : ''].filter(Boolean).join(' · ');
  const reasons = NATIVE_RELEASE_REASONS.filter(reason => resident.releases[reason] > 0).map(reason => t(`hosts.maintenance.release.${reason}` as MessageKey, { count: resident.releases[reason] }));
  return { line, releases: reasons.length ? t('hosts.maintenance.releases', { list: reasons.join(' · ') }) : '' };
}
