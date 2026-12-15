import type { ImageUploadReceipt, MessagePart, ResourceRangeState, ResourceResponseState } from '@orchardworks/agent-remote-protocol';
import type { AgentCommand, AgentCommandResult, AgentMessageOptions } from '@orchardworks/agent-remote-protocol';
import type {
  AgentInteractionResponse,
  ResourceBinding,
} from '@orchardworks/agent-remote-protocol';
import { type TimelineSearchOptions, type TimelineSearchProgress, type TimelineSearchMatch, type SessionTakeControlOptions } from '@orchardworks/agent-client';
export { type SessionTakeControlOptions } from '@orchardworks/agent-client';


export interface SessionViewActions {
  takeControl?(options?: SessionTakeControlOptions): Promise<void>;
  editPrompt?(entry: import('@orchardworks/agent-remote-protocol').ProjectedTimelineEntry): Promise<void>;
  searchTimeline?(query: string, options?: TimelineSearchOptions): Promise<TimelineSearchProgress>;
  loadSearchMatch?(match: TimelineSearchMatch, options?: { signal?: AbortSignal }): Promise<void>;
  loadOlder?(): void | Promise<void>;
  retryMessage?(id: string): Promise<void>;
  deleteMessage?(id: string): void;
  sendMessage?(text: string, options?: AgentMessageOptions): Promise<void>;
  sendMessageContent?(content: readonly MessagePart[], options?: AgentMessageOptions & { imageDigests?: Readonly<Record<string, string>> }): Promise<void>;
  uploadResource?: import('./useResourceDraft.js').UploadResource;
  downloadResource?(resourceId: string): Promise<{ blob: Blob; name: string; sha256: string }>;
  uploadImage?(file: Blob, uploadId: string, options?: { signal?: AbortSignal; onProgress?(loaded: number, total: number): void }): Promise<NonNullable<ImageUploadReceipt['attachment']>>;
  steer?(text: string): Promise<void>;
  cancel?(): Promise<void>;
  respondToInteraction?(requestId: string, response: AgentInteractionResponse): Promise<void>;
  requestResource?(binding: ResourceBinding): Promise<void | ResourceResponseState>;
  resolveResource?(locator: string, sourceLocator?: string, options?: { readonly allowFolder?: true }): Promise<ResourceBinding>;
  /** Reads part of an audio or video file on the Host, for a player that streams it. */
  readResourceRange?(locator: string, sourceLocator: string | undefined, offset: number, length: number): Promise<ResourceRangeState>;
  /** Reads the detail of steps whose detail stays on the computer (`client.readDetail`). */
  readDetail?(itemKeys: readonly string[]): Promise<{ readonly onHost: readonly string[] }>;
  setPlanning?(active: boolean): Promise<void>;
  setSessionSetting?(id: string, value: string): Promise<void>;
  listCommands?(): Promise<AgentCommand[]>;
  executeCommand?(id: string, args: string): Promise<AgentCommandResult>;
}

