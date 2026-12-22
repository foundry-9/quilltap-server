'use client'

import { useCallback, useState } from 'react'
// The copy itself (the Clipboard API, then a hidden textarea) lives in
// `lib/ui/copy-text.ts`, shared with the Angular app (5.0 port, phase A4).
import { copyText } from '@/lib/ui/copy-text'

/**
 * "Click → copied!" state machine. Calls `navigator.clipboard.writeText` and
 * flips `copied` true for {@link revertAfterMs} so the caller can swap an
 * icon or label. Falls back to a hidden textarea + `document.execCommand`
 * for browsers without the Clipboard API.
 *
 * @example
 *   const { copied, copy } = useCopyToClipboard()
 *   <button onClick={() => copy(someText)}>{copied ? 'Copied' : 'Copy'}</button>
 */
export function useCopyToClipboard(revertAfterMs: number = 2000): {
  copied: boolean
  copy: (text: string) => Promise<boolean>
} {
  const [copied, setCopied] = useState(false)

  const copy = useCallback(async (text: string): Promise<boolean> => {
    const succeed = () => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), revertAfterMs)
      return true
    }

    return (await copyText(text)) ? succeed() : false
  }, [revertAfterMs])

  return { copied, copy }
}
