/**
 * The typeaheads' "is the opener glued to what came before?" rule, apart from
 * any editor. Shared by React's `$isGluedToPreviousRun`
 * (`components/chat/lexical/typeahead/trigger-context.ts`) and the Angular
 * editor's caret context (`web/src/app/editor/typeahead/caret-context.ts`).
 *
 * @module lib/editor/typeahead-context
 */

import { isTriggerOpenerContext, openerContextAllows } from '@/lib/char-insert/trigger'
import type { TriggerConfig } from '@/lib/char-insert/types'

/**
 * Whether an opener at the very start of a run is glued to the text of the
 * run before it: `**bold**:smi` must not open a menu. The rule itself comes
 * from Tier B rather than being re-derived.
 *
 * Pass the profile's `TriggerConfig` when it has one, so a profile that
 * loosens the rule (`openerContext`, Unicode's `0\deg`) is held to the same
 * rule across a run boundary as within one. Without it the word-start rule
 * applies.
 */
export function openerGluedTo(previousText: string, config?: TriggerConfig): boolean {
  const lastChar = previousText[previousText.length - 1]
  if (!lastChar) return false

  return config ? !openerContextAllows(lastChar, config) : !isTriggerOpenerContext(lastChar)
}
