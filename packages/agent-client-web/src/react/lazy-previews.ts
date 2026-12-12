// The file preview, the image viewer and the preview browser open on the person's request, never on a conversation's first screen,
// so their code is a chunk of its own that a page loads after its first rows. Until it has loaded, each waits for its code in a
// boundary of its own, so the conversation around it never shows a fallback; once loaded, it renders in the frame that opens it.
import { createElement, lazy, Suspense, useState, type ComponentProps, type ComponentType } from 'react';
import type { FilePreview } from './FilePreview.js';
import type { ImageViewport } from './ImageViewport.js';
import type { PreviewBrowser } from './PreviewBrowser.js';

function later<Component extends ComponentType<any>>(load: () => Promise<Component>) {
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

const filePreview = later<typeof FilePreview>(() => import('./FilePreview.js').then(module => module.FilePreview));
const imageViewport = later<typeof ImageViewport>(() => import('./ImageViewport.js').then(module => module.ImageViewport));
const previewBrowser = later<typeof PreviewBrowser>(() => import('./PreviewBrowser.js').then(module => module.PreviewBrowser));

export const LazyFilePreview = filePreview.Later;
export const LazyImageViewport = imageViewport.Later;
export const LazyPreviewBrowser = previewBrowser.Later;

/** Loads the previews' code ahead of their first use, for a page that is idle after its first rows. */
export const preloadPreviews = () => Promise.all([filePreview.preload(), imageViewport.preload(), previewBrowser.preload()]);
