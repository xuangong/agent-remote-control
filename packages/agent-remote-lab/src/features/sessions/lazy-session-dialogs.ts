// The favorites' dialog, the rename dialog and a session's use dialog open on the person's request, so their code is a chunk of its own
// that the first paint does not parse; the Workbench's idle preload loads it after the first rows.
import { lazySurface } from '@orchardworks/agent-client-web/react';

const favoriteDialog = lazySurface(() => import('./favorites/FavoriteDialog.js'), module => module.FavoriteDialog, { frame: 'overlay' });
const renameSessionDialog = lazySurface(() => import('./favorites/RenameSessionDialog.js'), module => module.RenameSessionDialog, { frame: 'overlay' });
const sessionUseDialog = lazySurface(() => import('./SessionUseDialog.js'), module => module.SessionUseDialog, { frame: 'overlay' });

export const LazyFavoriteDialog = favoriteDialog.Later;
export const LazyRenameSessionDialog = renameSessionDialog.Later;
export const LazySessionUseDialog = sessionUseDialog.Later;

export const preloadSessionDialogs = () => Promise.all([favoriteDialog.preload(), renameSessionDialog.preload(), sessionUseDialog.preload()]);
