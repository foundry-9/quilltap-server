/**
 * Where an Atlas entry is filed, as a name chip's popup says it.
 */

import { atlasTierLabel } from '@/lib/ui/salon/mention-chips'

describe('atlasTierLabel', () => {
  it.each([
    ['general', 'Quilltap General'],
    ['project', 'Project · Orrery'],
    ['group', 'Group · Orrery'],
    ['character', "Orrery's vault"],
  ])('names the %s shelf', (scope, label) => {
    expect(atlasTierLabel({ scope, name: 'Orrery' } as never)).toBe(label)
  })
})
