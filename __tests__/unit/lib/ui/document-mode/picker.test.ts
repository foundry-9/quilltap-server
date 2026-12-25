/**
 * The document picker's shelves and the words on a recent document's row.
 */

import { bucketStores, recentActionLabel, recentScopeLabel, type AccessibleStore } from '@/lib/ui/document-mode/picker'

const store = (name: string, over: Partial<AccessibleStore> = {}) =>
  ({ name, mountType: 'database', storeType: 'documents', ...over }) as AccessibleStore

describe('bucketStores', () => {
  it('shelves each store once', () => {
    const vault = store('vault', { storeType: 'character' })
    const group = store('group', { isGroupStore: true })
    const groupDisk = store('group-disk', { isGroupStore: true, mountType: 'filesystem' })
    const database = store('db')
    const folder = store('fs', { mountType: 'filesystem' })
    const obsidian = store('obs', { mountType: 'obsidian' })

    expect(bucketStores([vault, group, groupDisk, database, folder, obsidian])).toEqual({
      characterVaults: [vault],
      groupStores: [group, groupDisk],
      databaseStores: [database],
      filesystemStores: [folder, obsidian],
    })
  })
})

describe('recentScopeLabel', () => {
  it.each([
    [{ scope: 'document_store', mountPoint: 'mp', mountPointName: 'Cellar' }, 'Cellar'],
    [{ scope: 'document_store', mountPoint: 'mp', mountPointName: null }, 'Document store'],
    [{ scope: 'document_store', mountPoint: null, mountPointName: 'Cellar' }, 'General'],
    [{ scope: 'project' }, 'Project'],
    [{ scope: 'general' }, 'General'],
  ] as const)('labels %j', (doc, label) => {
    expect(recentScopeLabel(doc)).toBe(label)
  })
})

describe('recentActionLabel', () => {
  it('continues the open document and reopens any other', () => {
    expect(recentActionLabel({ isActive: true })).toBe('Continue editing')
    expect(recentActionLabel({ isActive: false })).toBe('Reopen')
    expect(recentActionLabel({})).toBe('Reopen')
  })
})
