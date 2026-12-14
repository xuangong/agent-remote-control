// The favorites' dialog, the rename dialog and a session's use dialog open on the person's request, so their code is a chunk of its own
// that the first paint does not parse; the Workbench's idle preload loads it after the first rows.
import { lazySurface } from '@orchardworks/agent-client-web/react';
import type { FavoriteDialog } from './favorites/FavoriteDialog.js';
import type { RenameSessionDialog } from './favorites/RenameSessionDialog.js';
import type { SessionUseDialog } from './SessionUseDialog.js';

const favoriteDialog = lazySurface<typeof FavoriteDialog>(() => import('./favorites/FavoriteDialog.js').then(module => module.FavoriteDialog));
const renameSessionDialog = lazySurface<typeof RenameSessionDialog>(() => import('./favorites/RenameSessionDialog.js').then(module => module.RenameSessionDialog));
const sessionUseDialog = lazySurface<typeof SessionUseDialog>(() => import('./SessionUseDialog.js').then(module => module.SessionUseDialog));

export const LazyFavoriteDialog = favoriteDialog.Later;
export const LazyRenameSessionDialog = renameSessionDialog.Later;
export const LazySessionUseDialog = sessionUseDialog.Later;

export const preloadSessionDialogs = () => Promise.all([favoriteDialog.preload(), renameSessionDialog.preload(), sessionUseDialog.preload()]);
