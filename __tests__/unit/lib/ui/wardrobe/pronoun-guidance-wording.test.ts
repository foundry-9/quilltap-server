/**
 * The question and the toast of a change to an outfit's pronoun guidance.
 */

import { pronounGuidanceScopeQuestion, pronounGuidanceToast } from '@/lib/ui/wardrobe/pronoun-guidance-wording'
import type { PronounGuidanceChange } from '@/lib/schemas/wardrobe.types'

const add: PronounGuidanceChange = { op: 'add', subject: 'she' }
const remove: PronounGuidanceChange = { op: 'remove', subject: 'they' }
const clear: PronounGuidanceChange = { op: 'clear' }

describe('pronounGuidanceScopeQuestion', () => {
  it('asks by what was chosen, counting the pieces', () => {
    expect(pronounGuidanceScopeQuestion('Gala', add, 2)).toBe(
      '"Gala" is henceforth cut for She/Her/Her. Shall its 2 pieces be marked likewise, or is the ensemble alone to bear the label?',
    )
    expect(pronounGuidanceScopeQuestion('Gala', remove, 1)).toBe(
      '"Gala" is no longer cut for They/Them/Their. Shall the same be struck from its 1 piece, or only from the ensemble?',
    )
    expect(pronounGuidanceScopeQuestion('Gala', clear, 1)).toBe(
      '"Gala" is to be offered to one and all. Shall its 1 piece be freed of its guidance as well?',
    )
    expect(pronounGuidanceScopeQuestion('Gala', clear, 3)).toContain('3 pieces be freed of their guidance')
  })
})

describe('pronounGuidanceToast', () => {
  it('says what changed, and how many pieces with it', () => {
    expect(pronounGuidanceToast('Gala', add, 0, false)).toBe('"Gala" is henceforth cut for She/Her/Her')
    expect(pronounGuidanceToast('Gala', remove, 2, false)).toBe(
      '"Gala" is no longer cut for They/Them/Their, and 2 pieces with it',
    )
    expect(pronounGuidanceToast('Gala', clear, 1, false)).toBe('"Gala" is now offered to one and all, and 1 piece with it')
  })

  it('warns when the change takes it out of the list shown', () => {
    expect(pronounGuidanceToast('Gala', add, 0, true)).toBe(
      '"Gala" is henceforth cut for She/Her/Her. It retires from the present list, which is keeping to this character\'s pronouns',
    )
    expect(pronounGuidanceToast('Gala', add, 2, true)).toContain(
      'and 2 pieces with it. Some of these retire from the present list',
    )
  })
})
