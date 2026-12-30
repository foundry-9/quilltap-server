/**
 * The Inventory browser's filters (kind tab, search, own only, Equipped only),
 * its title order, the tier an object sits in from a character's view, and the
 * words its folder picker says of a refused filing.
 */

import { INVENTORY_PICKER_WORDING, filterInventory, tierOfInventoryItem, type InventoryFilter } from '@/lib/inventory/browse'
import { InventoryRequestError } from '@/lib/inventory/request'
import type { ResolvedInventoryItem } from '@/lib/schemas/inventory.types'

const OWN = { scope: 'character', id: 'c-ada', name: 'Ada' }

function obj(id: string, extra: Partial<ResolvedInventoryItem> = {}): ResolvedInventoryItem {
  return { id, kind: 'item', name: id, title: null, isArchetype: false, origin: OWN, ...extra } as ResolvedInventoryItem
}

const SWORD = obj('sword', { title: 'Excalibur' })
const RING = obj('ring', { name: 'signet ring' })
const BOW = obj('bow', { name: 'The Magic Bow', isArchetype: true, origin: { scope: 'project', id: 'p-1', name: 'Quest' } as never })
const KIT = obj('kit', { name: 'ranger loadout', kind: 'kit' })
const IDLE_KIT = obj('idle', { name: 'idle loadout', kind: 'kit' })
const ALL = [SWORD, RING, BOW, KIT, IDLE_KIT]

const run = (over: Partial<InventoryFilter> = {}, items = ALL) =>
  filterInventory(items, {
    sort: 'name',
    search: '',
    kind: 'items',
    ownOnly: false,
    canManage: (i) => i.origin?.scope === 'character',
    carriedOnly: null,
    ...over,
  }).map((i) => i.id)

describe('filterInventory', () => {
  it('shows plain objects on Items, kits on Kits and archetypes on Archetypes', () => {
    expect(run()).toEqual(['sword', 'ring'])
    expect(run({ kind: 'kits' })).toEqual(['idle', 'kit'])
    expect(run({ kind: 'archetypes' })).toEqual(['bow'])
  })

  it('sorts by title, else name, ignoring a leading "The"', () => {
    const items = [obj('z', { name: 'zither' }), obj('m', { name: 'aaa', title: 'The Map' }), obj('o', { name: 'oar' })]
    expect(run({}, items)).toEqual(['m', 'o', 'z'])
  })

  it('puts starred objects first under either sort, each group in the sort\'s own order', () => {
    const items = [
      obj('a', { name: 'apple', createdAt: '2026-01-01T00:00:00.000Z' }),
      obj('b', { name: 'bell', createdAt: '2026-03-01T00:00:00.000Z', starred: true }),
      obj('c', { name: 'candle', createdAt: '2026-02-01T00:00:00.000Z' }),
      obj('d', { name: 'drum', createdAt: '2026-04-01T00:00:00.000Z', starred: true }),
    ]
    expect(run({}, items)).toEqual(['b', 'd', 'a', 'c'])
    expect(run({ sort: 'newest' }, items)).toEqual(['d', 'b', 'c', 'a'])
  })

  it('reads an unstarred `false` as no star, and sorts undated objects by name under Newest', () => {
    const items = [obj('z', { name: 'zither', starred: false }), obj('a', { name: 'anvil' })]
    expect(run({}, items)).toEqual(['a', 'z'])
    expect(run({ sort: 'newest' }, items)).toEqual(['a', 'z'])
  })

  it('searches both title and name, whatever the case and padding', () => {
    expect(run({ search: '  EXCAL ' })).toEqual(['sword'])
    expect(run({ search: 'signet' })).toEqual(['ring'])
    expect(run({ search: 'sword' })).toEqual(['sword'])
    expect(run({ search: 'trumpet' })).toEqual([])
    expect(run({ search: '   ' })).toEqual(['sword', 'ring'])
  })

  it('drops borrowed objects with "Show shared" off', () => {
    expect(run({ kind: 'archetypes', ownOnly: true })).toEqual([])
    expect(run({ ownOnly: true })).toEqual(['sword', 'ring'])
  })

  it('keeps only what is carried, and kits partly or wholly on', () => {
    const carriedOnly = { equipped: [RING], kits: { kit: 'some' as const, idle: 'none' as const } }
    expect(run({ carriedOnly })).toEqual(['ring'])
    expect(run({ kind: 'kits', carriedOnly })).toEqual(['kit'])
    expect(run({ kind: 'kits', carriedOnly: { equipped: [], kits: { kit: 'all', idle: 'none' } } })).toEqual(['kit'])
    // A kit with no recorded state is not carried.
    expect(run({ kind: 'kits', carriedOnly: { equipped: [], kits: { kit: 'all' } } })).toEqual(['kit'])
    expect(run({ carriedOnly: { equipped: [], kits: {} } })).toEqual([])
  })
})

describe('tierOfInventoryItem', () => {
  it('is the character’s own when manageable or of no known origin', () => {
    expect(tierOfInventoryItem(BOW, true)).toBe('own')
    expect(tierOfInventoryItem(obj('x', { origin: undefined }), false)).toBe('own')
  })

  it('names the tier a borrowed object comes from', () => {
    expect(tierOfInventoryItem(BOW, false)).toBe('project:p-1')
    const general = obj('g', { origin: { scope: 'general', id: 'ignored', name: 'Quilltap General' } as never })
    expect(tierOfInventoryItem(general, false)).toBe('general:')
  })
})

describe('INVENTORY_PICKER_WORDING', () => {
  it('words a refused copy of a one-off object', () => {
    const refusal = new InventoryRequestError('no', 400, 'NOT_COPYABLE', { itemIds: ['a'] })
    expect(INVENTORY_PICKER_WORDING.describeError(refusal, 'fallback')).toContain('one of a kind')
  })
})
