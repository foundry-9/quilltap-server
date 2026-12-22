/**
 * A template delimiter as the text put before and after what it marks.
 *
 * Apart from `annotations.ts` (which re-exports it) so that the editor in the
 * browser can import it without the template schemas, which reach the logger.
 *
 * @module lib/chat/delimiter-affixes
 */

import type { TemplateDelimiter } from '@/lib/schemas/template.types'

/**
 * Convert a TemplateDelimiter to prefix/suffix form for text insertion / tooltips.
 * - `wrap` → its open/close (string ⇒ same on both sides; tuple ⇒ [open, close]).
 * - `linePrefix` → { prefix: marker, suffix: '' }.
 * - `tagPrefix` → { prefix: open, suffix: close }.
 */
export function delimiterToPrefixSuffix(delimiter: TemplateDelimiter): { prefix: string; suffix: string } {
  switch (delimiter.kind) {
    case 'linePrefix':
      return { prefix: delimiter.marker, suffix: '' }
    case 'tagPrefix':
      return { prefix: delimiter.open, suffix: delimiter.close }
    case 'wrap':
    default:
      if (typeof delimiter.delimiters === 'string') {
        return { prefix: delimiter.delimiters, suffix: delimiter.delimiters }
      }
      return { prefix: delimiter.delimiters[0], suffix: delimiter.delimiters[1] }
  }
}
