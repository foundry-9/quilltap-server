'use client'

/**
 * FilePreviewDocx — a `.docx` shown read-only.
 *
 * The server renders the document to HTML with mammoth
 * (`?action=render-html`, which already neutralises link targets); the HTML
 * is sanitised again here with DOMPurify before it reaches the page, since
 * there is no DOM on the server to do it there. Formatting beyond what
 * mammoth maps (headings, emphasis, lists, tables, links, images) is not
 * reproduced — this is a reading copy, not an editor.
 */

import { useMemo } from 'react'
import { sanitizeDocxHtml } from '@/lib/library/sanitize-docx'

export { sanitizeDocxHtml } from '@/lib/library/sanitize-docx'

interface FilePreviewDocxProps {
  /** The rendered HTML, unsanitised; null while loading. */
  html: string | null
  isLoading: boolean
  error: string | null
}

export default function FilePreviewDocx({ html, isLoading, error }: Readonly<FilePreviewDocxProps>) {
  const safe = useMemo(() => (html ? sanitizeDocxHtml(html) : ''), [html])

  if (isLoading) {
    return <div className="animate-pulse qt-text-secondary p-6">Unfolding the document…</div>
  }
  if (error) {
    return <div className="qt-text-destructive p-6">{error}</div>
  }
  return (
    <div className="w-full overflow-y-auto max-h-[70cqh] p-4">
      <div className="qt-markdown" dangerouslySetInnerHTML={{ __html: safe }} />
    </div>
  )
}
