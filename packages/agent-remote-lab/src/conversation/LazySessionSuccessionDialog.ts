// The succession dialog (a Handoff, a fork, an earlier prompt's edit) opens on the person's request or when a reload resumes one,
// never on the first screen, so its code is a chunk of its own that the first paint does not parse.
import { lazySurface } from '@orchardworks/agent-client-web/react';

const successionDialog = lazySurface(() => import('./SessionSuccessionDialog.js'), module => module.SessionSuccessionDialog, { frame: 'overlay' });

/** Loads the dialog's code; once it has loaded, the dialog renders in the frame that opens it. */
export const loadSessionSuccessionDialog = successionDialog.preload;
export const LazySessionSuccessionDialog = successionDialog.Later;
