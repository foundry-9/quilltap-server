/**
 * The Atlas browser's search (name, aliases, look), its title order, and the
 * words its folder picker says of a refused filing.
 */

import { ATLAS_PICKER_WORDING, filterAtlasEntries } from '@/lib/atlas/browse'
import { AtlasRequestError } from '@/lib/atlas/request'
import type { AtlasEntryWithOrigin } from '@/lib/schemas/atlas.types'

const entry = (name: string, extra: Partial<AtlasEntryWithOrigin> = {}) =>
  ({ id: name, name, aliases: [], graphicPrompt: null, ...extra }) as unknown as AtlasEntryWithOrigin

const ENTRIES = [
  entry('Zephyr Quay'),
  entry('The Gilded Lantern', { aliases: ['Old Tavern'] }),
  entry('apple orchard', { graphicPrompt: 'rows of Crooked trees' }),
  entry('Mill', { aliases: undefined as never, graphicPrompt: undefined as never }),
]
const names = (list: AtlasEntryWithOrigin[]) => list.map((e) => e.name)

describe('filterAtlasEntries', () => {
  it('lists everything, by title, when the search is blank', () => {
    const sorted = ['apple orchard', 'The Gilded Lantern', 'Mill', 'Zephyr Quay']
    expect(names(filterAtlasEntries(ENTRIES, ''))).toEqual(sorted)
    expect(names(filterAtlasEntries(ENTRIES, '   '))).toEqual(sorted)
  })

  it('leaves the list it was given alone', () => {
    const list = [...ENTRIES]
    filterAtlasEntries(list, '')
    expect(names(list)).toEqual(names(ENTRIES))
  })

  it('finds by name, alias and look, whatever the case and padding', () => {
    expect(names(filterAtlasEntries(ENTRIES, '  QUAY '))).toEqual(['Zephyr Quay'])
    expect(names(filterAtlasEntries(ENTRIES, 'old tav'))).toEqual(['The Gilded Lantern'])
    expect(names(filterAtlasEntries(ENTRIES, 'crooked'))).toEqual(['apple orchard'])
    expect(filterAtlasEntries(ENTRIES, 'submarine')).toEqual([])
  })
})

describe('ATLAS_PICKER_WORDING', () => {
  it('words a taken name in the Atlas’s own terms, and falls back otherwise', () => {
    const taken = new AtlasRequestError('taken', 409, 'NAME_TAKEN', { name: 'Mill' })
    expect(ATLAS_PICKER_WORDING.describeError(taken, 'fallback')).toContain('already filed in this atlas')
    expect(ATLAS_PICKER_WORDING.describeError(undefined, 'Could not move it')).toBe('Could not move it')
  })
})
