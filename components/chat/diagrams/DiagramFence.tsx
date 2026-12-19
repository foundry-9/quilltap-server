'use client'

/**
 * DiagramFence — the one door for "is this fenced block a diagram?", and for
 * drawing a diagram file's source (`DiagramFile`, #768).
 *
 * Every Markdown surface that draws diagrams (the Salon's `MessageContent`,
 * the Scriptorium's `MarkdownDocumentView`, the help reader) calls
 * `renderDiagramFence` first in its `react-markdown` `pre` override and falls
 * through to its own code block when it returns null. This module owns the
 * `language-…` class parse, the `diagramEngineFor` lookup and the trailing
 * newline trim, and it is the only importer of `DiagramBlock`
 * (`diagram-fence-chokepoint.test.ts`).
 *
 * A diagram file (`flow.mmd`, `graph.dot`, `logo.svg`) is drawn the same way
 * by `DiagramFile`: its engine is read from its name (`diagramEngineForPath`),
 * never guessed from its text, and an SVG goes through `sanitize-svg.ts` like
 * a fenced one.
 *
 * A host that must not pull the drawing code into its own chunk loads the
 * default export (or `DiagramFile`) with `next/dynamic`, and only when its
 * Markdown has a diagram fence (`hasDiagramFence`) or it shows a diagram file.
 */

import type { ReactElement, ReactNode } from 'react'
import { diagramEngineFor, diagramEngineForPath, type DiagramStyle } from '@/lib/markdown/diagrams'
import { DiagramBlock } from './DiagramBlock'

export interface DiagramFenceOptions {
  /** How Mermaid and Graphviz are drawn. Surfaces outside the Salon pass `'clean'`. */
  style: DiagramStyle
  /** The text is still streaming: hold the fence as code until it ends. */
  streaming?: boolean
}

/** A fenced block as `react-markdown` hands it to a `pre` override. */
export interface CodeFence {
  /** The fence's language, or `'text'` when it named none. */
  language: string
  /** The block's text, as react-markdown gives it (a trailing newline included). */
  code: string
}

/**
 * Read a fenced block from the children of a `pre` override: the `<code>`
 * element react-markdown nests there, whose class is `language-…`.
 */
export function readCodeFence(preChildren: ReactNode): CodeFence {
  const codeElement = preChildren as { props?: { className?: unknown; children?: unknown } } | null
  const className = typeof codeElement?.props?.className === 'string' ? codeElement.props.className : ''
  const codeChildren = codeElement?.props?.children
  const match = /language-(\w+)/.exec(className)
  return {
    language: match ? match[1] : 'text',
    code: typeof codeChildren === 'string' || typeof codeChildren === 'number' ? String(codeChildren) : '',
  }
}

/**
 * The drawing for a fenced block, or null when the block is ordinary code and
 * the host should render its own code block.
 */
export function renderDiagramFence(preChildren: ReactNode, options: DiagramFenceOptions): ReactElement | null {
  const { language, code } = readCodeFence(preChildren)
  const engine = diagramEngineFor(language)
  if (!engine) return null
  return (
    <DiagramBlock
      engine={engine}
      language={language}
      source={code.replace(/\n$/, '')}
      style={options.style}
      streaming={options.streaming ?? false}
    />
  )
}

export interface DiagramFenceProps extends DiagramFenceOptions {
  /** The children the `pre` override received. */
  preChildren: ReactNode
  /** What to show when the block is not a diagram: the host's own code block. */
  fallback: ReactNode
}

/** `renderDiagramFence` as a component, for hosts that load this module lazily. */
export default function DiagramFence({ preChildren, fallback, style, streaming }: DiagramFenceProps) {
  return renderDiagramFence(preChildren, { style, streaming }) ?? <>{fallback}</>
}

export interface DiagramFileProps {
  /** The file's path or name (or a link's URL): its extension picks the engine. */
  path: string
  /** The file's source text. */
  source: string
  /** How Mermaid and Graphviz are drawn. Surfaces outside the Salon pass `'clean'`. */
  style: DiagramStyle
  /** What to show when the path names no diagram engine. */
  fallback?: ReactNode
}

/**
 * A diagram file's source, drawn by the engine its name names. Null (or the
 * fallback) when the name is not a diagram file's.
 */
export function DiagramFile({ path, source, style, fallback = null }: DiagramFileProps) {
  const engine = diagramEngineForPath(path)
  if (!engine) return <>{fallback}</>
  return (
    <DiagramBlock
      engine={engine}
      language={engine}
      source={source.replace(/\n$/, '')}
      style={style}
      streaming={false}
    />
  )
}
