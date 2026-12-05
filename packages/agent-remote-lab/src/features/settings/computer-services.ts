import type { HttpPreviewClient } from '@orchardworks/agent-client';
import type { HostPairingService, RemoteHost } from '../../kernel/remote-host.js';
import type { VscodeTunnelService } from '../../kernel/vscode-tunnel.js';
import type { SmartReadingService } from './SmartReading.js';
import type { WarmSessionsService } from './WarmSessions.js';

/** What the Computers group reads from the page: the Hosts, the services that act on them and the preview wiring. */
export interface ComputerServices {
  readonly hosts: readonly RemoteHost[];
  readonly loaded: boolean;
  readonly service: HostPairingService & Partial<SmartReadingService> & Partial<WarmSessionsService>;
  readonly previewClient: HttpPreviewClient;
  readonly tunnelService: VscodeTunnelService;
  /** The Host whose preview list is already in the page's preview scope, if any. */
  readonly activePreviewHostId?: string;
  openPreviewSource(sessionId: string, itemId: string, hostId: string): void;
  onRevoked(): void;
  /** Reads the Hosts again, for a change that shows in their list (a new name). */
  refreshHosts?(): void;
}
