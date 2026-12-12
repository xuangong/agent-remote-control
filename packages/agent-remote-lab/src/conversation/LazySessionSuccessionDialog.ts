// The succession dialog (a Handoff, a fork, an earlier prompt's edit) opens on the person's request or when a reload resumes one,
// never on the first screen, so its code is a chunk of its own that the first paint does not parse.
import { createElement, lazy, Suspense, useState, type ComponentProps } from 'react';
import type * as DialogModule from './SessionSuccessionDialog.js';

type DialogProps = ComponentProps<typeof DialogModule.SessionSuccessionDialog>;

let loaded: typeof DialogModule | undefined;

/** Loads the dialog's code; once it has loaded, the dialog renders in the frame that opens it. */
export const loadSessionSuccessionDialog = () => import('./SessionSuccessionDialog.js').then(module => { loaded = module; return module; });

/** The module's dialog, read when it renders, as an import binding would be. */
function LoadedDialog(props: DialogProps) {
  return createElement(loaded!.SessionSuccessionDialog, props);
}

const WaitingDialog = lazy(() => loadSessionSuccessionDialog().then(() => ({ default: LoadedDialog })));

/** The dialog, waiting for its code in a boundary of its own, so the conversation around it never shows a fallback. */
export function LazySessionSuccessionDialog(props: DialogProps) {
  // Chosen once per dialog: switching from the waiting form to the loaded one would mount the dialog again.
  const [ready] = useState(() => loaded !== undefined);
  return ready ? createElement(LoadedDialog, props) : createElement(Suspense, { fallback: null }, createElement(WaitingDialog, props));
}
