/**
 * Cascade Delete Tests
 *
 * Comprehensive unit tests for cascade deletion functionality.
 * Tests the preview and execution of cascading deletes for characters,
 * including exclusive chats, images, and memories.
 */

import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals'

// cascade-delete routes memory deletion through `retireMemories`, the one
// deletion chokepoint, then drops the character's cached index. Stub both so
// the test doesn't need a real DB (the chokepoint has its own tests).
jest.mock('@/lib/memory/retire', () => ({
  __esModule: true,
  retireMemories: jest.fn(((ids: string[]) =>
    Promise.resolve({ retired: ids.length, retiredIds: ids }))),
}))

jest.mock('@/lib/memory/index-store', () => ({
  __esModule: true,
  memoryIndex: { reload: jest.fn() },
}))

// Loaded once, in `beforeAll` below: these stand in for the rule and the door in that copy.
const mockFindPictures = jest.fn<typeof import('@/lib/files/files-of-deleted-chats').findPicturesOnlyIn>(async () => [])
const mockStillOnlyIn = jest.fn<typeof import('@/lib/files/files-of-deleted-chats').picturesStillOnlyIn>(async () => ({ still: [], gone: 0 }))
const mockDeleteStoredFile = jest.fn<typeof import('@/lib/files/delete-stored-file').deleteStoredFile>()
jest.mock('@/lib/files/files-of-deleted-chats', () => ({
  ...jest.requireActual<typeof import('@/lib/files/files-of-deleted-chats')>('@/lib/files/files-of-deleted-chats'),
  findPicturesOnlyIn: (...args: Parameters<typeof mockFindPictures>) => mockFindPictures(...args),
  picturesStillOnlyIn: (...args: Parameters<typeof mockStillOnlyIn>) => mockStillOnlyIn(...args),
}))
jest.mock('@/lib/files/delete-stored-file', () => ({
  deleteStoredFile: (...args: Parameters<typeof mockDeleteStoredFile>) => mockDeleteStoredFile(...args),
}))

import { useFakeRepositories, type FakeRepositories } from '@/__tests__/helpers/fake-repositories'
import { getRepositories } from '@/lib/repositories/factory'
import type { ChatMetadata } from '@/lib/schemas/types'
import { createMockChat as createChatFixture } from '@/__tests__/unit/lib/fixtures/test-factories'

// Mock dependencies - these are already set up in jest.setup.ts
// We just need to get the mocked versions for setting return values
jest.mock('@/lib/repositories/factory')

const mockGetRepositories = jest.mocked(getRepositories)

// The cascade-delete module needs to be loaded *after* the retire mock is
// registered so the import inside it picks up the mocked chokepoint. Loading via isolateModules + require keeps it tidy.
let findExclusiveChatsForCharacter: typeof import('@/lib/cascade-delete').findExclusiveChatsForCharacter
let getCascadeDeletePreview: typeof import('@/lib/cascade-delete').getCascadeDeletePreview
let executeCascadeDelete: typeof import('@/lib/cascade-delete').executeCascadeDelete
const { retireMemories: mockRetireMemories } = jest.requireMock('@/lib/memory/retire') as {
  retireMemories: jest.Mock
}
const { memoryIndex: mockMemoryIndex } = jest.requireMock('@/lib/memory/index-store') as {
  memoryIndex: { reload: jest.Mock }
}

beforeAll(() => {
  jest.isolateModules(() => {
    const mod = require('@/lib/cascade-delete') as typeof import('@/lib/cascade-delete')
    findExclusiveChatsForCharacter = mod.findExclusiveChatsForCharacter
    getCascadeDeletePreview = mod.getCascadeDeletePreview
    executeCascadeDelete = mod.executeCascadeDelete
  })
})

describe('Cascade Delete Utilities', () => {
  let consoleErrorSpy: jest.SpiedFunction<typeof console.error>

  // Helper function to create mock character
  function createMockCharacter(id: string = 'char-1', name: string = 'Test Character') {
    return {
      id,
      name,
      userId: 'user-1',
      defaultImageId: 'img-default-1',
      avatarOverrides: [
        { mood: 'happy', imageId: 'img-avatar-happy' },
        { mood: 'sad', imageId: 'img-avatar-sad' },
      ],
      description: 'A test character',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }
  }

  /** What `findForDelete` answers for that character. */
  function rowForDelete(character: { id: string; name: string; defaultImageId: string | null; avatarOverrides: Array<{ imageId: string; chatId?: string }> }) {
    return {
      id: character.id,
      name: character.name,
      pictureIds: [character.defaultImageId, ...character.avatarOverrides.map((override) => override.imageId)].filter((id): id is string => !!id),
      picturesUnreadable: false,
      vaultMountPointId: 'mp-vault',
    }
  }

  // Helper function to create mock chat
  function createMockChat(
    id: string = 'chat-1',
    characterId: string = 'char-1',
    messageCount: number = 5
  ): ChatMetadata {
    return createChatFixture({
      id,
      title: 'Test Chat',
      participants: [
        {
          id: 'participant-1',
          type: 'CHARACTER',
          controlledBy: 'llm',
          status: 'active',
          hasHistoryAccess: false,
          characterId,
          connectionProfileId: 'profile-1',
          displayOrder: 0,
          isActive: true,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ],
      messageCount,
      tags: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    })
  }

  beforeEach(() => {
    jest.clearAllMocks()
    consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    consoleErrorSpy.mockRestore()
  })

  describe('findExclusiveChatsForCharacter', () => {
    it('should return empty array when character has no chats', async () => {
      const chatsRepo = {
        findByCharacterId: jest.fn().mockResolvedValue([]),
      }

      mockGetRepositories.mockReturnValue({
        chats: chatsRepo as any,
      } as any)

      const result = await findExclusiveChatsForCharacter('char-1')

      expect(result).toEqual([])
      expect(chatsRepo.findByCharacterId).toHaveBeenCalledWith('char-1')
    })

    it('should return exclusive chat with single character participant', async () => {
      const mockChat = createMockChat('chat-1', 'char-1', 10)

      const chatsRepo = {
        findByCharacterId: jest.fn().mockResolvedValue([mockChat]),
      }

      mockGetRepositories.mockReturnValue({
        chats: chatsRepo as any,
      } as any)

      const result = await findExclusiveChatsForCharacter('char-1')

      expect(result).toHaveLength(1)
      expect(result[0].chat.id).toBe('chat-1')
      expect(result[0].messageCount).toBe(10)
    })

    it('should exclude chats with multiple character participants', async () => {
      const mockChat: ChatMetadata = createChatFixture({
        id: 'chat-2',
        title: 'Multi-character Chat',
        participants: [
          {
            id: 'participant-1',
            type: 'CHARACTER',
            controlledBy: 'llm',
            status: 'active',
            hasHistoryAccess: false,
            characterId: 'char-1',
            connectionProfileId: 'profile-1',
            displayOrder: 0,
            isActive: true,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
          {
            id: 'participant-2',
            type: 'CHARACTER',
            controlledBy: 'llm',
            status: 'active',
            hasHistoryAccess: false,
            characterId: 'char-2',
            connectionProfileId: 'profile-2',
            displayOrder: 1,
            isActive: true,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
        ],
        messageCount: 5,
        tags: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      })

      const chatsRepo = {
        findByCharacterId: jest.fn().mockResolvedValue([mockChat]),
      }

      mockGetRepositories.mockReturnValue({
        chats: chatsRepo as any,
      } as any)

      const result = await findExclusiveChatsForCharacter('char-1')

      expect(result).toEqual([])
    })

    it('should include chats with persona participants (persona does not affect exclusivity)', async () => {
      const mockChat: ChatMetadata = createChatFixture({
        id: 'chat-3',
        title: 'Character with Persona Chat',
        participants: [
          {
            id: 'participant-1',
            type: 'CHARACTER',
            controlledBy: 'llm',
            status: 'active',
            hasHistoryAccess: false,
            characterId: 'char-1',
            connectionProfileId: 'profile-1',
            displayOrder: 0,
            isActive: true,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
          {
            id: 'participant-2',
            type: 'CHARACTER',
            status: 'active',
            hasHistoryAccess: false,
            controlledBy: 'user',
            characterId: 'partner-char-1',
            displayOrder: 1,
            isActive: true,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
        ],
        messageCount: 3,
        tags: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      })

      const chatsRepo = {
        findByCharacterId: jest.fn().mockResolvedValue([mockChat]),
      }

      mockGetRepositories.mockReturnValue({
        chats: chatsRepo as any,
      } as any)

      const result = await findExclusiveChatsForCharacter('char-1')

      expect(result).toHaveLength(1)
      expect(result[0].chat.id).toBe('chat-3')
    })

    it('should handle chats with zero message count', async () => {
      const mockChat = createMockChat('chat-1', 'char-1', 0)

      const chatsRepo = {
        findByCharacterId: jest.fn().mockResolvedValue([mockChat]),
      }

      mockGetRepositories.mockReturnValue({
        chats: chatsRepo as any,
      } as any)

      const result = await findExclusiveChatsForCharacter('char-1')

      expect(result).toHaveLength(1)
      expect(result[0].messageCount).toBe(0)
    })

    it('should return multiple exclusive chats', async () => {
      const mockChat1 = createMockChat('chat-1', 'char-1', 5)
      const mockChat2 = createMockChat('chat-2', 'char-1', 10)

      const chatsRepo = {
        findByCharacterId: jest.fn().mockResolvedValue([mockChat1, mockChat2]),
      }

      mockGetRepositories.mockReturnValue({
        chats: chatsRepo as any,
      } as any)

      const result = await findExclusiveChatsForCharacter('char-1')

      expect(result).toHaveLength(2)
      expect(result.map(c => c.chat.id)).toEqual(['chat-1', 'chat-2'])
    })
  })

  /**
   * The gate of refactor 5.1, S11.P1: the preview and the delete share one
   * function. What the rule itself says is tested on a real instance, in
   * cascade-delete-own-pictures.integration.test.ts.
   */
  describe('which images may go is asked of one rule', () => {
    const picture = (linkId: string) => ({ linkId, mountPointId: 'mp-vault', relativePath: `images/${linkId}.webp`, subjects: [] })
    let order: string[]
    let repos: FakeRepositories

    beforeEach(() => {
      order = []
      repos = useFakeRepositories({
        characters: {
          findForDelete: async () => rowForDelete(createMockCharacter('char-1')),
          delete: async () => { order.push('character'); return true },
        },
        chats: {
          findByCharacterId: async () => [createMockChat('chat-1')],
          delete: async () => { order.push('chat'); return true },
        },
        memories: { countByCharacterId: async () => 0 },
      })
      mockFindPictures.mockImplementation(async ({ chatIds }) => [picture('portrait'), ...(chatIds.length > 0 ? [picture('upload')] : [])])
      mockStillOnlyIn.mockImplementation(async (pictures) => ({ still: [...pictures], gone: 0 }))
      mockDeleteStoredFile.mockImplementation(async (linkId) => {
        order.push(linkId)
        return { status: 'deleted', linkId, mountPointId: 'mp-vault', relativePath: '', dissociated: false }
      })
    })

    it('by the preview and by the delete, and the images go last, through the door', async () => {
      const preview = await getCascadeDeletePreview('char-1')
      expect(preview?.exclusiveCharacterImages.map((image) => image.linkId)).toEqual(['portrait'])
      expect(preview?.exclusiveChatImages.map((image) => image.linkId)).toEqual(['upload'])
      expect(preview?.imagesUnchecked).toBeNull()
      const asked = mockFindPictures.mock.calls.at(-1)

      const result = await executeCascadeDelete('char-1', { deleteExclusiveChats: true, deleteExclusiveImages: true })
      expect(mockFindPictures.mock.calls.at(-1)?.[0]).toEqual(asked?.[0])
      expect(asked?.[0]).toEqual({ chatIds: ['chat-1'], characterId: 'char-1' })
      expect(order).toEqual(['chat', 'character', 'portrait', 'upload'])
      expect(result).toMatchObject({ success: true, deletedChats: 1, deletedImages: 2, keptImages: 0, imagesUnchecked: null })
      // The door is told where the picture was, and still refuses one that is named.
      expect(mockDeleteStoredFile).toHaveBeenCalledWith('portrait', { onlyAt: picture('portrait') }, repos.container)
    })

    it('and not at all when no images are asked for', async () => {
      await executeCascadeDelete('char-1', { deleteExclusiveChats: true, deleteExclusiveImages: false })
      expect(mockFindPictures).not.toHaveBeenCalled()
      expect(mockDeleteStoredFile).not.toHaveBeenCalled()
    })

    it('for the portraits alone when the chats are kept', async () => {
      await executeCascadeDelete('char-1', { deleteExclusiveChats: false, deleteExclusiveImages: true })
      expect(order).toEqual(['character', 'portrait'])
    })

    it('an image that the door no longer finds is in neither number, and one it finds elsewhere is kept', async () => {
      mockDeleteStoredFile.mockResolvedValueOnce({ status: 'not-found' })
      expect(await executeCascadeDelete('char-1', { deleteExclusiveChats: true, deleteExclusiveImages: true }))
        .toMatchObject({ success: true, deletedImages: 1, keptImages: 0 })
      mockDeleteStoredFile.mockResolvedValueOnce({ status: 'not-found', movedAway: true })
      expect(await executeCascadeDelete('char-1', { deleteExclusiveChats: true, deleteExclusiveImages: true }))
        .toMatchObject({ success: true, deletedImages: 1, keptImages: 1 })
    })
  })

  describe('getCascadeDeletePreview', () => {
    it('should return null when character not found', async () => {
      const charsRepo = {
        findForDelete: jest.fn().mockResolvedValue(null),
      }

      mockGetRepositories.mockReturnValue({
        characters: charsRepo as any,
      } as any)

      const result = await getCascadeDeletePreview('nonexistent-char')

      expect(result).toBeNull()
    })

    it('should return preview with empty collections for isolated character', async () => {
      const character = createMockCharacter('char-1')

      const chatsRepo = {
        findByCharacterId: jest.fn().mockResolvedValue([]),
        getMessages: jest.fn().mockResolvedValue([]),
      }

      const charsRepo = {
        findForDelete: jest.fn().mockResolvedValue(rowForDelete(character)),
        findPictureUsers: jest.fn().mockResolvedValue([]),
      }

      const memoriesRepo = {
        countByCharacterId: jest.fn().mockResolvedValue(0),
      }

      const docMountFileLinksRepo = {
        findByIdsWithContent: jest.fn().mockResolvedValue([]),
      }

      mockGetRepositories.mockReturnValue({
        characters: charsRepo as any,
        chats: chatsRepo as any,
        memories: memoriesRepo as any,
        docMountFileLinks: docMountFileLinksRepo as any,
      } as any)

      const result = await getCascadeDeletePreview('char-1')

      expect(result).not.toBeNull()
      expect(result?.characterId).toBe('char-1')
      expect(result?.characterName).toBe('Test Character')
      expect(result?.exclusiveChats).toEqual([])
      expect(result?.memoryCount).toBe(0)
    })

    it('should include memory count in preview', async () => {
      const character = createMockCharacter('char-1')

      const chatsRepo = {
        findByCharacterId: jest.fn().mockResolvedValue([]),
        getMessages: jest.fn().mockResolvedValue([]),
      }

      const charsRepo = {
        findForDelete: jest.fn().mockResolvedValue(rowForDelete(character)),
        findPictureUsers: jest.fn().mockResolvedValue([]),
      }

      const memoriesRepo = {
        countByCharacterId: jest.fn().mockResolvedValue(25),
      }

      const docMountFileLinksRepo = {
        findByIdsWithContent: jest.fn().mockResolvedValue([]),
      }

      mockGetRepositories.mockReturnValue({
        characters: charsRepo as any,
        chats: chatsRepo as any,
        memories: memoriesRepo as any,
        docMountFileLinks: docMountFileLinksRepo as any,
      } as any)

      const result = await getCascadeDeletePreview('char-1')

      expect(result?.memoryCount).toBe(25)
    })
  })

  describe('executeCascadeDelete', () => {
    it('should return failure when character not found', async () => {
      const charsRepo = {
        findForDelete: jest.fn().mockResolvedValue(null),
      }

      mockGetRepositories.mockReturnValue({
        characters: charsRepo as any,
      } as any)

      const result = await executeCascadeDelete('nonexistent-char', {
        deleteExclusiveChats: true,
        deleteExclusiveImages: true,
      })

      expect(result.success).toBe(false)
      expect(result.deletedChats).toBe(0)
      expect(result.deletedImages).toBe(0)
      expect(result.deletedMemories).toBe(0)
    })

    it('should delete character and memories only when deleteExclusiveChats=false', async () => {
      const character = createMockCharacter('char-1')
      const memories = [
        { id: 'mem-1', characterId: 'char-1', content: 'Memory 1' },
        { id: 'mem-2', characterId: 'char-1', content: 'Memory 2' },
      ]

      const chatsRepo = {
        findByCharacterId: jest.fn().mockResolvedValue([]),
        getMessages: jest.fn().mockResolvedValue([]),
      }

      const charsRepo = {
        findForDelete: jest.fn().mockResolvedValue(rowForDelete(character)),
        findPictureUsers: jest.fn().mockResolvedValue([]),
        delete: jest.fn().mockResolvedValue(true),
      }

      const memoriesRepo = {
        countByCharacterId: jest.fn().mockResolvedValue(2),
        findByCharacterId: jest.fn().mockResolvedValue(memories),
      }

      const docMountFileLinksRepo = {
        findByIdsWithContent: jest.fn().mockResolvedValue([]),
      }

      mockGetRepositories.mockReturnValue({
        characters: charsRepo as any,
        chats: chatsRepo as any,
        memories: memoriesRepo as any,
        docMountFileLinks: docMountFileLinksRepo as any,
      } as any)

      const result = await executeCascadeDelete('char-1', {
        deleteExclusiveChats: false,
        deleteExclusiveImages: false,
      })

      expect(result.success).toBe(true)
      expect(result.deletedChats).toBe(0)
      expect(result.deletedImages).toBe(0)
      expect(result.deletedMemories).toBe(2)
      expect(mockRetireMemories).toHaveBeenCalledWith(['mem-1', 'mem-2'], { reason: 'character-delete' })
      // The vectors lived on the retired rows: the character's cache is dropped.
      expect(mockMemoryIndex.reload).toHaveBeenCalledWith('char-1')
      expect(charsRepo.delete).toHaveBeenCalledWith('char-1')
    })

    it('should always delete character regardless of options', async () => {
      const character = createMockCharacter('char-1')

      const chatsRepo = {
        findByCharacterId: jest.fn().mockResolvedValue([]),
        getMessages: jest.fn().mockResolvedValue([]),
      }

      const charsRepo = {
        findForDelete: jest.fn().mockResolvedValue(rowForDelete(character)),
        findPictureUsers: jest.fn().mockResolvedValue([]),
        delete: jest.fn().mockResolvedValue(true),
      }

      const memoriesRepo = {
        countByCharacterId: jest.fn().mockResolvedValue(0),
        findByCharacterId: jest.fn().mockResolvedValue([]),
      }

      const docMountFileLinksRepo = {
        findByIdsWithContent: jest.fn().mockResolvedValue([]),
      }

      mockGetRepositories.mockReturnValue({
        characters: charsRepo as any,
        chats: chatsRepo as any,
        memories: memoriesRepo as any,
        docMountFileLinks: docMountFileLinksRepo as any,
      } as any)

      await executeCascadeDelete('char-1', {
        deleteExclusiveChats: false,
        deleteExclusiveImages: false,
      })

      expect(charsRepo.delete).toHaveBeenCalledWith('char-1')
    })

    function minimalReposFor(character: ReturnType<typeof createMockCharacter>, wardrobeWear: unknown, order?: string[]) {
      return {
        characters: {
          findForDelete: jest.fn().mockResolvedValue(rowForDelete(character)),
          findPictureUsers: jest.fn().mockResolvedValue([]),
          delete: jest.fn().mockImplementation(async () => {
            order?.push('delete-character')
            return true
          }),
        },
        chats: {
          findByCharacterId: jest.fn().mockResolvedValue([]),
          getMessages: jest.fn().mockResolvedValue([]),
        },
        memories: {
          countByCharacterId: jest.fn().mockResolvedValue(0),
          findByCharacterId: jest.fn().mockResolvedValue([]),
        },
        docMountFileLinks: { findByIdsWithContent: jest.fn().mockResolvedValue([]) },
        characterPluginData: { deleteByCharacterId: jest.fn().mockResolvedValue(0) },
        wardrobeWear,
        wardrobeHistory: {
          deleteByCharacter: jest.fn().mockImplementation(async () => {
            order?.push('drop-history')
          }),
        },
      }
    }

    it("folds the character's wear-ledger rows into unattributed before deleting the character", async () => {
      const order: string[] = []
      const wardrobeWear = {
        foldWearerIntoUnattributed: jest.fn().mockImplementation(async () => {
          order.push('fold')
        }),
      }
      const repos = minimalReposFor(createMockCharacter('char-1'), wardrobeWear, order)
      mockGetRepositories.mockReturnValue(repos as any)

      const result = await executeCascadeDelete('char-1', {
        deleteExclusiveChats: false,
        deleteExclusiveImages: false,
      })

      expect(result.success).toBe(true)
      expect(wardrobeWear.foldWearerIntoUnattributed).toHaveBeenCalledWith('char-1')
      expect(order).toEqual(['fold', 'drop-history', 'delete-character'])
    })

    it("drops the character's outfit history before deleting the character", async () => {
      const repos = minimalReposFor(createMockCharacter('char-1'), { foldWearerIntoUnattributed: jest.fn() })
      mockGetRepositories.mockReturnValue(repos as any)

      await executeCascadeDelete('char-1', {
        deleteExclusiveChats: false,
        deleteExclusiveImages: false,
      })

      expect(repos.wardrobeHistory.deleteByCharacter).toHaveBeenCalledWith('char-1')
    })

    it('still deletes the character when the wear-ledger fold fails', async () => {
      const wardrobeWear = {
        foldWearerIntoUnattributed: jest.fn().mockRejectedValue(new Error('ledger busy') as never),
      }
      const repos = minimalReposFor(createMockCharacter('char-1'), wardrobeWear)
      mockGetRepositories.mockReturnValue(repos as any)

      const result = await executeCascadeDelete('char-1', {
        deleteExclusiveChats: false,
        deleteExclusiveImages: false,
      })

      expect(result.success).toBe(true)
      expect(repos.characters.delete).toHaveBeenCalledWith('char-1')
    })
  })
})
