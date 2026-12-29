/**
 * Cascade delete with "delete exclusive images", for a character whose
 * portrait reference is a link: an alias's link that refactor 4.17 Phase 4
 * rewrote the reference to, or a picture stored since. From Phase 11 there is
 * no `files` row behind either, and both are judged the same way: by the
 * link's subjects and the characters that name the link. An exclusive one
 * goes by its link through the one delete door, `deleteStoredFile` (which
 * takes the link where it now is), after its owners and without `dissociate`:
 * a file that anything names by then is refused.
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

function makeRepos(otherUsers: string[] = [], subjects: string[] = ['char-1']) {
  return {
    characters: {
      findForDelete: jest.fn(async () => ({ id: 'char-1', name: 'Ottoline Vane', pictureIds: ['link-portrait'], picturesUnreadable: false })),
      findPictureUsers: jest.fn(async (ids: readonly string[]) => (ids.includes('link-portrait')
        ? ['char-1', ...otherUsers].map((characterId) => ({ linkId: 'link-portrait', characterId, name: characterId, usage: 'default' }))
        : [])),
      delete: jest.fn(async () => true),
    },
    chats: {
      findByCharacterId: jest.fn(async () => []),
      getMessages: jest.fn(async () => []),
      findAttachmentUses: jest.fn(async () => []),
      findShownPictures: jest.fn(async () => []),
    },
    projects: { readEvery: jest.fn(async () => ({ rows: [], skipped: [] })) },
    memories: { countByCharacterId: jest.fn(async () => 0), findByCharacterId: jest.fn(async () => []) },
    docMountFileLinks: {
      findByIdWithContent: jest.fn(async (id: string) => (id === 'link-portrait' ? { id, mountPointId: 'mp-vault', relativePath: 'images/portrait.webp' } : null)),
      findByIdsWithContent: jest.fn(async (ids: readonly string[]) => ids
        .filter((id) => id === 'link-portrait')
        .map((id) => ({ id, mountPointId: 'mp-vault', relativePath: 'images/portrait.webp' }))),
    },
    docMountLinkMeta: {
      findSubjectsByLinkIdsOrThrow: jest.fn(async (ids: readonly string[]) =>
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
    const repos = makeRepos(['char-2'])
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
    // By its link, where it is now; the door still refuses one that is named.
    expect(deleteStoredFile).toHaveBeenCalledTimes(1)
    expect(deleteStoredFile).toHaveBeenCalledWith('link-portrait', {}, repos)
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

describe('what else uses the portrait cannot be read (refactor 5.1, S1.P2)', () => {
  it.each([
    ['the characters', (repos: ReturnType<typeof makeRepos>) => { repos.characters.findPictureUsers.mockRejectedValue(new Error('the list of chat avatars is damaged')) }],
    ['its subjects', (repos: ReturnType<typeof makeRepos>) => { repos.docMountLinkMeta.findSubjectsByLinkIdsOrThrow.mockRejectedValue(new Error('disk I/O error')) }],
  ])('%s: the picture is kept, and the character is still deleted', async (_what, breakRead) => {
    const repos = makeRepos()
    breakRead(repos)
    jest.mocked(getRepositories).mockReturnValue(repos as never)

    await expect(findExclusiveImagesForCharacter('char-1')).rejects.toThrow()
    const result = await executeCascadeDelete('char-1', { deleteExclusiveChats: false, deleteExclusiveImages: true })

    expect(result).toMatchObject({ success: true, deletedImages: 0 })
    expect(deleteStoredFile).not.toHaveBeenCalled()
    expect(repos.characters.delete).toHaveBeenCalledWith('char-1')
  })
})
