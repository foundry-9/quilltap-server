/**
 * Markdown to HTML as react-markdown draws it with no components of ours:
 * CommonMark, GFM when asked, the URL allowlist, and raw HTML shown as the
 * text it is. No math, no roleplay patterns, no hard breaks. For text that is
 * neither a chat message (`lib/services/markdown-render-html.ts`) nor a stored
 * document (`lib/library/render-markdown-document.ts`): the Almanack's report,
 * a prompt template's preview.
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
import { rehypeSafeUrls } from '@/lib/markdown/safe-urls'

const plain = unified()
  .use(remarkParse)
  .use(remarkRehype, { allowDangerousHtml: true })
  .use(rehypeRawAsText)
  .use(rehypeSafeUrls)
  .use(rehypeStringify)
  .freeze()

const gfm = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkRehype, { allowDangerousHtml: true })
  .use(rehypeRawAsText)
  .use(rehypeSafeUrls)
  .use(rehypeStringify)
  .freeze()

export async function renderPlainMarkdown(markdown: string, options: { gfm: boolean }): Promise<string> {
  return String(await (options.gfm ? gfm : plain).process(markdown))
}
