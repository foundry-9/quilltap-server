/**
 * The Inventory object editor's draft: what the fields start with, what an
 * instance inherits, and the body a save sends.
 */

import {
  inheritedFieldsOf,
  inventoryDraftOf,
  inventoryItemBody,
  type InventoryDraft,
} from '@/lib/inventory/item-draft'
import type { ResolvedInventoryItem } from '@/lib/schemas/inventory.types'

function obj(fields: Partial<ResolvedInventoryItem> = {}): ResolvedInventoryItem {
  return {
    id: 'o-1',
    kind: 'item',
    name: 'brass key',
    title: null,
    description: null,
    imageDescription: null,
    showInAvatar: false,
    equippedByDefault: false,
    maxEquipped: 1,
    canCopy: false,
    isArchetype: false,
    parentId: null,
    itemIds: [],
    metadata: {},
    folder: '',
    archivedAt: null,
    createdAt: '2026-10-18T00:00:00.000Z',
    updatedAt: '2026-10-18T00:00:00.000Z',
    ...fields,
  }
}

const draft = (fields: Partial<InventoryDraft> = {}): InventoryDraft => ({
  ...inventoryDraftOf(null, 'item', ''),
  name: 'brass key',
  ...fields,
})

const body = (args: {
  draft?: InventoryDraft
  item?: ResolvedInventoryItem | null
  isKit?: boolean
  inherit?: string[]
  touched?: Array<keyof InventoryDraft>
}) =>
  inventoryItemBody({
    draft: args.draft ?? draft(),
    item: args.item ?? null,
    isKit: args.isKit ?? false,
    inherit: new Set(args.inherit ?? []) as never,
    touched: new Set(args.touched ?? []),
  })

describe('inventoryDraftOf', () => {
  it('starts a new object blank, in the folder it was begun in', () => {
    expect(inventoryDraftOf(null, 'item', 'Tools')).toEqual({
      name: '',
      title: '',
      description: '',
      imageDescription: '',
      showInAvatar: false,
      equippedByDefault: false,
      maxEquipped: 1,
      canCopy: false,
      isArchetype: false,
      emoji: '',
      svg: '',
      folder: 'Tools',
      metadataText: '',
      itemIds: [],
    })
    expect(inventoryDraftOf(null, 'archetype', '').isArchetype).toBe(true)
    expect(inventoryDraftOf(null, 'kit', '').isArchetype).toBe(false)
  })

  it("starts an edit from the object's own values and folder", () => {
    const item = obj({
      title: 'The Brass Key',
      description: 'Opens the attic.',
      imageDescription: 'A small key.',
      showInAvatar: true,
      equippedByDefault: true,
      maxEquipped: 3,
      canCopy: true,
      isArchetype: true,
      emoji: '🗝',
      svg: '<svg/>',
      folder: 'Keys',
      metadata: { wards: 2 },
      itemIds: ['a'],
    })
    expect(inventoryDraftOf(item, 'item', 'Elsewhere')).toEqual({
      name: 'brass key',
      title: 'The Brass Key',
      description: 'Opens the attic.',
      imageDescription: 'A small key.',
      showInAvatar: true,
      equippedByDefault: true,
      maxEquipped: 3,
      canCopy: true,
      isArchetype: true,
      emoji: '🗝',
      svg: '<svg/>',
      folder: 'Keys',
      metadataText: '{\n  "wards": 2\n}',
      itemIds: ['a'],
    })
    expect(inventoryDraftOf(obj(), 'item', '').metadataText).toBe('')
  })
})

describe('inheritedFieldsOf', () => {
  it('is empty for a new object or one with no archetype', () => {
    expect(inheritedFieldsOf(null).size).toBe(0)
    expect(inheritedFieldsOf(obj()).size).toBe(0)
  })

  it('is every inheritable field the instance does not override', () => {
    const fields = inheritedFieldsOf(obj({ parentId: 'a-1', overriddenFields: ['title', 'metadata'] }))
    expect([...fields].sort()).toEqual(
      ['canCopy', 'description', 'emoji', 'equippedByDefault', 'imageDescription', 'maxEquipped', 'name', 'showInAvatar', 'svg'],
    )
    expect(inheritedFieldsOf(obj({ parentId: 'a-1' })).size).toBe(11)
  })
})

describe('inventoryItemBody', () => {
  it('trims the words, and sends null for a blank one', () => {
    expect(body({ draft: draft({ name: '  lamp ', title: ' The Lamp ', description: '   ', emoji: '' }) })).toEqual({
      kind: 'item',
      name: 'lamp',
      title: 'The Lamp',
      description: null,
      imageDescription: null,
      showInAvatar: false,
      equippedByDefault: false,
      maxEquipped: 1,
      canCopy: false,
      isArchetype: false,
      emoji: null,
      svg: null,
      metadata: {},
      folder: '',
      itemIds: [],
    })
  })

  it.each([
    [0, 1],
    [-4, 1],
    [Number.NaN, 1],
    [2.6, 3],
    [5000, 999],
  ])('keeps the carry limit between 1 and 999 (%p)', (typed, sent) => {
    expect(body({ draft: draft({ maxEquipped: typed }) })?.maxEquipped).toBe(sent)
  })

  it('parses the metadata, and refuses anything but a JSON object', () => {
    expect(body({ draft: draft({ metadataText: '{"wards": 2}' }) })?.metadata).toEqual({ wards: 2 })
    expect(body({ draft: draft({ metadataText: ' \n ' }) })).not.toBeNull()
    for (const metadataText of ['{oops', '[1]', '3', '"words"', 'null']) {
      expect(body({ draft: draft({ metadataText }) })).toBeNull()
    }
  })

  it('creates a kit with its pieces, never as an archetype', () => {
    const made = body({ draft: draft({ isArchetype: true, itemIds: ['a', 'b'] }), isKit: true })
    expect(made).toMatchObject({ kind: 'kit', isArchetype: false, itemIds: ['a', 'b'] })
  })

  it('creates an archetype when asked, with no pieces', () => {
    const made = body({ draft: draft({ isArchetype: true, itemIds: ['a'] }) })
    expect(made).toMatchObject({ kind: 'item', isArchetype: true, itemIds: [] })
  })

  it('edits an object without restating its kind or giving it pieces', () => {
    const sent = body({ item: obj(), draft: draft({ isArchetype: true, itemIds: ['a'] }) })!
    expect(sent.isArchetype).toBe(true)
    expect(sent).not.toHaveProperty('kind')
    expect(sent).not.toHaveProperty('itemIds')
  })

  it('edits a kit with its pieces and no archetype flag', () => {
    const sent = body({ item: obj({ kind: 'kit' }), isKit: true, draft: draft({ itemIds: ['a'] }) })!
    expect(sent.itemIds).toEqual(['a'])
    expect(sent).not.toHaveProperty('isArchetype')
  })

  it('sends for an instance only the edited fields it does not inherit', () => {
    const sent = body({
      item: obj({ parentId: 'a-1' }),
      draft: draft({ description: ' Mine now. ', title: 'Untouched', name: 'renamed', metadataText: '{"a":1}', folder: 'Keys' }),
      inherit: ['name'],
      touched: ['description', 'name', 'metadataText', 'isArchetype'],
    })
    expect(sent).toEqual({ folder: 'Keys', description: 'Mine now.', metadata: { a: 1 } })
  })
})
