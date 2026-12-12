/**
 * Cascade delete with "delete exclusive images", for a character whose
 * portrait reference is an alias's link (refactor 4.17 Phase 5).
 *
 * Most pictures made before 4.17 have a `files` row that records no link;
 * Phase 4 rewrote the character's `defaultImageId` to the link its alias
 * names. The exclusivity check must still find that row (through the alias),
 * so a shared picture is kept, and an exclusive one goes as a row: its bytes
 * through the storage door (`fileStorageManager.deleteFile` →
 * `deleteMountBlob`, which takes the row's alias link) and its `files` row,
 * never as a bare vault link.
 */



jest.mock('@/lib/memory/retire', () => ({
  __esModule: true,
  retireMemories: jest.fn(async () => ({ retired: 0, retiredIds: [] })),
}))
jest.mock('@/lib/memory/index-store', () => ({ __esModule: true, memoryIndex: { reload: jest.fn() } }))
jest.mock('@/lib/photos/character-gallery-service', () => ({ removeFromCharacterGallery: jest.fn(async () => ({ deleted: true })) }))
jest.mock('@/lib/repositories/factory')

import { getRepositories } from '@/lib/repositories/factory'
import { fileStorageManager } from '@/lib/file-storage/manager'
import { removeFromCharacterGallery } from '@/lib/photos/character-gallery-service'
import { executeCascadeDelete, findExclusiveImagesForCharacter } from '@/lib/cascade-delete'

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

function makeRepos(row: typeof ROW, otherUsers: unknown[] = [], subjects: string[] = ['char-1']) {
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
      findById: jest.fn(async (id: string) => (id === row.id ? row : null)),
      findByIdOrMountLinkId: jest.fn(async (id: string) => (id === row.id ? row : null)),
      findByIds: jest.fn(async () => []),
      delete: jest.fn(async () => true),
    },
    docMountFileLinks: {
      findByIdWithContent: jest.fn(async (id: string) => (id === 'link-portrait' ? { id, mountPointId: 'mp-vault', relativePath: 'images/portrait.webp' } : null)),
    },
    docMountLinkAliases: {
      findLegacyFileIdsByLinkId: jest.fn(async (linkId: string) => (linkId === 'link-portrait' ? [row.id] : [])),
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
    expect(fileStorageManager.deleteFile).not.toHaveBeenCalled()
    expect(repos.files.delete).not.toHaveBeenCalled()
  })

  it('shared with another character: kept', async () => {
    const repos = makeRepos(ROW, [{ id: 'char-2' }])
    jest.mocked(getRepositories).mockReturnValue(repos as never)

    expect(await findExclusiveImagesForCharacter('char-1')).toEqual([])
    await executeCascadeDelete('char-1', { deleteExclusiveChats: false, deleteExclusiveImages: true })
    expect(removeFromCharacterGallery).not.toHaveBeenCalled()
    expect(repos.files.delete).not.toHaveBeenCalled()
  })

  it('exclusive: its row goes, with its bytes through the storage door, and no bare link delete', async () => {
    const repos = makeRepos(ROW)
    jest.mocked(getRepositories).mockReturnValue(repos as never)

    const found = await findExclusiveImagesForCharacter('char-1')
    expect(found).toEqual([{ id: 'link-portrait', linkId: 'link-portrait', characterId: 'char-1', file: ROW }])

    const result = await executeCascadeDelete('char-1', { deleteExclusiveChats: false, deleteExclusiveImages: true })

    expect(result.deletedImages).toBe(1)
    expect(fileStorageManager.deleteFile).toHaveBeenCalledTimes(1)
    expect(fileStorageManager.deleteFile).toHaveBeenCalledWith(ROW)
    expect(repos.files.delete).toHaveBeenCalledTimes(1)
    expect(repos.files.delete).toHaveBeenCalledWith('row-portrait')
    expect(removeFromCharacterGallery).not.toHaveBeenCalled()
  })
})
