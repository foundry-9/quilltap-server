/**
 * A Markdown document to HTML for reading, as React's `MarkdownDocumentView`
 * draws it with react-markdown: GFM, math, the URL allowlist (`qtap://` kept)
 * and raw HTML shown as the text it is. No roleplay patterns, no hard breaks
 * and no code highlighting: a document is not a chat message, so this is not
 * `renderMarkdownHtml` (`lib/services/markdown-render-html.ts`).
 *
 * The HTML still goes through the caller's sanitising door before it reaches
 * the page.
 *
 * @module lib/library/render-markdown-document
 */

import rehypeKatex from 'rehype-katex'
import rehypeStringify from 'rehype-stringify'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import remarkParse from 'remark-parse'
import remarkRehype from 'remark-rehype'
import { unified } from 'unified'
import { REMARK_MATH_OPTIONS, normalizeMathDelimiters } from '@/lib/markdown/math'
import { rehypeSafeUrls } from '@/lib/markdown/safe-urls'

interface HastNode {
  type: string
  children?: HastNode[]
}

/** react-markdown's rule for raw HTML it is not told to skip: it is text. */
export function rehypeRawAsText() {
  const walk = (node: HastNode): void => {
    for (const child of node.children ?? []) {
      if (child.type === 'raw') child.type = 'text'
      else walk(child)
    }
  }
  return walk
}

const processor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkMath, REMARK_MATH_OPTIONS)
  .use(remarkRehype, { allowDangerousHtml: true })
  .use(rehypeRawAsText)
  .use(rehypeSafeUrls)
  .use(rehypeKatex)
  .use(rehypeStringify)

/** `markdown` (frontmatter already taken off, wikilinks already links) as HTML. */
export async function renderMarkdownDocument(markdown: string): Promise<string> {
  return String(await processor.process(normalizeMathDelimiters(markdown)))
}
