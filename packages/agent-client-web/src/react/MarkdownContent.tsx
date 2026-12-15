import { Children, cloneElement, createContext, isValidElement, memo, useContext, useId, useMemo, useRef, type ReactElement } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkBreaks from 'remark-breaks';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { gfm } from 'micromark-extension-gfm';

import { FilePreviewContext } from './FilePreviewContext.js';
import { useTranslate } from './locale.js';
import { useScrollFade } from '../primitives/scrollFade.js';
import { MarkdownResourceImage, markLocalMarkdownResources, type MarkdownResourceContext } from './markdown-resources.js';

export interface MarkdownContentProps {
  readonly markdown: string;
  readonly className?: string;
  readonly sourceLocator?: string;
  readonly resourceContext?: MarkdownResourceContext;
}

/** The header text of each column of the table being rendered, so a cell can name its column when the table becomes cards. */
const TableHeaders = createContext<readonly string[]>([]);
interface HastNode { type: string; tagName?: string; value?: string; children?: HastNode[] }
const textOf = (node: HastNode): string => node.type === 'text' ? node.value ?? '' : (node.children ?? []).map(textOf).join('');
const findRow = (node: HastNode): HastNode | undefined => node.tagName === 'tr' ? node : (node.children ?? []).map(findRow).find(Boolean);
/** A table of at most this many columns reads as one card per row on a phone; a wider one scrolls sideways. */
const CARD_COLUMNS = 3;

/**
 * GitHub Flavored Markdown for reading only: the parser's syntax and its tree, without remark-gfm's writer extensions, which
 * would bring the whole Markdown serializer into the workbench's chunk though a message is never written back as Markdown.
 */
function remarkGfmRead(this: { data(): unknown }) {
  const data = this.data() as { micromarkExtensions?: unknown[]; fromMarkdownExtensions?: unknown[] };
  (data.micromarkExtensions ??= []).push(gfm());
  (data.fromMarkdownExtensions ??= []).push(gfmFromMarkdown());
}

const MarkdownContext = createContext<Pick<MarkdownContentProps, 'resourceContext' | 'sourceLocator'> & { prefix?: string }>({});

const components: Components = {
  a: function Link({ node, href, children, 'aria-describedby': describedBy, ...props }) {
      const t = useTranslate();
      const preview = useContext(FilePreviewContext);
      const { resourceContext, sourceLocator, prefix } = useContext(MarkdownContext);
      const locator = (node?.data as { localResourceLocator?: string } | undefined)?.localResourceLocator;
      if (locator) return preview && resourceContext
        ? <button type="button" className="agent-resource-link" title={locator} onClick={event => preview.open({ locator, sourceLocator, context: resourceContext, returnFocus: event.currentTarget })}>{children}</button>
        : <span title={t('timeline.markdown.localFile', { path: locator })}>{children}</span>;
      // A web link opens outside the app: an installed app has no back button to return from its own window.
      const external = !!href && !href.startsWith('#');
      return href ? <a {...props} href={href} {...(external ? { target: '_blank', rel: 'noopener noreferrer' } : { rel: 'noreferrer' })} aria-describedby={describedBy === 'footnote-label' ? `${prefix}footnote-label` : describedBy}>{children}</a> : <>{children}</>;
    },

  img: function Image({ node, alt }) {
    const { resourceContext, sourceLocator } = useContext(MarkdownContext);
    return <MarkdownResourceImage node={node} alt={alt} context={resourceContext} sourceLocator={sourceLocator} />;
  },
  table: function Table({ node, children }) {
    const t = useTranslate();
    const wrap = useRef<HTMLDivElement>(null);
    const headers = useMemo(() => (findRow(node as HastNode)?.children ?? []).filter(cell => cell.tagName === 'th' || cell.tagName === 'td').map(textOf), [node]);
    const cards = headers.length <= CARD_COLUMNS;
    useScrollFade(wrap, !cards, [children]);
    return <div ref={wrap} className="agent-markdown-table" role="region" aria-label={t('timeline.markdown.table')} tabIndex={0} data-columns={headers.length} data-cards={cards ? '' : undefined}>
      <TableHeaders.Provider value={headers}><table role="table">{children}</table></TableHeaders.Provider>
    </div>;
  },
  thead: function Head({ node, ...props }) { return <thead {...props} role="rowgroup" />; },
  tbody: function Body({ node, ...props }) { return <tbody {...props} role="rowgroup" />; },
  tr: function Row({ node, children, ...props }) {
    const headers = useContext(TableHeaders);
    let column = 0;
    return <tr {...props} role="row">{Children.map(children, child => isValidElement(child) ? cloneElement(child as ReactElement<{ 'data-label'?: string; role?: string }>, { 'data-label': headers[column++] ?? '', role: child.type === 'th' ? 'columnheader' : 'cell' }) : child)}</tr>;
  },
};

export function MarkdownContent({ markdown, className, sourceLocator, resourceContext }: MarkdownContentProps) {
  const id = useId();
  const prefix = `agent-markdown-${id}-`;
  const scopedComponents = useMemo<Components>(() => ({
    ...components,
    h2: ({ node, id: headingId, ...props }) => <h2 {...props} id={headingId === 'footnote-label' ? `${prefix}footnote-label` : headingId} />,
  }), [prefix]);

  const markdownContext = useMemo(() => ({ resourceContext, sourceLocator, prefix }), [resourceContext, sourceLocator, prefix]);
  return <MarkdownContext.Provider value={markdownContext}><div className={`agent-markdown${className ? ` ${className}` : ''}`}>
    <ParsedMarkdown markdown={markdown} prefix={prefix} components={scopedComponents} />
  </div></MarkdownContext.Provider>;
}

// Resource context updates reach links and images without reparsing unchanged prose.
const ParsedMarkdown = memo(function ParsedMarkdown({ markdown, prefix, components }: {
  markdown: string; prefix: string; components: Components;
}) {
  return <Markdown remarkPlugins={[remarkGfmRead, remarkBreaks]} rehypePlugins={[markLocalMarkdownResources]}
    remarkRehypeOptions={{ clobberPrefix: prefix }} components={components} urlTransform={safeLink}>{markdown}</Markdown>;
});

function safeLink(value: string): string | undefined {
  if (value.startsWith('/') || value.startsWith('#')) return value;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' || url.protocol === 'mailto:'
      ? value
      : undefined;
  } catch {
    return undefined;
  }
}
