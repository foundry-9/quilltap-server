/**
 * A project's own store is the one the project names (`officialMountPointId`),
 * whatever it is called. The "Project Files: " name is only the heal heuristic
 * for a project that names none — picking by it would lose the store to a
 * rename.
 *
 * @jest-environment node
 */

import { pickPrimaryProjectStore } from '@/lib/mount-index/project-store-naming'

const store = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id,
  name,
  mountType: 'database' as const,
  storeType: 'documents' as const,
  ...extra,
})

describe('pickPrimaryProjectStore', () => {
  it('picks the store the project names, even after it is renamed', () => {
    const renamedOwn = store('own', 'Novel Bible') // was "Project Files: Novel"
    const linked = store('linked', 'Project Files: Some Other Project')
    expect(pickPrimaryProjectStore([linked, renamedOwn], 'own')).toBe(renamedOwn)
  })

  it('falls back to the heal heuristic only when the project names no store', () => {
    const linked = store('linked', 'Reference Shelf')
    const own = store('own', 'Project Files: Novel')
    expect(pickPrimaryProjectStore([linked, own])).toBe(own)
    expect(pickPrimaryProjectStore([linked, own], null)).toBe(own)
    expect(pickPrimaryProjectStore([linked])).toBe(linked)
  })

  it('ignores a named store that cannot hold project files, and heals instead', () => {
    const onDisk = store('own', 'Novel Bible', { mountType: 'filesystem' })
    const fallback = store('linked', 'Reference Shelf')
    expect(pickPrimaryProjectStore([onDisk, fallback], 'own')).toBe(fallback)
  })

  it('answers null when no linked store is eligible', () => {
    expect(pickPrimaryProjectStore([], 'own')).toBeNull()
    expect(pickPrimaryProjectStore([store('vault', 'Ada Character Vault', { storeType: 'character' })], 'vault')).toBeNull()
  })
})
