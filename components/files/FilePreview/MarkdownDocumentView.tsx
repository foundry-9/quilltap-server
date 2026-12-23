'use client'

/**
 * MarkdownDocumentView — one Markdown document, rendered for reading.
 *
 * The single renderer for a Markdown file shown read-only: the Scriptorium's
 * file preview (`FilePreviewText`, behind both the preview modal and Document
 * Mode's view-only pane) and Document Mode's reading view (`DocumentPane`).
 * It draws the frontmatter table, wikilinks, `qtap://` links, math and
 * diagram fences. Diagrams are drawn in the Clean style: a document has no
 * authoring character to take a style from.
 *
 * The host owns the scroll container; this renders the panel inside it.
 */

import { useCallback, useMemo } from 'react'
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import type { Components } from 'react-markdown'
import { REMARK_MATH_OPTIONS, normalizeMathDelimiters } from '@/lib/markdown/math'
import { QtapLink } from '@/components/qtap/QtapLink'
import { renderDiagramFence } from '@/components/chat/diagrams/DiagramFence'
import DiagramLink, { paragraphHoldsDiagramLink, type DiagramLinkDocument } from '@/components/chat/diagrams/DiagramLink'
import { isDiagramLinkTarget, isRelativeDiagramLinkTarget } from '@/lib/markdown/diagrams'
import {
  findFileByName,
  formatFrontmatterValue,
  parseFrontmatter,
  processWikilinks,
} from '@/lib/library/markdown-document'
import type { FileInfo } from '../types'

function isQtapHref(href: string): boolean {
  return href.toLowerCase().startsWith('qtap://')
}

interface MarkdownDocumentViewProps {
  /** The whole file, frontmatter included. */
  content: string
  /**
   * The files a wikilink or relative link may open. A link whose target is
   * not here is drawn in the unresolved style and does nothing.
   */
  files?: FileInfo[]
  /** Called when a wikilink or relative link to a listed file is clicked. */
  onNavigate?: (file: FileInfo, heading?: string) => void
  /**
   * Where the document is kept. An image that names a diagram file by a
   * relative path (`![](../diagrams/flow.mmd)`) is resolved against this
   * document's folder, inside its own store (#769). Without it such a link
   * shows as its label.
   */
  document?: DiagramLinkDocument | null
}

export default function MarkdownDocumentView({
  content,
  files = [],
  onNavigate,
  document,
}: Readonly<MarkdownDocumentViewProps>) {
  // Held by its fields, so a host that builds the object afresh on each
  // render does not rebuild the renderers below.
  const documentScope = document?.scope
  const documentMountPoint = document?.mountPoint
  const documentFilePath = document?.filePath
  const diagramDocument = useMemo<DiagramLinkDocument | null>(
    () => (documentScope && documentFilePath
      ? { scope: documentScope, mountPoint: documentMountPoint, filePath: documentFilePath }
      : null),
    [documentScope, documentMountPoint, documentFilePath],
  )

  const parsed = useMemo(() => {
    const frontmatter = parseFrontmatter(content)
    return {
      ...frontmatter,
      content: processWikilinks(frontmatter.content),
    }
  }, [content])

  const hasFrontmatter = Object.keys(parsed.data).length > 0

  // Handle link clicks for wikilinks and relative markdown links
  const handleLinkClick = useCallback((href: string, e: React.MouseEvent) => {
    if (isQtapHref(href)) {
      return
    }

    // Check if it's a wikilink (format: #wikilink/filename or #wikilink/filename/heading)
    if (href.startsWith('#wikilink/')) {
      e.preventDefault()
      const target = href.slice(10) // Remove '#wikilink/' prefix
      const parts = target.split('/')
      const encodedFilename = parts[0]
      const encodedHeading = parts[1] // May be undefined
      // Decode the URL-encoded filename and heading
      const filename = decodeURIComponent(encodedFilename)
      const heading = encodedHeading ? decodeURIComponent(encodedHeading) : undefined

      const targetFile = findFileByName(files, filename)
      if (targetFile && onNavigate) {
        onNavigate(targetFile, heading)
      }
      return
    }

    // Check if it's a relative markdown link (not http/https)
    if (!href.startsWith('http://') && !href.startsWith('https://') && !href.startsWith('mailto:')) {
      e.preventDefault()
      // Extract filename and heading from path and decode
      const urlParts = href.split('#')
      const rawFilename = urlParts[0].split('/').pop() || urlParts[0]
      const filename = decodeURIComponent(rawFilename)
      const heading = urlParts[1] ? decodeURIComponent(urlParts[1]) : undefined
      const targetFile = findFileByName(files, filename)
      if (targetFile && onNavigate) {
        onNavigate(targetFile, heading)
      }
    }
    // External links open normally
  }, [files, onNavigate])

  // Note: We destructure and discard node and onClick from props to prevent them
  // from being passed to the DOM element or overriding our click handler
  const markdownComponents: Components = useMemo(() => ({
    a: ({ href, children, node: _node, onClick: _onClick, ...restProps }) => {
      if (typeof href !== 'string') {
        return <span>{children}</span>
      }

      if (isQtapHref(href)) {
        return <QtapLink href={href}>{children}</QtapLink>
      }

      const isWikilink = href?.startsWith('#wikilink/')
      const isRelativeLink = href && !isWikilink && !href.startsWith('http://') && !href.startsWith('https://') && !href.startsWith('mailto:') && !href.startsWith('#')
      const isInternalLink = isWikilink || isRelativeLink

      // Check if target file exists for wikilinks/relative links
      let targetExists = false
      if (isWikilink && href) {
        const parts = href.slice(10).split('/') // Remove '#wikilink/' prefix
        const encodedTarget = parts[0]
        const target = decodeURIComponent(encodedTarget)
        targetExists = !!findFileByName(files, target)
      } else if (isRelativeLink && href) {
        const rawFilename = href.split('/').pop()?.split('#')[0] || href
        const filename = decodeURIComponent(rawFilename)
        targetExists = !!findFileByName(files, filename)
      }

      const linkClassName = isInternalLink
        ? targetExists
          ? 'qt-wikilink cursor-pointer'
          : 'qt-wikilink qt-wikilink-broken'
        : undefined

      // For internal links (wikilinks, relative), use a button styled as a link
      // This completely avoids any browser navigation behavior
      if (isInternalLink) {
        const onButtonClick = (e: React.MouseEvent<HTMLButtonElement>) => {
          e.preventDefault()
          e.stopPropagation()
          if (href) {
            handleLinkClick(href, e as unknown as React.MouseEvent)
          }
        }

        return (
          <button
            type="button"
            onClick={onButtonClick}
            className={linkClassName}
            title={!targetExists ? 'File not found' : undefined}
          >
            {children}
          </button>
        )
      }

      // A web or mail link opens in a new tab: this view lives in the
      // workspace, which a same-tab navigation would replace. An in-page
      // `#anchor` stays in place.
      const opensNewTab = /^(https?:|mailto:)/i.test(href)
      return (
        <a
          {...restProps}
          href={href}
          className={linkClassName}
          {...(opensNewTab ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
        >
          {children}
        </a>
      )
    },
    // An image whose target is a diagram file at a qtap:// address or a URL
    // is drawn as the diagram (#768); the server reads its source. So is one
    // at a relative path, read against this document's folder (#769).
    img: ({ src, alt, node: _node, ...restProps }) =>
      typeof src === 'string' && (isDiagramLinkTarget(src) || isRelativeDiagramLinkTarget(src))
        ? <DiagramLink href={src} alt={alt || undefined} style="clean" document={diagramDocument} />
        : <img src={typeof src === 'string' ? src : undefined} alt={alt || ''} {...restProps} />,
    // A drawing is block content, which a <p> may not hold.
    p: ({ children, node, ...restProps }) =>
      paragraphHoldsDiagramLink(node, { relative: true })
        ? <div className="qt-diagram-link-block">{children}</div>
        : <p {...restProps}>{children}</p>,
    // A closed diagram fence is drawn; any other fence stays a plain block.
    pre: ({ children, node: _node, ...restProps }) =>
      renderDiagramFence(children, { style: 'clean' }) ?? <pre {...restProps}>{children}</pre>,
  }), [files, handleLinkClick, diagramDocument])

  return (
    <div className="qt-file-preview-panel">
      {hasFrontmatter && (
        <div className="qt-frontmatter">
          <div className="qt-frontmatter-title">Document Info</div>
          <table className="qt-frontmatter-table">
            <tbody>
              {Object.entries(parsed.data).map(([key, value]) => (
                <tr key={key}>
                  <th>{key}</th>
                  <td>{formatFrontmatterValue(value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="qt-markdown">
        <ReactMarkdown
          remarkPlugins={[remarkGfm, [remarkMath, REMARK_MATH_OPTIONS]]}
          rehypePlugins={[rehypeKatex]}
          // The default URL sanitizer drops `qtap://`, which the links
          // (QtapLink) and diagram images (DiagramLink) here need.
          urlTransform={(url) => (isQtapHref(url) ? url : defaultUrlTransform(url))}
          components={markdownComponents}
        >
          {normalizeMathDelimiters(parsed.content)}
        </ReactMarkdown>
      </div>
    </div>
  )
}
