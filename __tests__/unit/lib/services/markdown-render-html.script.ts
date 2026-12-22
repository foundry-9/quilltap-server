/**
 * Run by markdown-render-html.test.ts in a Node process of its own, under
 * tsx: the Markdown pipeline (unified, remark, rehype) is ESM-only and does
 * not load under Jest. Reads a JSON list of cases from the first argument,
 * renders each through the pipeline (`renderMarkdownHtml`) and through the
 * server's service (`renderMarkdownToHtml`), and prints both as JSON.
 */

import { markdownFallbackHtml, renderMarkdownHtml, type MarkdownRenderOptions } from '@/lib/services/markdown-render-html'
import { renderMarkdownToHtml } from '@/lib/services/markdown-renderer.service'

interface Case {
  content: string
  options?: MarkdownRenderOptions
}

async function main(): Promise<void> {
  const cases = JSON.parse(process.argv[2]) as Case[]
  const out = []
  for (const { content, options } of cases) {
    out.push({
      pipeline: await renderMarkdownHtml(content, options),
      service: await renderMarkdownToHtml(content, options),
      fallback: markdownFallbackHtml(content),
    })
  }
  process.stdout.write(JSON.stringify(out))
}

void main()
