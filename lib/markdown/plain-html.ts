/**
 * Markdown to HTML as a bare `<ReactMarkdown>` draws it: CommonMark, unsafe
 * addresses blanked by react-markdown's own rule, raw HTML shown as the text
 * it is. No GFM, no math, no roleplay patterns and no link hardening, so this
 * is neither a chat message (`renderMarkdownHtml`,
 * `lib/services/markdown-render-html.ts`) nor a document
 * (`renderMarkdownDocument`, `lib/library/render-markdown-document.ts`).
 *
 * The Angular app's previews use it. The HTML still goes through the caller's
 * sanitising door before it reaches the page.
 *
 * @module lib/markdown/plain-html
 */

import rehypeStringify from 'rehype-stringify'
import remarkParse from 'remark-parse'
import remarkRehype from 'remark-rehype'
import { unified } from 'unified'
import { defaultUrlRule } from '@/lib/markdown/safe-urls'

interface HastNode {
  type: string
  properties?: Record<string, unknown>
  children?: HastNode[]
}

/** What react-markdown does to the tree: raw HTML becomes text, and every address takes the default rule. */
function rehypeAsReactMarkdown() {
  const walk = (node: HastNode): void => {
    if (node.type === 'raw') node.type = 'text'
    for (const name of ['href', 'src']) {
      const address = node.properties?.[name]
      if (typeof address === 'string') node.properties![name] = defaultUrlRule(address)
    }
    node.children?.forEach(walk)
  }
  return walk
}

const processor = unified()
  .use(remarkParse)
  .use(remarkRehype, { allowDangerousHtml: true })
  .use(rehypeAsReactMarkdown)
  .use(rehypeStringify)

/** `markdown` as HTML. */
export async function renderPlainMarkdown(markdown: string): Promise<string> {
  return String(await processor.process(markdown))
}
