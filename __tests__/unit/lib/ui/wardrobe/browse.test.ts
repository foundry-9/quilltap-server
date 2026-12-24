/**
 * The Wardrobe browser's filters and its words for folders.
 */

import {
  filterWardrobeItems,
  outfitComponentsLegend,
  SLOT_FILTERS,
  WARDROBE_PICKER_WORDING,
  wardrobeFolderDeleteMessage,
  type WardrobeBrowseFilters,
} from '@/lib/ui/wardrobe/browse'
import type { TierItem } from '@/lib/ui/wardrobe/tier-item.types'
import type { WardrobeItem } from '@/lib/schemas/wardrobe.types'

const item = (title: string, types: string[], over: Record<string, unknown> = {}) =>
  ({
    id: title,
    title,
    types,
    componentItemIds: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    ...over,
  }) as unknown as TierItem

const items = [
  item('Velvet Coat', ['top'], { wear: { wearCount: 2, lastWornAt: '2026-02-01T00:00:00.000Z' } }),
  item('Boots', ['footwear']),
  item('Evening Look', ['top', 'bottom'], { componentItemIds: ['a', 'b'] }),
  item('Borrowed Hat', ['accessories']),
]
const base: WardrobeBrowseFilters = {
  sort: 'title',
  neverWornOnly: false,
  slot: 'all',
  kind: 'items',
  title: '',
  ownOnly: false,
  canManage: (i) => i.title !== 'Borrowed Hat',
}
const titles = (over: Partial<WardrobeBrowseFilters>) => filterWardrobeItems(items, { ...base, ...over }).map((i) => i.title)

describe('filterWardrobeItems', () => {
  it('splits single pieces from outfits, sorted', () => {
    expect(titles({})).toEqual(['Boots', 'Borrowed Hat', 'Velvet Coat'])
    expect(titles({ kind: 'outfits' })).toEqual(['Evening Look'])
  })

  it('narrows to a slot', () => {
    expect(titles({ slot: 'top' })).toEqual(['Velvet Coat'])
    expect(SLOT_FILTERS[0]).toBe('all')
    expect(SLOT_FILTERS).toContain('top')
  })

  it('searches titles, ignoring case and outer spaces', () => {
    expect(titles({ title: '  vELVet ' })).toEqual(['Velvet Coat'])
  })

  it('can leave out what the view may not manage', () => {
    expect(titles({ ownOnly: true })).toEqual(['Boots', 'Velvet Coat'])
  })

  it('can keep only the never worn', () => {
    expect(titles({ neverWornOnly: true })).toEqual(['Boots', 'Borrowed Hat'])
  })
})

describe('wardrobeFolderDeleteMessage', () => {
  const folder = { name: 'Capes', parentLabel: 'the top' }

  it('counts what moves up, mentioning unseen archived pieces', () => {
    expect(wardrobeFolderDeleteMessage({ ...folder, count: 1 }, false)).toBe(
      'Send its 1 item (and any archived pieces filed there) up to the top? Only the folder itself goes.',
    )
    expect(wardrobeFolderDeleteMessage({ ...folder, count: 2 }, true)).toBe(
      'Send its 2 items up to the top? Only the folder itself goes.',
    )
  })

  it('calls a folder empty only when archived pieces are on show', () => {
    expect(wardrobeFolderDeleteMessage({ ...folder, count: 0 }, true)).toBe('Remove the empty folder "Capes"?')
    expect(wardrobeFolderDeleteMessage({ ...folder, count: 0 }, false)).toBe(
      'Remove the folder "Capes"? Anything archived in it goes up to the top.',
    )
  })
})

describe('outfitComponentsLegend', () => {
  const outfit = (...ids: string[]) => ({ componentItemIds: ids }) as unknown as WardrobeItem

  it('speaks of one outfit', () => {
    expect(outfitComponentsLegend([outfit('a')])).toBe('This outfit bundles 1 component')
    expect(outfitComponentsLegend([outfit('a', 'b')])).toBe('This outfit bundles 2 components')
  })

  it('totals several', () => {
    expect(outfitComponentsLegend([outfit('a'), outfit('b', 'c')])).toBe(
      '2 of these are outfits, bundling 3 components between them',
    )
  })
})

describe('the folder picker’s wording', () => {
  it('passes on the error’s own message, else the fallback', () => {
    expect(WARDROBE_PICKER_WORDING.describeError(new Error('No room'), 'It failed')).toBe('No room')
    expect(WARDROBE_PICKER_WORDING.describeError(undefined, 'It failed')).toBe('It failed')
  })
})
