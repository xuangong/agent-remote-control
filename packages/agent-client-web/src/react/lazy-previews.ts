// The file preview, the image viewer, the preview browser, the conversation's search and a skill's details open on the person's request, never on a
// conversation's first screen, so their code is a chunk of its own that a page loads after its first rows. Until it has loaded, each
// waits for its code in a boundary of its own, so the conversation around it never shows a fallback; once loaded, it renders in the
// frame that opens it.
import { createElement, lazy, Suspense, useState, type ComponentProps, type ComponentType } from 'react';
import type { FilePreview } from './FilePreview.js';
import type { ImageViewport } from './ImageViewport.js';
import type { PreviewBrowser } from './PreviewBrowser.js';
import type { TimelineSearch } from './TimelineSearch.js';
import type { AgentCommandDetails } from './AgentCommandDetails.js';

/**
 * A surface whose code loads on demand: `Later` renders it, waiting for its code in a Suspense boundary of its own, and `preload`
 * loads the code ahead of its first use. Load it on intent or when the page is idle, so opening it costs no wait.
 */
export function lazySurface<Component extends ComponentType<any>>(load: () => Promise<Component>) {
  let loaded: Component | undefined;
  const preload = () => load().then(component => { loaded = component; return component; });
  const Loading = lazy(() => preload().then(component => ({ default: component })));
  const Later = (props: ComponentProps<Component>) => {
    // Chosen once per preview: switching from the waiting form to the loaded one would mount the preview again.
    const [Loaded] = useState(() => loaded);
    return Loaded ? createElement(Loaded, props) : createElement(Suspense, { fallback: null }, createElement(Loading, props));
  };
  return { Later, preload };
}

const filePreview = lazySurface<typeof FilePreview>(() => import('./FilePreview.js').then(module => module.FilePreview));
const imageViewport = lazySurface<typeof ImageViewport>(() => import('./ImageViewport.js').then(module => module.ImageViewport));
const previewBrowser = lazySurface<typeof PreviewBrowser>(() => import('./PreviewBrowser.js').then(module => module.PreviewBrowser));

export const LazyFilePreview = filePreview.Later;
export const LazyImageViewport = imageViewport.Later;
export const LazyPreviewBrowser = previewBrowser.Later;

const timelineSearch = lazySurface<typeof TimelineSearch>(() => import('./TimelineSearch.js').then(module => module.TimelineSearch));
/** The conversation's search, opened by its button or a shortcut; `preloadTimelineSearch` loads it on idle or intent. */
export const LazyTimelineSearch = timelineSearch.Later;
export const preloadTimelineSearch = timelineSearch.preload;

const commandDetails = lazySurface<typeof AgentCommandDetails>(() => import('./AgentCommandDetails.js').then(module => module.AgentCommandDetails));
/** A skill's details, opened from the composer's chosen skill or the command list. */
export const LazyAgentCommandDetails = commandDetails.Later;
export const preloadAgentCommandDetails = commandDetails.preload;

/** Loads the previews' code ahead of their first use, for a page that is idle after its first rows. */
export const preloadPreviews = () => Promise.all([filePreview.preload(), imageViewport.preload(), previewBrowser.preload()]);
