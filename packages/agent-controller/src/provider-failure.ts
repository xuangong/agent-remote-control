import type { HostProviderReasonCode, HostProviderReasonData } from '@orchardworks/agent-remote-protocol';

/** A provider that cannot start for a reason the person can act on. Only this class's message reaches the website; any other error stays generic. */
export class ProviderUnavailableError extends Error {
  constructor(message: string, readonly code: HostProviderReasonCode, readonly data: HostProviderReasonData = {}) { super(message); this.name = 'ProviderUnavailableError'; }
}

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`;
/** Messages carry names, versions, counts and paths the Controller chose; never program output, command lines or environment values. */
export const providerFailure = {
  notFound(name: string, where: { searched: number } | { path: string }): ProviderUnavailableError {
    return 'searched' in where
      ? new ProviderUnavailableError(`${name} was not found on the Controller's PATH (${plural(where.searched, 'folder')} searched).`, 'not_found', { searched: where.searched })
      : new ProviderUnavailableError(`${name} was not found at ${where.path}.`, 'not_found');
  },
  shimEntryMissing(name: string, shim: string): ProviderUnavailableError {
    return new ProviderUnavailableError(`${name} was found as the command shim ${shim}, but the npm package it starts is missing. Install the native version, or choose its executable.`, 'shim_entry_missing');
  },
  versionTooOld(name: string, found: string, minimum: string): ProviderUnavailableError {
    return new ProviderUnavailableError(`${name} ${found} is older than the ${minimum} this Controller needs.`, 'version_too_old', { found, minimum });
  },
  versionTimedOut(name: string, seconds: number): ProviderUnavailableError {
    return new ProviderUnavailableError(`${name} did not answer --version within ${plural(seconds, 'second')}.`, 'version_check_failed', { timeoutSeconds: seconds });
  },
  versionExited(name: string, exitCode: number): ProviderUnavailableError {
    return new ProviderUnavailableError(`${name} exited with code ${exitCode} when asked for its version.`, 'version_check_failed', { exitCode });
  },
  versionUnreadable(name: string): ProviderUnavailableError {
    return new ProviderUnavailableError(`${name} did not report a version this Controller understands.`, 'version_check_failed');
  },
  notAbsolute(path: string): ProviderUnavailableError { return new ProviderUnavailableError(`${path} is not an absolute path.`, 'not_absolute'); },
  notAFile(path: string): ProviderUnavailableError { return new ProviderUnavailableError(`${path} is not a file.`, 'not_a_file'); },
};
