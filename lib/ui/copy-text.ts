/**
 * Copy a piece of text to the clipboard: the Clipboard API first, then a
 * hidden textarea and `document.execCommand` for a browser (or a page served
 * over plain HTTP) without it. Answers whether the text was copied. One copy
 * for React's `useCopyToClipboard` and the Angular app's
 * `copyToClipboard` (`web/src/app/ui/copy-to-clipboard.ts`, 5.0 port, phase A4).
 *
 * @module lib/ui/copy-text
 */

import { getErrorMessage } from '@/lib/error-utils'

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    try {
      const textarea = document.createElement('textarea')
      textarea.value = text
      textarea.style.position = 'fixed'
      textarea.style.opacity = '0'
      document.body.appendChild(textarea)
      textarea.select()
      const ok = document.execCommand('copy')
      document.body.removeChild(textarea)
      return ok
    } catch (err) {
      console.error('Failed to copy to clipboard', { error: getErrorMessage(err) })
      return false
    }
  }
}
