/**
 * Two shared repository bases, exercised through their bindings with the
 * storage primitives stubbed (no database is opened):
 *
 *  - `DefaultableProfileRepository` (connection, image and embedding
 *    profiles): the one place the bindings differ is a failed finder read —
 *    image profiles rethrow, connection and embedding profiles answer null.
 *    A name is found under the name rule (trimmed, any case), and the
 *    taken-name check reads strictly whatever the binding.
 *  - `OwnerDocMountLinksRepository` (project and group store links): each
 *    binding filters on its own owner column, linking twice makes one row, and
 *    unlinking reports whether a row went.
 */

jest.mock('@/lib/logger', () => {
  const mock: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  mock.child = jest.fn(() => mock)
  return { logger: mock }
})

import { ImageProfilesRepository } from '@/lib/database/repositories/image-profiles.repository'
import { ConnectionProfilesRepository } from '@/lib/database/repositories/connection-profiles.repository'
import { EmbeddingProfilesRepository } from '@/lib/database/repositories/embedding-profiles.repository'
import { ProjectDocMountLinksRepository } from '@/lib/database/repositories/project-doc-mount-links.repository'
import { GroupDocMountLinksRepository } from '@/lib/database/repositories/group-doc-mount-links.repository'
import { logger } from '@/lib/logger'
import { databaseUnavailableError, sqliteError } from '../../../../helpers/sqlite-fault'

type Stubbed = Record<string, jest.Mock>

/** Replace a repository's storage primitives with mocks. */
function stub<T extends object>(repo: T, names: string[]): Stubbed {
  const mocks: Stubbed = {}
  for (const name of names) {
    mocks[name] = jest.fn()
    ;(repo as Record<string, unknown>)[name] = mocks[name]
  }
  return mocks
}

const PRIMITIVES = ['findOneByFilter', 'findOneByFilterOrThrow', 'findByFilter', 'findByFilterOrThrow', '_create', '_update', '_delete', 'updateMany', 'deleteMany']

describe('DefaultableProfileRepository', () => {
  beforeEach(() => jest.clearAllMocks())

  // The finders each binding reads through: image profiles rethrow a failed
  // read, so they read strictly; connection and embedding profiles answer
  // null (#413).
  const finderBindings = [
    ['image profile', () => new ImageProfilesRepository(), 'findOneByFilterOrThrow', 'findByFilterOrThrow'],
    ['embedding profile', () => new EmbeddingProfilesRepository(), 'findOneByFilter', 'findByFilter'],
    ['connection profile', () => new ConnectionProfilesRepository(), 'findOneByFilter', 'findByFilter'],
  ] as const

  describe.each(finderBindings)('%s binding: the name rule and the default', (_noun, make, finder, listFinder) => {
    it('finds by name under the name rule, and by default', async () => {
      const repo = make()
      const db = stub(repo, PRIMITIVES)
      db[listFinder].mockResolvedValue([{ id: 'p0', name: 'Other' }, { id: 'p1', name: '  mine ' }])
      db[finder].mockResolvedValue({ id: 'p1' })

      expect(await repo.findByName('Mine')).toEqual({ id: 'p1', name: '  mine ' })
      expect(db[listFinder]).toHaveBeenLastCalledWith({})

      expect(await repo.findDefault()).toEqual({ id: 'p1' })
      expect(db[finder]).toHaveBeenLastCalledWith({ isDefault: true })
    })

    it('answers null when nothing matches', async () => {
      const repo = make()
      const db = stub(repo, PRIMITIVES)
      db[listFinder].mockResolvedValue([{ id: 'p0', name: 'Other' }])
      db[finder].mockResolvedValue(undefined)
      expect(await repo.findByName('Nobody')).toBeNull()
      expect(await repo.findDefault()).toBeNull()
    })

    it('tells a taken name, ignoring case and spaces, and lets a profile keep its own', async () => {
      const repo = make()
      const db = stub(repo, PRIMITIVES)
      db.findByFilterOrThrow.mockResolvedValue([{ id: 'p1', name: 'Flux' }])
      expect(await repo.isNameTaken(' FLUX ')).toBe(true)
      expect(await repo.isNameTaken('flux', 'p1')).toBe(false)
      expect(await repo.isNameTaken('Daguerre')).toBe(false)
      // Strict whatever the binding: a failed read is not "free".
      db.findByFilterOrThrow.mockRejectedValue(new Error('disk'))
      await expect(repo.isNameTaken('Flux')).rejects.toThrow('disk')
    })
  })

  describe.each([
    ['image profile', () => new ImageProfilesRepository()],
    ['embedding profile', () => new EmbeddingProfilesRepository()],
  ] as const)('%s binding', (noun, make) => {

    it('passes a patch to _update whole, through the base update', async () => {
      const repo = make()
      const db = stub(repo, PRIMITIVES)
      db._update.mockResolvedValue({ id: 'p1' })
      const patch = { id: 'other', createdAt: 'then', name: 'Renamed' }
      expect(await repo.update('p1', patch)).toEqual({ id: 'p1' })
      expect(db._update).toHaveBeenCalledWith('p1', patch)
      // No wrapper of its own any more, so no second log line for the kind:
      // the base notes the update once, at debug.
      expect(logger.info).not.toHaveBeenCalled()
      expect(logger.debug).toHaveBeenCalledWith('Entity updated', { collection: noun.replace(' ', '_') + 's', id: 'p1' })
    })

    it('creates through the base create', async () => {
      const repo = make()
      const db = stub(repo, PRIMITIVES)
      db._create.mockResolvedValue({ id: 'p2' })
      const data = { name: 'New', provider: 'OPENAI', isDefault: false, tags: [] }
      expect(await repo.create(data as never, { id: 'p2' })).toEqual({ id: 'p2' })
      expect(db._create).toHaveBeenCalledWith(data, { id: 'p2' })
    })

    it('reports a delete that removed nothing without a success line', async () => {
      const repo = make()
      stub(repo, PRIMITIVES)._delete.mockResolvedValue(false)
      expect(await repo.delete('gone')).toBe(false)
      expect(logger.info).not.toHaveBeenCalled()
    })
  })

  it('image profile finders rethrow a failed read', async () => {
    const repo = new ImageProfilesRepository()
    const db = stub(repo, PRIMITIVES)
    db.findOneByFilterOrThrow.mockRejectedValue(new Error('disk'))
    db.findByFilterOrThrow.mockRejectedValue(new Error('disk'))
    await expect(repo.findByName('Mine')).rejects.toThrow()
    await expect(repo.findDefault()).rejects.toThrow()
  })

  it('embedding profile finders answer null on a failed read', async () => {
    const repo = new EmbeddingProfilesRepository()
    const db = stub(repo, PRIMITIVES)
    db.findOneByFilter.mockRejectedValue(sqliteError('SQLITE_IOERR'))
    // The list finder's own fallback turns a failed read into [].
    db.findByFilter.mockResolvedValue([])
    expect(await repo.findByName('Mine')).toBeNull()
    expect(await repo.findDefault()).toBeNull()
    expect(await repo.findInstanceDefault()).toBeNull()
  })
})

describe('OwnerDocMountLinksRepository', () => {
  beforeEach(() => jest.clearAllMocks())

  const bindings = [
    ['projectId', () => new ProjectDocMountLinksRepository(), (r: any, id: string) => r.findByProjectId(id)],
    ['groupId', () => new GroupDocMountLinksRepository(), (r: any, id: string) => r.findByGroupId(id)],
  ] as const

  describe.each(bindings)('%s binding', (ownerKey, make, findByOwner) => {
    it('finds an owner\'s links on its own column', async () => {
      const repo = make()
      const db = stub(repo, PRIMITIVES)
      db.findByFilter.mockResolvedValue([{ id: 'l1' }])
      expect(await findByOwner(repo, 'o1')).toEqual([{ id: 'l1' }])
      expect(db.findByFilter).toHaveBeenCalledWith({ [ownerKey]: 'o1' })
    })

    it('finds a store\'s links, and answers an empty list when the read fails', async () => {
      const repo = make()
      const db = stub(repo, PRIMITIVES)
      db.findByFilter.mockResolvedValueOnce([{ id: 'l1' }])
      expect(await repo.findByMountPointId('m1')).toEqual([{ id: 'l1' }])
      expect(db.findByFilter).toHaveBeenCalledWith({ mountPointId: 'm1' })

      db.findByFilter.mockRejectedValue(databaseUnavailableError())
      expect(await repo.findByMountPointId('m1')).toEqual([])
      expect(await findByOwner(repo, 'o1')).toEqual([])
    })

    it('links once: an existing link is returned and nothing is created', async () => {
      const repo = make()
      const db = stub(repo, PRIMITIVES)
      db.findOneByFilterOrThrow.mockResolvedValueOnce(null)
      db._create.mockResolvedValue({ id: 'new' })

      expect(await repo.link('o1', 'm1')).toEqual({ id: 'new' })
      expect(db.findOneByFilterOrThrow).toHaveBeenCalledWith({ [ownerKey]: 'o1', mountPointId: 'm1' })
      expect(db._create.mock.calls[0][0]).toEqual({ [ownerKey]: 'o1', mountPointId: 'm1' })

      db.findOneByFilterOrThrow.mockResolvedValueOnce({ id: 'new' })
      expect(await repo.link('o1', 'm1')).toEqual({ id: 'new' })
      expect(db._create).toHaveBeenCalledTimes(1)
    })

    it('unlink says whether a row went', async () => {
      const repo = make()
      const db = stub(repo, PRIMITIVES)
      db.deleteMany.mockResolvedValueOnce(1).mockResolvedValueOnce(0)
      expect(await repo.unlink('o1', 'm1')).toBe(true)
      expect(await repo.unlink('o1', 'm1')).toBe(false)
      expect(db.deleteMany).toHaveBeenCalledWith({ [ownerKey]: 'o1', mountPointId: 'm1' })
    })
  })

  it.each([
    ['project', (id: string, repo: ProjectDocMountLinksRepository | GroupDocMountLinksRepository) => (repo as ProjectDocMountLinksRepository).deleteByProjectId(id), () => new ProjectDocMountLinksRepository()],
    ['group', (id: string, repo: ProjectDocMountLinksRepository | GroupDocMountLinksRepository) => (repo as GroupDocMountLinksRepository).deleteByGroupId(id), () => new GroupDocMountLinksRepository()],
  ] as const)('the links of a %s are deleted by its id, and a failed write throws', async (kind, remove, make) => {
    const repo = make()
    const db = stub(repo, PRIMITIVES)
    db.deleteMany.mockResolvedValueOnce(3)
    expect(await remove('o1', repo)).toBe(3)
    expect(db.deleteMany).toHaveBeenLastCalledWith({ [`${kind}Id`]: 'o1' })

    db.deleteMany.mockRejectedValue(databaseUnavailableError())
    await expect(remove('o1', repo)).rejects.toThrow()
  })
})
