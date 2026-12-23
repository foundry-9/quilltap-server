/**
 * A prompt's Markdown to HTML for reading, as React's previews draw it with
 * react-markdown: the URL allowlist (`qtap://` kept), raw HTML shown as the
 * text it is, and GFM only where the preview asks for it. For a document, with
 * its math and frontmatter, see `lib/library/render-markdown-document.ts`.
 *
 * The HTML still goes through the caller's sanitising door before it reaches
 * the page.
 *
 * @module lib/ui/character/render-prompt-markdown
 */

import rehypeStringify from 'rehype-stringify'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import remarkRehype from 'remark-rehype'
import { unified } from 'unified'
import { rehypeRawAsText } from '@/lib/library/render-markdown-document'
import { rehypeSafeUrls } from '@/lib/markdown/safe-urls'

export async function renderPromptMarkdown(markdown: string, options: { gfm: boolean }): Promise<string> {
  const processor = unified().use(remarkParse)
  if (options.gfm) processor.use(remarkGfm)
  return String(
    await processor
      .use(remarkRehype, { allowDangerousHtml: true })
      .use(rehypeRawAsText)
      .use(rehypeSafeUrls)
      .use(rehypeStringify)
      .process(markdown),
  )
}
