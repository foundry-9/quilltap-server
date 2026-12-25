/**
 * Markdown to HTML as react-markdown draws it with no components of ours:
 * CommonMark, GFM when asked, unsafe addresses (`qtap://` among them) blanked
 * by react-markdown's own rule, and raw HTML shown as the text it is. No math,
 * no roleplay patterns, no hard breaks, no link hardening. For text that is
 * neither a chat message (`lib/services/markdown-render-html.ts`) nor a stored
 * document (`lib/library/render-markdown-document.ts`): the Almanack's report,
 * a prompt template's or a scenario's preview.
 *
 * The HTML still goes through the caller's sanitising door before it reaches
 * the page.
 *
 * @module lib/markdown/render-plain-markdown
 */

import rehypeStringify from 'rehype-stringify'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import remarkRehype from 'remark-rehype'
import { unified } from 'unified'
import { rehypeRawAsText } from '@/lib/markdown/raw-as-text'
import { defaultUrlRule } from '@/lib/markdown/safe-urls'

interface HastNode {
  type: string
  properties?: Record<string, unknown>
  children?: HastNode[]
}

/** Every address takes react-markdown's default rule. */
function rehypeDefaultUrls() {
  const walk = (node: HastNode): void => {
    for (const name of ['href', 'src']) {
      const address = node.properties?.[name]
      if (typeof address === 'string') node.properties![name] = defaultUrlRule(address)
    }
    node.children?.forEach(walk)
  }
  return walk
}

const plain = unified()
  .use(remarkParse)
  .use(remarkRehype, { allowDangerousHtml: true })
  .use(rehypeRawAsText)
  .use(rehypeDefaultUrls)
  .use(rehypeStringify)
  .freeze()

const gfm = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkRehype, { allowDangerousHtml: true })
  .use(rehypeRawAsText)
  .use(rehypeDefaultUrls)
  .use(rehypeStringify)
  .freeze()

export async function renderPlainMarkdown(markdown: string, options: { gfm?: boolean } = {}): Promise<string> {
  return String(await (options.gfm ? gfm : plain).process(markdown))
}
