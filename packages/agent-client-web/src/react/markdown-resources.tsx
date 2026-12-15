import { errorWords } from '@orchardworks/agent-client';
import { useContext, useEffect, useRef, useState } from 'react';
import type { ResourceBinding } from '@orchardworks/agent-remote-protocol';

import { Button } from '../primitives/Button.js';
import { FilePreviewContext } from './FilePreviewContext.js';
import { ImagePreview } from './ImagePreview.js';
import { MarkdownImageFrame } from './MarkdownImageFrame.js';
import { canPreviewImage } from './ResourceCard.js';
import { useNearViewport } from './useNearViewport.js';
import { isWaitingReader } from './useTimelineAction.js';

export type { MarkdownResourceContext } from './local-resource.js';
import { useTranslate } from './locale.js';
import { cachedLocalResourceBinding, loadLocalResource, unavailableWords, type MarkdownResourceContext } from './local-resource.js';
interface HastNode {
  type?: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  data?: Record<string, unknown>;
  children?: HastNode[];
}

export function markLocalMarkdownResources() {
  return (tree: HastNode): void => visit(tree);
}

function visit(node: HastNode, linked = false): void {
  if (node.type === 'element' && node.tagName === 'a' && typeof node.properties?.href === 'string' && isLocalLocator(node.properties.href)) {
    node.data = { ...node.data, localResourceLocator: node.properties.href };
    delete node.properties.href;
  }
  if (node.type === 'element' && node.tagName === 'img' && typeof node.properties?.src === 'string') {
    node.data = { ...node.data, imageResourceLocator: node.properties.src, linked };
    delete node.properties.src;
  }
  node.children?.forEach(child => visit(child, linked || node.tagName === 'a'));
}

export function isLocalLocator(locator: string): boolean {
  if (!locator || locator.startsWith('//') || locator.startsWith('#')) return false;
  try {
    const url = new URL(locator);
    return url.protocol === 'file:';
  } catch {
    return true;
  }
}

export function MarkdownResourceImage({
  node,
  alt,
  context,
  sourceLocator,
}: {
  readonly node?: unknown;
  readonly alt?: string;
  readonly context?: MarkdownResourceContext;
  readonly sourceLocator?: string;
}) {
  const t = useTranslate();
  const preview = useContext(FilePreviewContext);
  const imageNode = node as HastNode | undefined;
  const candidate = typeof imageNode?.data?.imageResourceLocator === 'string'
    ? imageNode.data.imageResourceLocator
    : undefined;
  // Opaque provider locators are readable only through this entry's resource bindings.
  const locator = candidate && (isLocalLocator(candidate) || context?.bindings.some(binding => binding.locator === candidate))
    ? candidate : undefined;
  const key = JSON.stringify([context?.scopeKey, locator, sourceLocator]);
  const { ref: frameRef, near } = useNearViewport(key);
  // The conversation rebuilds its resource context with every resource update, including this image's own responses,
  // so loading follows the image's identity and what the replica holds for it, not the context object. Otherwise an
  // unavailable image, whose resolution is never cached, would resolve again after each response.
  const latestContext = useRef(context);
  latestContext.current = context;
  const live = !!context?.resolveResource && !!context.requestResource;
  // The conversation cannot read yet (its view opening or syncing): the image waits as loading and reads once it can.
  const waiting = isWaitingReader(context?.resolveResource) || isWaitingReader(context?.requestResource);
  const [result, setResult] = useState<{ key: string; binding?: ResourceBinding; failure?: string;
    detail?: Awaited<ReturnType<typeof loadLocalResource>>['detail']; resources?: MarkdownResourceContext['resources'] }>();
  const [opened, setOpened] = useState<{ key: string; trigger: HTMLElement }>();
  /** Reads asked again by the person for this image: each reads it afresh from the Host, a settled refusal included. */
  const [retried, setRetried] = useState<{ key: string; count: number }>({ key, count: 0 });
  const retries = retried.key === key ? retried.count : 0;
  const openedKey = opened?.key;
  useEffect(() => { setOpened(undefined); }, [key]);
  const binding = (result?.key === key ? result.binding : undefined)
    ?? (context && locator ? cachedLocalResourceBinding(context, locator, sourceLocator) : undefined);
  const failure = result?.key === key && !waiting ? result.failure : undefined;
  const held = binding && context ? context.resources[binding.resourceId] : undefined;
  // The bytes or a final reason are in the replica; loading starts again only if the replica loses them.
  const settled = binding?.status === 'unavailable' || held?.status === 'unavailable' || held?.status === 'failed'
    || held?.status === 'available' && 'contentBase64' in held;

  useEffect(() => {
    let current = true;
    const context = latestContext.current;
    if (!near || !locator || !context || waiting || settled && !retries) return () => { current = false; };
    if (retries) setResult(undefined);
    void loadLocalResource(context, locator, sourceLocator, (resolved) => {
      if (current) setResult({ key, binding: resolved });
    }, retries > 0).then(({ binding, detail }) => {
      if (current) setResult({ key, binding, detail, resources: context.resources });
    }).catch((error: unknown) => {
      if (current) setResult(previous => ({ key, binding: previous?.key === key ? previous.binding : undefined,
        failure: errorWords(error, t, 'timeline.resource.imageUnavailable') }));
    });
    return () => { current = false; };
  }, [!!context, live, waiting, key, locator, sourceLocator, near, settled, retries]);

  if (!locator || !context) return <span>{alt}</span>;
  // One name in every state, loading, shown or failed: what the agent called the picture, else its file's name.
  const name = alt || imageFileName(locator);
  const detail = result?.key === key && result.resources === context.resources && result.detail
    ? result.detail : binding ? context.resources[binding.resourceId] : undefined;
  const src = detail?.status === 'available' && 'contentBase64' in detail && canPreviewImage(detail.mediaType)
    ? `data:${detail.mediaType};base64,${detail.contentBase64}` : undefined;
  const reason = failure ?? (detail?.status === 'unavailable' ? unavailableWords(detail, t)
    : detail?.status === 'failed' ? detail.message
    : binding?.status === 'unavailable' ? t('timeline.resource.imageUnavailable')
    : detail?.status === 'available' && !canPreviewImage(detail.mediaType) ? t('timeline.resource.notImage') : undefined);
  // A failure is a small line that says why, with Retry: never an empty box of the image's size.
  if (reason && !src) return <span className="agent-markdown-image-error">
    <span role="img" aria-label={`${name}: ${reason}`} title={reason}>{t('timeline.image.unavailable')}{' · '}{reason}</span>
    <Button size="small" className="agent-markdown-image-retry" aria-label={t('timeline.image.retryNamed', { alt: name })}
      onClick={() => setRetried({ key, count: retries + 1 })}>{t('common.retry')}</Button>
    {preview ? <Button size="small" className="agent-markdown-image-retry" aria-label={t('timeline.resource.openImage', { title: name })} onClick={event => preview.open({ locator, sourceLocator, context, returnFocus: event.currentTarget })}>{t('timeline.image.open')}</Button> : null}
  </span>;
  const frame = <MarkdownImageFrame key={key} frameRef={frameRef} src={src} alt={name} failure={reason}
    dimensions={detail?.status === 'available' ? detail.imageDimensions : undefined} />;
  return !imageNode?.data?.linked ? <>
    <button type="button" className="agent-resource-image-open" aria-label={t('timeline.resource.openImage', { title: name })} disabled={!src && !preview}
      onClick={event => { const trigger = event.currentTarget; if (src) setOpened({ key, trigger }); else preview?.open({ locator, sourceLocator, context, returnFocus: trigger }); }}>{frame}</button>
    {opened && openedKey === key && src ? <ImagePreview src={src} label={name} returnFocus={opened.trigger} onClose={() => setOpened(undefined)} /> : null}
  </> : frame;
}

/** The file name a locator ends with, decoded where it can be, for a picture the agent gave no words. */
function imageFileName(locator: string): string {
  const last = locator.split(/[\\/]/).filter(Boolean).at(-1) ?? locator;
  try { return decodeURIComponent(last); } catch { return last; }
}
