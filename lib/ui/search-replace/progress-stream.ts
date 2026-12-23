/**
 * Reads a global replace's progress over its side channel (SSE).
 *
 * The caller opens the reader BEFORE it posts the replace, so the first event
 * cannot be missed. The POST's own response is what settles the run; this only
 * feeds the live status line, so every failure here is swallowed.
 *
 * Shared by the React page (`components/tools/global-search-replace/`) and the
 * Angular one (`web/src/app/surfaces/search-replace/`).
 *
 * @module lib/ui/search-replace/progress-stream
 */

import { splitSseBuffer } from '@/lib/chat/frame-stream'
import type { GlobalReplaceProgressEvent } from '@/lib/search-replace/types'

export async function readReplaceProgress(
  progressId: string,
  signal: AbortSignal,
  onEvent: (event: GlobalReplaceProgressEvent) => void,
): Promise<void> {
  try {
    const res = await fetch(
      `/api/v1/search-replace?action=global-progress&id=${encodeURIComponent(progressId)}`,
      { signal, headers: { Accept: 'text/event-stream' } },
    )
    if (!res.ok || !res.body) return

    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''

    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      const { lines, rest } = splitSseBuffer(buffer, decoder.decode(value, { stream: true }))
      buffer = rest
      for (const line of lines) {
        if (!line.startsWith('data: ')) continue
        const raw = line.slice(6).trim()
        if (!raw) continue
        try {
          onEvent(JSON.parse(raw) as GlobalReplaceProgressEvent)
        } catch {
          // A malformed frame is skipped.
        }
      }
    }
  } catch {
    // Aborted (the run settled) or a transient network error.
  }
}
