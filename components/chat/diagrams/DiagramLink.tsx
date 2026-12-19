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
 * Every Markdown surface that renders images (the Salon's `MessageContent`,
 * the Scriptorium's `MarkdownDocumentView`) asks `isDiagramLinkTarget` in its
 * `img` override and hands such a link here.
 */

import { useQuery } from '@tanstack/react-query'
import { queryKeys } from '@/lib/query/keys'
import { apiFetch } from '@/lib/query/fetcher'
import { isDiagramLinkTarget, type DiagramStyle } from '@/lib/markdown/diagrams'
import { DiagramFile } from './DiagramFence'

interface DiagramLinkProps {
  /** The image's target: a `qtap://` or `http(s)` address of a diagram file. */
  href: string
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
 * a `<p>` may not hold, so such a paragraph is rendered as a `<div>`.
 */
export function paragraphHoldsDiagramLink(node: unknown): boolean {
  const children = (node as HastLike | undefined)?.children ?? []
  return children.some(
    (child) => child.type === 'element' && child.tagName === 'img' && isDiagramLinkTarget(String(child.properties?.src ?? '')),
  )
}

/** How long a linked diagram's source is kept before it is read again. */
const DIAGRAM_LINK_STALE_MS = 60_000

export default function DiagramLink({ href, alt, style }: DiagramLinkProps) {
  const query = useQuery({
    queryKey: queryKeys.documents.diagramSource(href),
    queryFn: ({ signal }) =>
      apiFetch<{ engine: string; source: string }>('/api/v1/documents?action=read-diagram-source', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ href }),
        signal,
      }),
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
  // A qtap:// address is not a web page; it stays a label, not an anchor.
  if (/^qtap:/i.test(href)) {
    return <span className="qt-diagram-link qt-diagram-link--unread" title={href}>{label}</span>
  }
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="qt-link qt-diagram-link--unread">
      {label}
    </a>
  )
}
