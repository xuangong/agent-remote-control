/**
 * Whether image drafts may be kept on this device's disk. The embedding application owns the preference and sets it as the page
 * starts; the drafts themselves (`image-drafts.ts`) load with the composer, so the sign-in entry carries only this switch.
 */
let persistent = () => true;

/** The embedding application owns the device's retention preference. */
export function configureImageDraftPersistence(next: () => boolean): void { persistent = next; }

/** Whether drafts are kept on disk now, as the application's preference says. */
export const imageDraftsPersistent = (): boolean => persistent();
