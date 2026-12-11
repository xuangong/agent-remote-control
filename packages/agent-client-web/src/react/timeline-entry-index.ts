const selector = '[data-entry-key]';

/**
 * Whether an entry has a place on the screen. The entries of a turn the browser has not rendered (content-visibility: auto, a turn far from
 * the viewport) all report the turn's collapsed box, so none of them is a line a reader can be on.
 */
export const rendered = (entry: HTMLElement): boolean => typeof entry.checkVisibility !== 'function' || entry.checkVisibility({ contentVisibilityAuto: true });

/** Index only rendered entries; geometry is read lazily so reflow cannot stale it. */
export class TimelineEntryIndex {
  private root?: HTMLElement;
  private observer?: MutationObserver;
  private dirty = true;
  private entries: HTMLElement[] = [];
  private keys = new Map<string, HTMLElement>();
  private current = 0;
  /** Whether the last `at` passed over rows not rendered yet at the top: the row it returned is below the line the reader sees. */
  unrenderedAtTop = false;

  refresh(root: HTMLElement): this {
    if (this.root !== root) {
      this.dispose();
      this.root = root;
      this.dirty = true;
      this.observer = new MutationObserver(records => this.changed(records));
      this.observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-entry-key'] });
    }
    this.changed(this.observer?.takeRecords() ?? []);
    if (this.dirty) {
      this.entries = Array.from(root.querySelectorAll<HTMLElement>(selector));
      this.keys = new Map(this.entries.map(entry => [entry.dataset.entryKey!, entry]));
      this.current = Math.min(this.current, Math.max(0, this.entries.length - 1));
      this.dirty = false;
    }
    return this;
  }
  private changed(records: MutationRecord[]): void {
    if (this.dirty) return;
    this.dirty = records.some(record => record.type === 'attributes' || [...Array.from(record.addedNodes), ...Array.from(record.removedNodes)]
      .some(node => node instanceof Element && (node.matches(selector) || !!node.querySelector(selector))));
  }
  get(key: string): HTMLElement | undefined { return this.keys.get(key); }
  at(top: number): HTMLElement | undefined {
    this.unrenderedAtTop = false;
    for (const index of [this.current, this.current - 1, this.current + 1]) {
      const entry = this.entries[index];
      if (!entry) continue;
      const bounds = entry.getBoundingClientRect();
      if (bounds.top <= top && bounds.bottom > top && rendered(entry)) { this.current = index; return entry; }
    }
    let low = 0;
    let high = this.entries.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (this.entries[middle]!.getBoundingClientRect().bottom > top) high = middle;
      else low = middle + 1;
    }
    while (low < this.entries.length && !rendered(this.entries[low]!)) { low++; this.unrenderedAtTop = true; }
    this.current = Math.min(low, Math.max(0, this.entries.length - 1));
    return this.entries[low];
  }
  /** The entry after `entry` in the timeline, rendered or not (a row that just arrived renders in a later frame). */
  next(entry: HTMLElement): HTMLElement | undefined {
    const index = this.entries.indexOf(entry);
    return index < 0 ? undefined : this.entries[index + 1];
  }
  /** The rendered entry after `entry` in the timeline, if there is one. */
  after(entry: HTMLElement): HTMLElement | undefined {
    for (let index = this.entries.indexOf(entry) + 1; index > 0 && index < this.entries.length; index++) if (rendered(this.entries[index]!)) return this.entries[index];
  }
  dispose(): void {
    this.observer?.disconnect();
    this.observer = undefined;
    this.root = undefined;
    this.entries = [];
    this.keys.clear();
  }
}
