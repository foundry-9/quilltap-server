'use client'

/**
 * DiagramFence — the one door for "is this fenced block a diagram?".
 *
 * Every Markdown surface that draws diagrams (the Salon's `MessageContent`,
 * the Scriptorium's `MarkdownDocumentView`, the help reader) calls
 * `renderDiagramFence` first in its `react-markdown` `pre` override and falls
 * through to its own code block when it returns null. This module owns the
 * `language-…` class parse, the `diagramEngineFor` lookup and the trailing
 * newline trim, and it is the only importer of `DiagramBlock`
 * (`diagram-fence-chokepoint.test.ts`).
 *
 * A host that must not pull the drawing code into its own chunk loads the
 * default export with `next/dynamic`, and only when its Markdown has a diagram
 * fence (`hasDiagramFence`).
 */

import type { ReactElement, ReactNode } from 'react'
import { diagramEngineFor, type DiagramStyle } from '@/lib/markdown/diagrams'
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
