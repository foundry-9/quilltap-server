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

import { getRepositories } from '@/lib/repositories/factory'
import type { ChatMetadata, FileEntry } from '@/lib/schemas/types'
import { createMockChat as createChatFixture } from '@/__tests__/unit/lib/fixtures/test-factories'

// Mock dependencies - these are already set up in jest.setup.ts
// We just need to get the mocked versions for setting return values
jest.mock('@/lib/repositories/factory')

const mockGetRepositories = jest.mocked(getRepositories)

// The cascade-delete module needs to be loaded *after* the retire mock is
// registered so the import inside it picks up the mocked chokepoint. Loading via isolateModules + require keeps it tidy.
let findExclusiveChatsForCharacter: typeof import('@/lib/cascade-delete').findExclusiveChatsForCharacter
let findExclusiveImagesForCharacter: typeof import('@/lib/cascade-delete').findExclusiveImagesForCharacter
let findExclusiveImagesForChats: typeof import('@/lib/cascade-delete').findExclusiveImagesForChats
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
    findExclusiveImagesForCharacter = mod.findExclusiveImagesForCharacter
    findExclusiveImagesForChats = mod.findExclusiveImagesForChats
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

  // Helper function to create mock file
  function createMockFile(
    id: string = 'img-1',
    linkedTo: string[] = [],
    category: 'IMAGE' | 'AVATAR' = 'IMAGE'
  ): FileEntry {
    return {
      id,
      sha256: 'abc123def456' + id.slice(-4).padStart(4, '0'),
      originalFilename: `file-${id}.jpg`,
      mimeType: 'image/jpeg',
      size: 1024,
      width: 100,
      height: 100,
      linkedTo,
      source: 'UPLOADED',
      category,
      tags: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }
  }

  // Helper function to create mock message
  function createMockMessage(id: string = 'msg-1', attachmentIds: string[] = []) {
    return {
      id,
      type: 'message',
      role: 'ASSISTANT',
      content: 'Test message',
      attachments: attachmentIds.length > 0 ? attachmentIds : undefined,
      createdAt: new Date().toISOString(),
    }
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

  describe('findExclusiveImagesForCharacter', () => {
    it('should return empty array when character not found', async () => {
      const charsRepo = {
        findByIdRaw: jest.fn().mockResolvedValue(null),
      }

      mockGetRepositories.mockReturnValue({
        characters: charsRepo as any,
      } as any)

      const result = await findExclusiveImagesForCharacter('nonexistent-char')

      expect(result).toEqual([])
      expect(charsRepo.findByIdRaw).toHaveBeenCalledWith('nonexistent-char')
    })

    it('should return empty array when character has no images', async () => {
      const character = { ...createMockCharacter('char-1'), defaultImageId: null, avatarOverrides: [] }

      const charsRepo = {
        findByIdRaw: jest.fn().mockResolvedValue(character),
        findByDefaultImageId: jest.fn().mockResolvedValue([]),
        findByAvatarOverrideImageId: jest.fn().mockResolvedValue([]),
      }

      const filesRepo = {
        findByIds: jest.fn().mockResolvedValue([]),
      }

      mockGetRepositories.mockReturnValue({
        characters: charsRepo as any,
        files: filesRepo as any,
      } as any)

      const result = await findExclusiveImagesForCharacter('char-1')

      expect(result).toEqual([])
    })

    it('should handle non-existent image files gracefully', async () => {
      const character = createMockCharacter('char-1')

      const charsRepo = {
        findByIdRaw: jest.fn().mockResolvedValue(character),
        findByDefaultImageId: jest.fn().mockResolvedValue([]),
        findByAvatarOverrideImageId: jest.fn().mockResolvedValue([]),
      }

      const personasRepo = {
        findByDefaultImageId: jest.fn().mockResolvedValue([]),
      }

      const filesRepo = {
        findById: jest.fn().mockResolvedValue(null),
        findByIds: jest.fn().mockResolvedValue([]),
      }

      const docMountFileLinksRepo = {
        findByIdWithContent: jest.fn().mockResolvedValue(null),
      }

      mockGetRepositories.mockReturnValue({
        characters: charsRepo as any,
        personas: personasRepo as any,
        files: filesRepo as any,
        docMountFileLinks: docMountFileLinksRepo as any,
      } as any)

      const result = await findExclusiveImagesForCharacter('char-1')

      expect(result).toEqual([])
    })
  })

  describe('findExclusiveImagesForCharacter with a reference that names no link (Phase 5)', () => {
    it('lists nothing for an avatar no store holds: its reference names nothing, and no row is read', async () => {
      const character = { ...createMockCharacter('char-1'), defaultImageId: 'disk-img', avatarOverrides: [] }
      const diskRow = { ...createMockFile('disk-img', ['char-1']), storageKey: 'disk-img/portrait.jpg' }
      const sharedRow = { ...createMockFile('disk-shared', ['char-1', 'chat-9']), storageKey: 'disk-shared/x.jpg' }

      mockGetRepositories.mockReturnValue({
        characters: {
          findByIdRaw: jest.fn().mockResolvedValue({ ...character, avatarOverrides: [{ chatId: 'chat-9', imageId: 'disk-shared' }] }),
          findByDefaultImageId: jest.fn().mockResolvedValue([]),
          findByAvatarOverrideImageId: jest.fn().mockResolvedValue([]),
        },
        files: {
          findById: jest.fn(async (id: string) => (id === 'disk-img' ? diskRow : id === 'disk-shared' ? sharedRow : null)),
        },
        docMountFileLinks: { findByIdWithContent: jest.fn().mockResolvedValue(null) },
        docMountBlobs: { findById: jest.fn().mockResolvedValue(null) },
      } as any)

      const result = await findExclusiveImagesForCharacter('char-1')

      // A `files.id` reference no longer resolves, so nothing is listed for deletion.
      expect(result).toEqual([])
    })
  })

  describe('findExclusiveImagesForChats', () => {
    it('should return empty array for empty chat IDs', async () => {
      const result = await findExclusiveImagesForChats([])

      expect(result).toEqual([])
    })

    it('should return empty array when chats have no messages', async () => {
      const chatsRepo = {
        getMessages: jest.fn().mockResolvedValue([]),
        findAll: jest.fn().mockResolvedValue([]),
      }

      mockGetRepositories.mockReturnValue({
        chats: chatsRepo as any,
      } as any)

      const result = await findExclusiveImagesForChats(['chat-1'])

      expect(result).toEqual([])
    })

    describe('an attachment written before 4.17, named by its alias link (#599)', () => {
      // What each picture is filed for is its link's subjects (refactor 4.17
      // Phase 8); the rows' own `linkedTo` is left empty so only subjects count.
      const LEGACY = { ...createMockFile('row-old', []), mountLinkId: null } as FileEntry
      const OTHER = { ...createMockFile('row-other', []), mountLinkId: 'link-other' } as FileEntry
      const SUBJECTS: Record<string, string[]> = {
        'link-old': ['chat-1'],
        'link-other': ['chat-1', 'chat-elsewhere'],
      }

      function install(characterRefs: { defaultImageIds?: string[] } = {}) {
        const findByIdsOrMountLinkIds = jest.fn(async (ids: readonly string[]) =>
          [LEGACY, OTHER].filter((row) => ids.includes(row.id)))
        const findByDefaultImageId = jest.fn(async (id: string) =>
          (characterRefs.defaultImageIds ?? []).includes(id) ? [createMockCharacter()] : [])
        mockGetRepositories.mockReturnValue({
          chats: {
            getMessages: jest.fn().mockResolvedValue([createMockMessage('msg-1', ['link-old', 'row-other'])]),
          },
          files: { findByIdsOrMountLinkIds },
          docMountLinkAliases: {
            findLegacyFileIdsByLinkId: jest.fn(async (linkId: string) => (linkId === 'link-old' ? ['row-old'] : [])),
            findLinkIdsByLegacyFileIds: jest.fn(async (ids: readonly string[]) =>
              new Map(ids.includes('row-old') ? [['row-old', 'link-old']] : [])),
          },
          docMountFileLinks: {
            findByIdsWithContent: jest.fn(async (ids: string[]) => ids.filter((id) => id === 'link-other').map((id) => ({ id }))),
          },
          docMountLinkMeta: {
            findSubjectsByLinkIds: jest.fn(async (ids: readonly string[]) =>
              new Map(ids.filter((id) => SUBJECTS[id]).map((id) => [id, SUBJECTS[id]]))),
          },
          characters: {
            findByDefaultImageId,
            findByAvatarOverrideImageId: jest.fn().mockResolvedValue([]),
          },
        } as any)
        return { findByDefaultImageId }
      }

      it('finds the row through the alias and lists its stored file by link, and only it', async () => {
        install()
        const result = await findExclusiveImagesForChats(['chat-1'])
        // Addressed by the link (refactor 4.17 Phase 8 part 2: the delete goes
        // through the door by link id), with the row that describes it.
        expect(result.map((f) => [f.id, f.linkId, f.file?.id])).toEqual([['link-old', 'link-old', 'row-old']])
      })

      it('keeps the row when a character holds it by the alias link', async () => {
        const { findByDefaultImageId } = install({ defaultImageIds: ['link-old'] })
        const result = await findExclusiveImagesForChats(['chat-1'])
        expect(result).toEqual([])
        expect(findByDefaultImageId).toHaveBeenCalledWith('link-old')
      })
    })
  })

  describe('findExclusiveImagesForChats with attachments that have no files row (refactor 4.17 Phase 8 part 2)', () => {
    function install(subjects: Record<string, string[]>, defaultImageIds: string[] = []) {
      mockGetRepositories.mockReturnValue({
        chats: {
          getMessages: jest.fn().mockResolvedValue([createMockMessage('msg-1', ['link-new', 'link-shared'])]),
        },
        files: { findByIdsOrMountLinkIds: jest.fn(async () => []) },
        docMountLinkAliases: {
          findLegacyFileIdsByLinkId: jest.fn(async () => []),
          findLinkIdsByLegacyFileIds: jest.fn(async () => new Map()),
        },
        docMountFileLinks: {
          findByIdsWithContent: jest.fn(async (ids: string[]) => ids.map((id) => ({ id, mountPointId: 'uploads', relativePath: `chat/${id}.webp` }))),
        },
        docMountLinkMeta: {
          findSubjectsByLinkIds: jest.fn(async (ids: readonly string[]) =>
            new Map(ids.filter((id) => subjects[id]).map((id) => [id, subjects[id]]))),
        },
        characters: {
          findByDefaultImageId: jest.fn(async (id: string) => (defaultImageIds.includes(id) ? [createMockCharacter()] : [])),
          findByAvatarOverrideImageId: jest.fn().mockResolvedValue([]),
        },
      } as any)
    }

    it('lists an attachment filed only for the chat, by its link', async () => {
      install({ 'link-new': ['chat-1'], 'link-shared': ['chat-1', 'chat-elsewhere'] })
      const result = await findExclusiveImagesForChats(['chat-1'])
      expect(result).toEqual([{ id: 'link-new', linkId: 'link-new', file: null }])
    })

    it('keeps one a character uses', async () => {
      install({ 'link-new': ['chat-1'], 'link-shared': ['chat-1'] }, ['link-new'])
      const result = await findExclusiveImagesForChats(['chat-1'])
      expect(result.map((f) => f.id)).toEqual(['link-shared'])
    })
  })

  describe('getCascadeDeletePreview', () => {
    it('should return null when character not found', async () => {
      const charsRepo = {
        findByIdRaw: jest.fn().mockResolvedValue(null),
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
        findByIdRaw: jest.fn().mockResolvedValue(character),
        findByDefaultImageId: jest.fn().mockResolvedValue([]),
        findByAvatarOverrideImageId: jest.fn().mockResolvedValue([]),
      }

      const personasRepo = {
        findByDefaultImageId: jest.fn().mockResolvedValue([]),
      }

      const memoriesRepo = {
        countByCharacterId: jest.fn().mockResolvedValue(0),
      }

      const filesRepo = {
        findById: jest.fn().mockResolvedValue(null),
        findByIds: jest.fn().mockResolvedValue([]),
      }

      const docMountFileLinksRepo = {
        findByIdWithContent: jest.fn().mockResolvedValue(null),
      }

      mockGetRepositories.mockReturnValue({
        characters: charsRepo as any,
        chats: chatsRepo as any,
        personas: personasRepo as any,
        memories: memoriesRepo as any,
        files: filesRepo as any,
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
        findByIdRaw: jest.fn().mockResolvedValue(character),
        findByDefaultImageId: jest.fn().mockResolvedValue([]),
        findByAvatarOverrideImageId: jest.fn().mockResolvedValue([]),
      }

      const personasRepo = {
        findByDefaultImageId: jest.fn().mockResolvedValue([]),
      }

      const memoriesRepo = {
        countByCharacterId: jest.fn().mockResolvedValue(25),
      }

      const filesRepo = {
        findById: jest.fn().mockResolvedValue(null),
        findByIds: jest.fn().mockResolvedValue([]),
      }

      const docMountFileLinksRepo = {
        findByIdWithContent: jest.fn().mockResolvedValue(null),
      }

      mockGetRepositories.mockReturnValue({
        characters: charsRepo as any,
        chats: chatsRepo as any,
        personas: personasRepo as any,
        memories: memoriesRepo as any,
        files: filesRepo as any,
        docMountFileLinks: docMountFileLinksRepo as any,
      } as any)

      const result = await getCascadeDeletePreview('char-1')

      expect(result?.memoryCount).toBe(25)
    })
  })

  describe('executeCascadeDelete', () => {
    it('should return failure when character not found', async () => {
      const charsRepo = {
        findByIdRaw: jest.fn().mockResolvedValue(null),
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
        findByIdRaw: jest.fn().mockResolvedValue(character),
        findByDefaultImageId: jest.fn().mockResolvedValue([]),
        findByAvatarOverrideImageId: jest.fn().mockResolvedValue([]),
        delete: jest.fn().mockResolvedValue(undefined),
      }

      const personasRepo = {
        findByDefaultImageId: jest.fn().mockResolvedValue([]),
      }

      const memoriesRepo = {
        countByCharacterId: jest.fn().mockResolvedValue(2),
        findByCharacterId: jest.fn().mockResolvedValue(memories),
      }

      const filesRepo = {
        findById: jest.fn().mockResolvedValue(null),
        findByIds: jest.fn().mockResolvedValue([]),
        delete: jest.fn().mockResolvedValue(true),
      }

      const docMountFileLinksRepo = {
        findByIdWithContent: jest.fn().mockResolvedValue(null),
      }

      mockGetRepositories.mockReturnValue({
        characters: charsRepo as any,
        chats: chatsRepo as any,
        personas: personasRepo as any,
        memories: memoriesRepo as any,
        files: filesRepo as any,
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
        findByIdRaw: jest.fn().mockResolvedValue(character),
        findByDefaultImageId: jest.fn().mockResolvedValue([]),
        findByAvatarOverrideImageId: jest.fn().mockResolvedValue([]),
        delete: jest.fn().mockResolvedValue(undefined),
      }

      const personasRepo = {
        findByDefaultImageId: jest.fn().mockResolvedValue([]),
      }

      const memoriesRepo = {
        countByCharacterId: jest.fn().mockResolvedValue(0),
        findByCharacterId: jest.fn().mockResolvedValue([]),
      }

      const filesRepo = {
        findById: jest.fn().mockResolvedValue(null),
        findByIds: jest.fn().mockResolvedValue([]),
        delete: jest.fn().mockResolvedValue(true),
      }

      const docMountFileLinksRepo = {
        findByIdWithContent: jest.fn().mockResolvedValue(null),
      }

      mockGetRepositories.mockReturnValue({
        characters: charsRepo as any,
        chats: chatsRepo as any,
        personas: personasRepo as any,
        memories: memoriesRepo as any,
        files: filesRepo as any,
        docMountFileLinks: docMountFileLinksRepo as any,
      } as any)

      await executeCascadeDelete('char-1', {
        deleteExclusiveChats: false,
        deleteExclusiveImages: false,
      })

      expect(charsRepo.delete).toHaveBeenCalledWith('char-1')
    })

    function minimalReposFor(character: unknown, wardrobeWear: unknown, order?: string[]) {
      return {
        characters: {
          findByIdRaw: jest.fn().mockResolvedValue(character),
          findByDefaultImageId: jest.fn().mockResolvedValue([]),
          findByAvatarOverrideImageId: jest.fn().mockResolvedValue([]),
          delete: jest.fn().mockImplementation(async () => {
            order?.push('delete-character')
          }),
        },
        chats: {
          findByCharacterId: jest.fn().mockResolvedValue([]),
          getMessages: jest.fn().mockResolvedValue([]),
        },
        personas: { findByDefaultImageId: jest.fn().mockResolvedValue([]) },
        memories: {
          countByCharacterId: jest.fn().mockResolvedValue(0),
          findByCharacterId: jest.fn().mockResolvedValue([]),
        },
        files: {
          findById: jest.fn().mockResolvedValue(null),
          findByIds: jest.fn().mockResolvedValue([]),
          delete: jest.fn().mockResolvedValue(true),
        },
        docMountFileLinks: { findByIdWithContent: jest.fn().mockResolvedValue(null) },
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
