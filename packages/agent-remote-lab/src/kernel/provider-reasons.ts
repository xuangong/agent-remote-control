import type { MessageKey } from '@orchardworks/agent-client';
import type { HostProviderReasonCode, HostProviderReasonData } from '@orchardworks/agent-remote-protocol';

export interface ProviderReasonWords { key: MessageKey; params?: Record<string, string | number> }

/**
 * The words for a reason code the Host sent, in the person's language; undefined when the Host's facts do not fill the sentence,
 * so the caller shows the Host's own text instead.
 */
export function providerReasonWords(code: HostProviderReasonCode | undefined, data: HostProviderReasonData = {}): ProviderReasonWords | undefined {
  switch (code) {
    case 'not_found': return data.searched === undefined ? undefined : { key: 'hosts.providers.reason.notFound', params: { searched: data.searched } };
    case 'shim_entry_missing': return { key: 'hosts.providers.reason.shimEntryMissing' };
    case 'version_too_old': return data.found === undefined || data.minimum === undefined ? undefined : { key: 'hosts.providers.reason.versionTooOld', params: { found: data.found, minimum: data.minimum } };
    case 'version_check_failed':
      return data.timeoutSeconds !== undefined ? { key: 'hosts.providers.reason.versionTimeout', params: { seconds: data.timeoutSeconds } }
        : data.exitCode !== undefined ? { key: 'hosts.providers.reason.versionExit', params: { code: data.exitCode } }
        : { key: 'hosts.providers.reason.versionFailed' };
    case 'codex_daemon': return { key: 'hosts.providers.reason.codexDaemon' };
    case 'not_absolute': return { key: 'hosts.providers.reason.notAbsolute' };
    case 'not_a_file': return { key: 'hosts.providers.reason.notAFile' };
    case 'runtime_preparing': return { key: 'hosts.providers.reason.runtimePreparing' };
    // The Host's text carries the cause (npm's error) and when it tries again.
    case 'runtime_failed': return undefined;
    default: return undefined;
  }
}
