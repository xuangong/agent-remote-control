import type { SessionChannelServerMessage } from '@orchardworks/agent-remote-protocol';

export type WindowGroupsFrame = Extract<SessionChannelServerMessage, { type: 'window_groups' }>;
/** The revision of every group of the account, as the Relay last said; `loaded` is false until its first snapshot arrived. */
export interface WindowGroupRevisionsView { loaded: boolean; revisions: ReadonlyMap<string, number> }

/** The account's group catalog by revision, as the Relay shares it on the activity channel. */
export class WindowGroupRevisionsStore {
  private loaded = false;
  private readonly revisions = new Map<string, number>();
  private readonly listeners = new Set<(view: WindowGroupRevisionsView) => void>();

  apply(frame: WindowGroupsFrame): void {
    if (frame.snapshot) { this.revisions.clear(); this.loaded = true; }
    for (const group of frame.groups) this.revisions.set(group.id, group.revision);
    for (const id of frame.removed ?? []) this.revisions.delete(id);
    this.notify();
  }

  view(): WindowGroupRevisionsView { return { loaded: this.loaded, revisions: new Map(this.revisions) }; }

  subscribe(listener: (view: WindowGroupRevisionsView) => void): () => void {
    this.listeners.add(listener);
    listener(this.view());
    return () => { this.listeners.delete(listener); };
  }

  dispose(): void { this.listeners.clear(); this.revisions.clear(); this.loaded = false; }

  private notify(): void {
    const view = this.view();
    for (const listener of [...this.listeners]) listener(view);
  }
}
