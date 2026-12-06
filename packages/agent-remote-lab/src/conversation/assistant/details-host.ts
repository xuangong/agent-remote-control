import { createContext } from 'react';
import type { ConversationSync } from '@orchardworks/agent-client';
import type { WindowBotDetails } from '@orchardworks/agent-remote-protocol';
import type { MenuEntry } from '../../ui/Menu.js';
import type { CardAction } from './AssistantCard.js';
import type { SubagentState } from '../../kernel/bot-roster.js';
import type { SubagentParentRef } from './SubagentDetails.js';

/** An assistant on a computer whose Controller was uninstalled: the computer's name, when, and how its place removes the assistant. */
export interface AssistantUninstalled { readonly host: string; readonly at?: number; remove?(): void }

/** Where an assistant runs, as its place knows it: the Host's name and whether it is online, the agent and the agents before a handoff. */
export interface AssistantWhere { readonly host: string; /** The Host's id: the row then names the computer as the page does and links to its page. */ readonly hostId?: string; readonly online?: boolean; readonly uninstalledAt?: number; readonly provider: string; /** Whether the Host offers the provider (found and switched on); absent while its providers are not known. */ readonly providerAvailable?: boolean; readonly earlier: readonly string[] }

/**
 * Where an assistant's details open and what its place adds to them. Bot mode provides the details panel beside the
 * conversation, or a sheet on a phone; a Window tile opens them over its window. The conversation renders the details
 * itself, since the process mode, the settings and the files come from its session.
 */
export interface AssistantDetailsHost {
  readonly surface: 'panel' | 'sheet';
  /** The panel the details go into; a sheet needs none. */
  readonly slot?: HTMLElement | null;
  readonly open: boolean;
  setOpen(open: boolean): void;
  /** The card's actions, which the assistant's place owns: one visible (Pin to a workbench), the others in its ⋯ menu (Label…, Sleep or Wake, Hide, Remove). */
  readonly action?: CardAction;
  readonly actions?: readonly MenuEntry[];
  /** Stores a new avatar for the assistant, on every device. */
  readonly setPicture?: (picture: NonNullable<WindowBotDetails['picture']>) => void;
  /** Stores the assistant's own name, on every device; absent where it cannot be stored (a session in no group). */
  readonly rename?: (name: string) => void;
  readonly where?: AssistantWhere;
  /** Its computer's Controller was uninstalled: the Now tab says so, with Remove for this assistant and a way to Computers. */
  readonly uninstalled?: AssistantUninstalled;
  /** The assistant's newest reply as its list row has it: a conversation not loaded yet shows it as its last bubble. */
  readonly latestReply?: string;
  /**
   * The conversation is a native subagent or a bot's work session (a sub-session): its details are its own (its parent, its state and, for a
   * work session, its goal), never an assistant's.
   */
  readonly subagent?: { readonly hostId?: string; readonly title: string; readonly kind?: 'subagent' | 'work'; readonly parent?: SubagentParentRef; readonly state?: SubagentState; readonly goal?: string };
  /** A place in the host's top bar for the conversation's own tools (its search). */
  readonly tools?: HTMLElement | null;
  /** The conversation says whether it is behind the Relay, for the host's top bar; undefined once it has caught up or left. */
  reportSync?(sync: ConversationSync | undefined): void;
}

export const AssistantDetailsHostContext = createContext<AssistantDetailsHost | undefined>(undefined);
