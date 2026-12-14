/**
 * Cascade delete with "delete exclusive images", for a character whose
 * portrait reference is a link: an alias's link that refactor 4.17 Phase 4
 * rewrote the reference to, or a picture stored since. From Phase 11 there is
 * no `files` row behind either, and both are judged the same way: by the
 * link's subjects and the characters that name the link. An exclusive one
 * goes by its link through the one delete door, `deleteStoredFile` (which
 * takes the link where it now is), with `dissociate`: the cascade's preview
 * was the confirmation.
 */

jest.mock('@/lib/memory/retire', () => ({
  __esModule: true,
  retireMemories: jest.fn(async () => ({ retired: 0, retiredIds: [] })),
}))
jest.mock('@/lib/memory/index-store', () => ({ __esModule: true, memoryIndex: { reload: jest.fn() } }))
jest.mock('@/lib/photos/character-gallery-service', () => ({ removeFromCharacterGallery: jest.fn(async () => ({ deleted: true })) }))
jest.mock('@/lib/repositories/factory')
jest.mock('@/lib/files/delete-stored-file', () => ({
  deleteStoredFile: jest.fn(async (linkId: string) => ({ status: 'deleted', linkId, mountPointId: 'mp-vault', relativePath: 'images/portrait.webp', dissociated: true })),
}))

import { getRepositories } from '@/lib/repositories/factory'
import { removeFromCharacterGallery } from '@/lib/photos/character-gallery-service'
import { executeCascadeDelete, findExclusiveImagesForCharacter } from '@/lib/cascade-delete'
import { deleteStoredFile } from '@/lib/files/delete-stored-file'

function makeRepos(otherUsers: unknown[] = [], subjects: string[] = ['char-1']) {
  return {
    characters: {
      findByIdRaw: jest.fn(async () => ({ id: 'char-1', name: 'Ottoline Vane', defaultImageId: 'link-portrait', avatarOverrides: [] })),
      findByDefaultImageId: jest.fn(async (id: string) => (id === 'link-portrait' ? [{ id: 'char-1' }, ...otherUsers] : [])),
      findByAvatarOverrideImageId: jest.fn(async () => []),
      delete: jest.fn(async () => undefined),
    },
    chats: { findByCharacterId: jest.fn(async () => []), getMessages: jest.fn(async () => []) },
    memories: { countByCharacterId: jest.fn(async () => 0), findByCharacterId: jest.fn(async () => []) },
    docMountFileLinks: {
      findByIdWithContent: jest.fn(async (id: string) => (id === 'link-portrait' ? { id, mountPointId: 'mp-vault', relativePath: 'images/portrait.webp' } : null)),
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

describe('a portrait named by its link', () => {
  it('filed for a chat as well: kept, and nothing is deleted', async () => {
    const repos = makeRepos([], ['char-1', 'chat-9'])
    jest.mocked(getRepositories).mockReturnValue(repos as never)

    expect(await findExclusiveImagesForCharacter('char-1')).toEqual([])
    const result = await executeCascadeDelete('char-1', { deleteExclusiveChats: false, deleteExclusiveImages: true })

    expect(result.deletedImages).toBe(0)
    expect(removeFromCharacterGallery).not.toHaveBeenCalled()
    expect(deleteStoredFile).not.toHaveBeenCalled()
  })

  it('shared with another character: kept', async () => {
    const repos = makeRepos([{ id: 'char-2' }])
    jest.mocked(getRepositories).mockReturnValue(repos as never)

    expect(await findExclusiveImagesForCharacter('char-1')).toEqual([])
    await executeCascadeDelete('char-1', { deleteExclusiveChats: false, deleteExclusiveImages: true })
    expect(removeFromCharacterGallery).not.toHaveBeenCalled()
    expect(deleteStoredFile).not.toHaveBeenCalled()
  })

  it('exclusive: judged by its link\'s subjects and deleted by its link through the door', async () => {
    const repos = makeRepos()
    jest.mocked(getRepositories).mockReturnValue(repos as never)

    const found = await findExclusiveImagesForCharacter('char-1')
    expect(found).toEqual([{ id: 'link-portrait', linkId: 'link-portrait', characterId: 'char-1' }])

    const result = await executeCascadeDelete('char-1', { deleteExclusiveChats: false, deleteExclusiveImages: true })

    expect(result.deletedImages).toBe(1)
    // By its link, where it is now, and out of what names it first.
    expect(deleteStoredFile).toHaveBeenCalledTimes(1)
    expect(deleteStoredFile).toHaveBeenCalledWith('link-portrait', { dissociate: true }, repos)
    expect(removeFromCharacterGallery).not.toHaveBeenCalled()
  })

  it('a link the door no longer finds is not counted as deleted', async () => {
    const repos = makeRepos()
    jest.mocked(getRepositories).mockReturnValue(repos as never)
    jest.mocked(deleteStoredFile).mockResolvedValueOnce({ status: 'not-found' })

    const result = await executeCascadeDelete('char-1', { deleteExclusiveChats: false, deleteExclusiveImages: true })

    expect(result.deletedImages).toBe(0)
    expect(deleteStoredFile).toHaveBeenCalledTimes(1)
  })
})
