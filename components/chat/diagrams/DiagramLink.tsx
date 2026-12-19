'use client'

/**
 * DiagramLink — a Markdown image whose target is a diagram file at a
 * `qtap://` address or an `http(s)` URL (`isDiagramLinkTarget`), drawn as the
 * diagram (#768).
 *
 * The browser never fetches the target itself: the source comes from
 * `POST /api/v1/documents?action=read-diagram-source`, which reads a `qtap://`
 * target as the operator and fetches a URL on the server through `safeFetch`.
 * It is drawn through the diagram door (`DiagramFile`), which sanitizes an
 * SVG. While the source is on its way the link shows as itself; a link that
 * cannot be read stays a plain link.
 *
 * A relative target (`![](../diagrams/flow.mmd)`, `isRelativeDiagramLinkTarget`)
 * is drawn the same way when the host says which `document` holds the link:
 * the server resolves the path against that document's folder, inside its own
 * store (#769). Without a document there is nothing to resolve against, and
 * the link shows as its label.
 *
 * Every Markdown surface that renders images (the Salon's `MessageContent`,
 * the Scriptorium's `MarkdownDocumentView`) asks `isDiagramLinkTarget` in its
 * `img` override and hands such a link here; a surface that knows its document
 * (`MarkdownDocumentView`) hands relative ones over as well.
 */

import { useQuery } from '@tanstack/react-query'
import { queryKeys } from '@/lib/query/keys'
import { apiFetch } from '@/lib/query/fetcher'
import { isDiagramLinkTarget, isRelativeDiagramLinkTarget, type DiagramStyle } from '@/lib/markdown/diagrams'
import { DiagramFile } from './DiagramFence'

/**
 * The document a Markdown view is drawing, as its host reads it: what a
 * relative diagram link is resolved against. `mountPoint` is the store's id.
 * A `project`-scoped document has no address outside its chat, so it has none
 * of these and its relative links are not drawn.
 */
export interface DiagramLinkDocument {
  scope: 'document_store' | 'general'
  mountPoint?: string | null
  filePath: string
}

interface DiagramLinkProps {
  /**
   * The image's target: a `qtap://` or `http(s)` address of a diagram file,
   * or a relative path to one.
   */
  href: string
  /** The document that holds the link; a relative target needs it. */
  document?: DiagramLinkDocument | null
  /** The image's alt text, shown on the plain link. */
  alt?: string
  style: DiagramStyle
}

/** The part of a hast node a `p` override needs to look into its images. */
interface HastLike {
  type?: string
  tagName?: string
  properties?: Record<string, unknown>
  children?: HastLike[]
}

/**
 * Whether a paragraph (as react-markdown hands its `node` to a `p` override)
 * holds an image that draws a diagram file. A drawing is block content, which
 * a `<p>` may not hold, so such a paragraph is rendered as a `<div>`. A host
 * that also draws relative links (it knows its document) passes `relative`.
 */
export function paragraphHoldsDiagramLink(node: unknown, options: { relative?: boolean } = {}): boolean {
  const children = (node as HastLike | undefined)?.children ?? []
  return children.some((child) => {
    if (child.type !== 'element' || child.tagName !== 'img') return false
    const src = String(child.properties?.src ?? '')
    return isDiagramLinkTarget(src) || (!!options.relative && isRelativeDiagramLinkTarget(src))
  })
}

/** How long a linked diagram's source is kept before it is read again. */
const DIAGRAM_LINK_STALE_MS = 60_000

export default function DiagramLink({ href, alt, style, document }: DiagramLinkProps) {
  const relative = isRelativeDiagramLinkTarget(href)
  // Only a relative link is read against its document.
  const base = relative && document ? document : null
  const query = useQuery({
    queryKey: queryKeys.documents.diagramSource(href, base),
    queryFn: ({ signal }) =>
      apiFetch<{ engine: string; source: string }>('/api/v1/documents?action=read-diagram-source', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(base ? { href, document: base } : { href }),
        signal,
      }),
    // A relative link with no document has nothing to be resolved against.
    enabled: !relative || !!base,
    staleTime: DIAGRAM_LINK_STALE_MS,
    retry: false,
  })

  if (query.data) {
    return (
      <span className="qt-diagram-link" role="figure" aria-label={alt || href}>
        <DiagramFile path={href} source={query.data.source} style={style} />
      </span>
    )
  }

  const label = alt || href
  // A qtap:// address is not a web page, and a relative path would be read
  // against the app's own address; each stays a label, not an anchor.
  if (relative || /^qtap:/i.test(href)) {
    return <span className="qt-diagram-link qt-diagram-link--unread" title={href}>{label}</span>
  }
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="qt-link qt-diagram-link--unread">
      {label}
    </a>
  )
}
