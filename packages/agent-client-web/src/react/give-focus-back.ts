/**
 * Gives the focus back to what opened a dialog, a sheet or a viewer, as it closes. A modal dialog leaves the rest of the page inert
 * until the style is computed again, and WebKit's `focus()` skips that computation while any stylesheet is still loading (a lazily
 * loaded surface's, which the page fetches when it is idle): the opener would still count as inert and refuse the focus. Reading its
 * box brings the style up to date first, in every engine.
 */
export function giveFocusBack(target: unknown): void {
  if (!(target instanceof HTMLElement) || !target.isConnected) return;
  target.getBoundingClientRect();
  target.focus({ preventScroll: true });
}
