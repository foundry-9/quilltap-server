/**
 * The words for a change of an outfit's pronoun guidance: the question asked
 * when its pieces would change too, and the toast after. Pure; shared by both
 * UIs.
 *
 * @module lib/ui/wardrobe/pronoun-guidance-wording
 */

import { standardPronounLabel } from '@/lib/characters/pronoun-presets'
import { pluralize } from '@/lib/folder-browser/view'
import type { PronounGuidanceChange } from '@/lib/schemas/wardrobe.types'

/** The question itself, by what was chosen in the menu. */
export function pronounGuidanceScopeQuestion(title: string, change: PronounGuidanceChange, changing: number): string {
  const pieces = pluralize(changing, 'piece')
  switch (change.op) {
    case 'add':
      return `"${title}" is henceforth cut for ${standardPronounLabel(change.subject)}. Shall its ${pieces} be marked likewise, or is the ensemble alone to bear the label?`
    case 'remove':
      return `"${title}" is no longer cut for ${standardPronounLabel(change.subject)}. Shall the same be struck from its ${pieces}, or only from the ensemble?`
    case 'clear':
      return `"${title}" is to be offered to one and all. Shall its ${pieces} be freed of ${changing === 1 ? 'its' : 'their'} guidance as well?`
  }
}

/** The toast for a guidance change, in the house voice. */
export function pronounGuidanceToast(
  title: string,
  change: PronounGuidanceChange,
  componentsChanged: number,
  hidden: boolean,
): string {
  const what =
    change.op === 'add'
      ? `"${title}" is henceforth cut for ${standardPronounLabel(change.subject)}`
      : change.op === 'remove'
        ? `"${title}" is no longer cut for ${standardPronounLabel(change.subject)}`
        : `"${title}" is now offered to one and all`
  const pieces = componentsChanged > 0 ? `, and ${pluralize(componentsChanged, 'piece')} with it` : ''
  const retired = hidden
    ? `. ${componentsChanged > 0 ? 'Some of these retire' : 'It retires'} from the present list, which is keeping to this character's pronouns`
    : ''
  return `${what}${pieces}${retired}`
}
