// The file preview, the image viewer, the preview browser, the conversation's search and a skill's details open on the person's request,
// never on a conversation's first screen, so their code is a chunk of its own that a page loads after its first rows (`lazy-surface.tsx`).
import { lazySurface } from './lazy-surface.js';

const filePreview = lazySurface(() => import('./FilePreview.js'), module => module.FilePreview, { frame: 'overlay' });
const imageViewport = lazySurface(() => import('./ImageViewport.js'), module => module.ImageViewport, { frame: 'overlay' });
const previewBrowser = lazySurface(() => import('./PreviewBrowser.js'), module => module.PreviewBrowser, { frame: 'overlay' });

export const LazyFilePreview = filePreview.Later;
export const LazyImageViewport = imageViewport.Later;
export const LazyPreviewBrowser = previewBrowser.Later;

const timelineSearch = lazySurface(() => import('./TimelineSearch.js'), module => module.TimelineSearch);
/** The conversation's search, opened by its button or a shortcut; `preloadTimelineSearch` loads it on idle or intent. */
export const LazyTimelineSearch = timelineSearch.Later;
export const preloadTimelineSearch = timelineSearch.preload;

const commandDetails = lazySurface(() => import('./AgentCommandDetails.js'), module => module.AgentCommandDetails);
/** A skill's details, opened from the composer's chosen skill or the command list. */
export const LazyAgentCommandDetails = commandDetails.Later;
export const preloadAgentCommandDetails = commandDetails.preload;

/** Loads the previews' code ahead of their first use, for a page that is idle after its first rows. */
export const preloadPreviews = () => Promise.all([filePreview.preload(), imageViewport.preload(), previewBrowser.preload()]);
