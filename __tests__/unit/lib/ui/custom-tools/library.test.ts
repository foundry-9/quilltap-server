/**
 * The Workbench library: how a store's attachment reads, which names collide,
 * which stores overflow a roster, searching, grouping and the destinations.
 */

import { MAX_ROSTER_SIZE } from '@/lib/pascal/custom-tool.types'
import {
  allDestinationStores,
  attachmentBadgeClass,
  attachmentLabel,
  collidingToolNames,
  groupToolsByStore,
  searchLibraryErrors,
  searchLibraryTools,
  storesOverRoster,
} from '@/lib/ui/custom-tools/library'
import type { CustomToolLibraryEntry, MountAttachment } from '@/lib/pascal/workbench.types'

const tool = (name: string, fields: Partial<CustomToolLibraryEntry> = {}) =>
  ({
    name,
    title: name,
    description: '',
    mountPointId: 'm-1',
    mountName: 'Almanac',
    ...fields,
  }) as CustomToolLibraryEntry

const attached = (kind: string, label = 'Orrery') => ({ kind, label }) as MountAttachment

describe('attachments', () => {
  it.each([
    ['general', 'The General Store', 'qt-badge-primary'],
    ['character', "Orrery's vault", 'qt-badge-info'],
    ['group', 'Group: Orrery', 'qt-badge-secondary'],
    ['project', 'Project: Orrery', 'qt-badge-success'],
    ['unattached', 'Unattached', 'qt-badge-outline'],
  ])('labels and colours a %s store', (kind, label, badge) => {
    expect(attachmentLabel(attached(kind))).toBe(label)
    expect(attachmentBadgeClass(attached(kind).kind)).toBe(`qt-badge ${badge}`)
  })
})

describe('collidingToolNames', () => {
  it('counts only the names that are in more than one place', () => {
    expect(collidingToolNames([tool('a'), tool('b'), tool('a'), tool('a')])).toEqual(new Map([['a', 3]]))
  })
})

describe('storesOverRoster', () => {
  it('names a store only once it holds more than a roster seats', () => {
    const full = Array.from({ length: MAX_ROSTER_SIZE }, (_, i) => tool(`a${i}`))
    const over = Array.from({ length: MAX_ROSTER_SIZE + 1 }, (_, i) =>
      tool(`b${i}`, { mountPointId: 'm-2', mountName: 'Bestiary' }),
    )
    expect(storesOverRoster([...full, ...over])).toEqual([{ mountName: 'Bestiary', count: MAX_ROSTER_SIZE + 1 }])
  })
})

describe('searching', () => {
  const tools = [
    tool('unlock', { title: 'Force the Lock', description: 'Pick it' }),
    tool('wheel', { title: 'The Arbor', description: 'Spin', mountName: 'Zoo' }),
    tool('coin', { title: 'The Arbor', description: 'Toss' }),
  ]
  const names = (search: string) => searchLibraryTools(tools, search).map((t) => t.name)

  it('orders by title, ignoring a leading "The", then by store', () => {
    expect(names('')).toEqual(['coin', 'wheel', 'unlock'])
    expect(names('   ')).toEqual(['coin', 'wheel', 'unlock'])
  })

  it('matches the name, the title and the description, whatever the case', () => {
    expect(names(' UNLOCK ')).toEqual(['unlock'])
    expect(names('arbor')).toEqual(['coin', 'wheel'])
    expect(names('pick')).toEqual(['unlock'])
    expect(names('nothing')).toEqual([])
  })

  it('finds broken definitions by path', () => {
    const errors = [{ definitionPath: 'Tools/Lock.tool.json' }, { definitionPath: 'Tools/coin.tool.json' }] as never[]
    expect(searchLibraryErrors(errors, ' lock ')).toEqual([errors[0]])
    expect(searchLibraryErrors(errors, '  ')).toEqual(errors)
  })
})

describe('groupToolsByStore', () => {
  it('gathers each store and orders the stores by name', () => {
    const tools = [tool('z', { mountPointId: 'm-2', mountName: 'The Zoo' }), tool('a'), tool('b', { mountPointId: 'm-2', mountName: 'The Zoo' })]
    expect(groupToolsByStore(tools).map(([id, s]) => [id, s.mountName, s.tools.map((t) => t.name)])).toEqual([
      ['m-1', 'Almanac', ['a']],
      ['m-2', 'The Zoo', ['z', 'b']],
    ])
  })
})

describe('allDestinationStores', () => {
  const store = (mountPointId: string) => ({ mountPointId, mountName: mountPointId, existingToolNames: [] })

  it('lists every tier in turn', () => {
    const data = {
      general: store('g'),
      projects: [{ stores: [store('p')] }],
      groups: [{ stores: [store('gr')] }],
      characters: [{ ...store('c'), characterId: 'x' }],
      other: [store('o')],
    }
    const got = allDestinationStores(data as never)
    expect(got.map((s) => s.mountPointId)).toEqual(['g', 'p', 'gr', 'c', 'o'])
    expect(got[3]).toEqual(store('c'))
  })

  it('manages without a general store', () => {
    expect(allDestinationStores({ general: null, projects: [], groups: [], characters: [], other: [] } as never)).toEqual([])
  })
})
