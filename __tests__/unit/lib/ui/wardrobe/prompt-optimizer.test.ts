/**
 * The portrait-cue review's account of whose wardrobe it reads and what it
 * leaves out.
 */

import { describeScope } from '@/lib/ui/wardrobe/prompt-optimizer'
import type { WardrobeContainerScope } from '@/lib/wardrobe/wardrobe-container'

const describeFor = (scope: WardrobeContainerScope, owner?: string) =>
  describeScope({ scope, id: scope === 'general' ? null : 'x' }, owner)

describe('describeScope', () => {
  it.each([
    ['character', "Perpetua's", "this character's", "character's own pieces"],
    ['group', "the Perpetua group's", "this group's", "group's own pieces"],
    ['project', "the Perpetua project's", "this project's", "project's own pieces"],
  ] as const)('speaks of a %s wardrobe with or without its name', (scope, named, unnamed, excluded) => {
    expect(describeFor(scope, 'Perpetua').whose).toBe(named)
    expect(describeFor(scope).whose).toBe(unnamed)
    expect(describeFor(scope).excluded).toContain(excluded)
  })

  it('speaks of Quilltap General', () => {
    expect(describeFor('general', 'ignored')).toEqual({
      whose: 'the Quilltap General',
      excluded: "Only the Quilltap General pieces are examined: nothing from a character's own closet, a group or a project",
    })
  })
})
