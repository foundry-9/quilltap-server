/**
 * Cascade delete with "delete exclusive images", for a character whose
 * portrait reference is an alias's link (refactor 4.17 Phase 5), and for one
 * whose portrait has no `files` row at all (stored after refactor 4.17
 * Phase 8 part 2).
 *
 * Most pictures made before 4.17 have a `files` row that records no link;
 * Phase 4 rewrote the character's `defaultImageId` to the link its alias
 * names. The exclusivity check still finds that row (through the alias), so a
 * shared picture is kept. An exclusive one goes by its link through the one
 * delete door, `deleteStoredFile` (which takes the link where it now is, and
 * the rows that describe it), with `dissociate`: the cascade's preview was
 * the confirmation. A picture with no row is judged the same way.
 */



jest.mock('@/lib/memory/retire', () => ({
  __esModule: true,
  retireMemories: jest.fn(async () => ({ retired: 0, retiredIds: [] })),
}))
jest.mock('@/lib/memory/index-store', () => ({ __esModule: true, memoryIndex: { reload: jest.fn() } }))
jest.mock('@/lib/photos/character-gallery-service', () => ({ removeFromCharacterGallery: jest.fn(async () => ({ deleted: true })) }))
jest.mock('@/lib/repositories/factory')
jest.mock('@/lib/files/delete-stored-file', () => ({
  deleteStoredFile: jest.fn(async (linkId: string) => ({ status: 'deleted', linkId, mountPointId: 'mp-vault', relativePath: 'images/portrait.webp', rowsDeleted: 1, dissociated: true })),
}))

import { getRepositories } from '@/lib/repositories/factory'
import { fileStorageManager } from '@/lib/file-storage/manager'
import { removeFromCharacterGallery } from '@/lib/photos/character-gallery-service'
import { executeCascadeDelete, findExclusiveImagesForCharacter } from '@/lib/cascade-delete'
import { deleteStoredFile } from '@/lib/files/delete-stored-file'

const ROW = {
  id: 'row-portrait',
  mountLinkId: null,
  storageKey: 'mount-blob:mp-vault:blob-1',
  originalFilename: 'portrait.webp',
  mimeType: 'image/webp',
  category: 'IMAGE',
  // What the picture is filed for lives on its link (subjects, refactor 4.17
  // Phase 8), not here.
  linkedTo: [] as string[],
  tags: [],
}

function makeRepos(row: typeof ROW | null, otherUsers: unknown[] = [], subjects: string[] = ['char-1']) {
  return {
    characters: {
      findByIdRaw: jest.fn(async () => ({ id: 'char-1', name: 'Ottoline Vane', defaultImageId: 'link-portrait', avatarOverrides: [] })),
      findByDefaultImageId: jest.fn(async (id: string) => (id === 'link-portrait' ? [{ id: 'char-1' }, ...otherUsers] : [])),
      findByAvatarOverrideImageId: jest.fn(async () => []),
      delete: jest.fn(async () => undefined),
    },
    chats: { findByCharacterId: jest.fn(async () => []), getMessages: jest.fn(async () => []) },
    memories: { countByCharacterId: jest.fn(async () => 0), findByCharacterId: jest.fn(async () => []) },
    files: {
      // The row records no link: found by its id only.
      findById: jest.fn(async (id: string) => (row && id === row.id ? row : null)),
      findByIdOrMountLinkId: jest.fn(async (id: string) => (row && id === row.id ? row : null)),
      findByIds: jest.fn(async () => []),
      delete: jest.fn(async () => true),
    },
    docMountFileLinks: {
      findByIdWithContent: jest.fn(async (id: string) => (id === 'link-portrait' ? { id, mountPointId: 'mp-vault', relativePath: 'images/portrait.webp' } : null)),
    },
    docMountLinkAliases: {
      findLegacyFileIdsByLinkId: jest.fn(async (linkId: string) => (row && linkId === 'link-portrait' ? [row.id] : [])),
    },
    docMountLinkMeta: {
      findSubjectsByLinkIds: jest.fn(async (ids: readonly string[]) =>
        new Map(ids.includes('link-portrait') ? [['link-portrait', subjects]] : [])),
    },
    characterPluginData: { deleteByCharacterId: jest.fn(async () => 0) },
    wardrobeWear: { foldWearerIntoUnattributed: jest.fn(async () => undefined) },
    wardrobeHistory: { deleteByCharacter: jest.fn(async () => undefined) },
  }
}

beforeEach(() => {
  jest.clearAllMocks()
})

describe('an alias-only portrait', () => {
  it('shared with a chat: kept, and nothing is deleted', async () => {
    const repos = makeRepos(ROW, [], ['char-1', 'chat-9'])
    jest.mocked(getRepositories).mockReturnValue(repos as never)

    expect(await findExclusiveImagesForCharacter('char-1')).toEqual([])
    const result = await executeCascadeDelete('char-1', { deleteExclusiveChats: false, deleteExclusiveImages: true })

    expect(result.deletedImages).toBe(0)
    expect(removeFromCharacterGallery).not.toHaveBeenCalled()
    expect(deleteStoredFile).not.toHaveBeenCalled()
    expect(fileStorageManager.deleteFile).not.toHaveBeenCalled()
    expect(repos.files.delete).not.toHaveBeenCalled()
  })

  it('shared with another character: kept', async () => {
    const repos = makeRepos(ROW, [{ id: 'char-2' }])
    jest.mocked(getRepositories).mockReturnValue(repos as never)

    expect(await findExclusiveImagesForCharacter('char-1')).toEqual([])
    await executeCascadeDelete('char-1', { deleteExclusiveChats: false, deleteExclusiveImages: true })
    expect(removeFromCharacterGallery).not.toHaveBeenCalled()
    expect(deleteStoredFile).not.toHaveBeenCalled()
    expect(repos.files.delete).not.toHaveBeenCalled()
  })

  it('exclusive: deleted by its link through the door, which takes the row with it', async () => {
    const repos = makeRepos(ROW)
    jest.mocked(getRepositories).mockReturnValue(repos as never)

    const found = await findExclusiveImagesForCharacter('char-1')
    expect(found).toEqual([{ id: 'link-portrait', linkId: 'link-portrait', characterId: 'char-1', file: ROW }])

    const result = await executeCascadeDelete('char-1', { deleteExclusiveChats: false, deleteExclusiveImages: true })

    expect(result.deletedImages).toBe(1)
    // By its link, where it is now (never the row's `mount-blob:` key), and
    // out of what names it first.
    expect(deleteStoredFile).toHaveBeenCalledTimes(1)
    expect(deleteStoredFile).toHaveBeenCalledWith('link-portrait', { dissociate: true }, repos)
    expect(fileStorageManager.deleteFile).not.toHaveBeenCalled()
    expect(repos.files.delete).not.toHaveBeenCalled()
    expect(removeFromCharacterGallery).not.toHaveBeenCalled()
  })
})

describe('a portrait with no files row (stored after refactor 4.17 Phase 8 part 2)', () => {
  it('exclusive: judged by its link\'s subjects and deleted through the door', async () => {
    const repos = makeRepos(null)
    jest.mocked(getRepositories).mockReturnValue(repos as never)

    expect(await findExclusiveImagesForCharacter('char-1')).toEqual([
      { id: 'link-portrait', linkId: 'link-portrait', characterId: 'char-1', file: null },
    ])
    const result = await executeCascadeDelete('char-1', { deleteExclusiveChats: false, deleteExclusiveImages: true })

    expect(result.deletedImages).toBe(1)
    expect(deleteStoredFile).toHaveBeenCalledWith('link-portrait', { dissociate: true }, repos)
    expect(repos.files.delete).not.toHaveBeenCalled()
  })

  it('shared with another character: kept, though no row describes it', async () => {
    const repos = makeRepos(null, [{ id: 'char-2' }])
    jest.mocked(getRepositories).mockReturnValue(repos as never)

    expect(await findExclusiveImagesForCharacter('char-1')).toEqual([])
    await executeCascadeDelete('char-1', { deleteExclusiveChats: false, deleteExclusiveImages: true })
    expect(deleteStoredFile).not.toHaveBeenCalled()
  })

  it('filed for a chat as well: kept', async () => {
    const repos = makeRepos(null, [], ['char-1', 'chat-9'])
    jest.mocked(getRepositories).mockReturnValue(repos as never)

    expect(await findExclusiveImagesForCharacter('char-1')).toEqual([])
  })
})
