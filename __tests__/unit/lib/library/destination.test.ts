/**
 * The stores a file or folder may be sent to: how the list is summarised and
 * which of them can take a move, copy, save or hard link.
 */

import { eligibleStores, summarizeStores, type StoreSummary } from '@/lib/library/destination'
import type { DocMountPoint } from '@/lib/schemas/mount-index.types'

const row = (id: string, name: string, over: Partial<DocMountPoint> = {}) =>
  ({
    id,
    name,
    mountType: 'database',
    storeType: 'documents',
    enabled: true,
    conversionStatus: 'idle',
    scanStatus: 'idle',
    basePath: '/somewhere',
    ...over,
  }) as unknown as DocMountPoint

const rows = [
  row('db', 'Zephyr'),
  row('db2', 'The Almanac'),
  row('fs', 'Cellar', { mountType: 'filesystem' }),
  row('obs', 'Bureau', { mountType: 'obsidian', storeType: 'character' }),
  row('off', 'Dormant', { enabled: false }),
  row('busy', 'Echo', { conversionStatus: 'converting' }),
]
const stores = summarizeStores(rows)
const byId = (id: string) => stores.find((s) => s.id === id)!
const ids = (list: StoreSummary[]) => list.map((s) => s.id)

describe('summarizeStores', () => {
  it('lists by name, ignoring a leading "The"', () => {
    expect(stores.map((s) => s.name)).toEqual(['The Almanac', 'Bureau', 'Cellar', 'Dormant', 'Echo', 'Zephyr'])
  })

  it('keeps what the chooser reads, with capabilities derived from the store’s state', () => {
    expect(byId('obs')).toEqual({
      id: 'obs',
      name: 'Bureau',
      mountType: 'obsidian',
      storeType: 'character',
      enabled: true,
      ownerArchived: false,
      capabilities: expect.objectContaining({ canMoveIn: true, canMoveOut: true }),
    })
    expect(byId('off').capabilities).toMatchObject({ canMoveIn: false })
    expect(byId('busy').capabilities).toMatchObject({ canMoveIn: false })
  })
})

describe('eligibleStores', () => {
  it.each(['move', 'copy', 'save', 'link'] as const)('does not offer the vault of an archived character for a %s (S10.P8)', (mode) => {
    const [vault, open] = summarizeStores([{ ...row('tomb', 'A vault', { storeType: 'character' }), ownerArchived: true }, row('open', 'B vault', { storeType: 'character' })])
    expect(ids(eligibleStores([vault, open], mode, byId('db')))).toEqual(['open'])
  })

  it.each(['move', 'copy', 'save'] as const)('offers every store that can receive a %s', (mode) => {
    expect(ids(eligibleStores(stores, mode, byId('fs')))).toEqual(['db2', 'obs', 'fs', 'db'])
  })

  it('refuses a disabled store even if its capabilities say otherwise', () => {
    const odd = { ...byId('db'), enabled: false }
    expect(eligibleStores([odd], 'copy', undefined)).toEqual([])
  })

  it('refuses a store whose capabilities are unknown', () => {
    const odd = { ...byId('db'), capabilities: undefined }
    expect(eligibleStores([odd], 'move', undefined)).toEqual([])
  })

  it('hard links from a database store only into database stores', () => {
    expect(ids(eligibleStores(stores, 'link', byId('db')))).toEqual(['db2', 'db'])
  })

  it('hard links from a folder on disk only within itself', () => {
    expect(ids(eligibleStores(stores, 'link', byId('fs')))).toEqual(['fs'])
  })

  it('offers no hard link without a source', () => {
    expect(eligibleStores(stores, 'link', undefined)).toEqual([])
  })
})
