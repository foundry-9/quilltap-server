import { previewDeleteAllUserData } from '@/lib/backup/restore-service'
import { getRepositories } from '@/lib/repositories/factory'
import { plainRepositoryMocks } from '../../../helpers/plain-repository-mocks'

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}))

jest.mock('@/lib/file-storage/manager', () => ({
  fileStorageManager: {
    listUserFiles: jest.fn(),
  },
}))

// Stored files are the document-store links with meta (refactor 4.17 Phase
// 11: no `files` rows, so no backup rows either); archive bundles are on disk.
const mockStoredFiles = { n: 0 }
jest.mock('@/lib/database/backends/sqlite/mount-index-client', () => ({
  getRawMountIndexDatabase: () => ({ prepare: () => ({ get: () => ({ n: mockStoredFiles.n }), run: () => ({ changes: 0 }) }) }),
  isMountIndexDegraded: () => false,
}))
jest.mock('@/lib/characters/archive-bundles', () => ({
  listArchiveBundles: jest.fn(async () => []),
  deleteArchiveBundle: jest.fn(),
}))

const mockedGetRepositories = getRepositories as jest.MockedFunction<typeof getRepositories>

/** The raw readers owned-row enumeration uses; every row here hydrates. */
function withRawReaders(globalRepos: Record<string, unknown>) {
  const none = { findAllRaw: jest.fn().mockResolvedValue([]) }
  return { characters: none, projects: none, groups: none, ...globalRepos }
}

describe('backup restore service - delete preview', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockStoredFiles.n = 0
  })

  it('includes template counts when previewing delete all data', async () => {
    const now = new Date().toISOString()
    const characters = [{ id: 'char-1' }, { id: 'char-2' }]
    const userRepos = {
      characters: { findAll: jest.fn().mockResolvedValue(characters) },
      chats: { findAll: jest.fn().mockResolvedValue([{ id: 'chat-1' }]) },
      tags: { findAll: jest.fn().mockResolvedValue([{ id: 'tag-1' }]) },
      connections: {
        findAll: jest.fn().mockResolvedValue([{ id: 'conn-1' }]),
        getApiKeys: jest.fn().mockResolvedValue([{ id: 'api-1' }, { id: 'api-2' }]),
      },
      imageProfiles: { findAll: jest.fn().mockResolvedValue([{ id: 'image-1' }]) },
      embeddingProfiles: { findAll: jest.fn().mockResolvedValue([{ id: 'embed-1' }]) },
      memories: {
        findByCharacterId: jest.fn().mockImplementation((characterId: string) => {
          if (characterId === 'char-1') {
            return Promise.resolve([{ id: 'mem-1' }, { id: 'mem-2' }])
          }
          return Promise.resolve([{ id: 'mem-3' }])
        }),
      },
      projects: { findAll: jest.fn().mockResolvedValue([{ id: 'project-1' }]) },
    }

    const globalRepos = {
      promptTemplates: {
        findUserCreated: jest.fn().mockResolvedValue([{ id: 'prompt-1', createdAt: now, updatedAt: now }]),
      },
      roleplayTemplates: {
        findUserCreated: jest.fn().mockResolvedValue([
          { id: 'rp-1', createdAt: now, updatedAt: now },
          { id: 'rp-2', createdAt: now, updatedAt: now },
        ]),
      },
    }
    mockedGetRepositories.mockReturnValue(plainRepositoryMocks(withRawReaders(globalRepos), userRepos) as any)
    mockStoredFiles.n = 2

    const summary = await previewDeleteAllUserData()

    expect(summary.characters).toBe(2)
    expect(summary.chats).toBe(1)
    expect(summary.files).toBe(2)  // links with meta
    expect(summary.memories).toBe(3) // 2 for char-1, 1 for char-2
    expect(summary.apiKeys).toBe(2)
    // Nothing on the instance is a backup row any more.
    expect(summary).not.toHaveProperty('backups')
    expect(summary.archiveBundles).toBe(0)
    expect(summary.profiles).toEqual({ connection: 1, image: 1, embedding: 1 })
    expect(summary.templates).toEqual({ prompt: 1, roleplay: 2 })
  })

  it('handles zero characters (no memories to count)', async () => {
    const userRepos = {
      characters: { findAll: jest.fn().mockResolvedValue([]) },
      chats: { findAll: jest.fn().mockResolvedValue([]) },
      tags: { findAll: jest.fn().mockResolvedValue([]) },
      connections: {
        findAll: jest.fn().mockResolvedValue([]),
        getApiKeys: jest.fn().mockResolvedValue([]),
      },
      imageProfiles: { findAll: jest.fn().mockResolvedValue([]) },
      embeddingProfiles: { findAll: jest.fn().mockResolvedValue([]) },
      memories: { findByCharacterId: jest.fn() },
      projects: { findAll: jest.fn().mockResolvedValue([]) },
    }

    const globalRepos = {
      promptTemplates: { findUserCreated: jest.fn().mockResolvedValue([]) },
      roleplayTemplates: { findUserCreated: jest.fn().mockResolvedValue([]) },
    }
    mockedGetRepositories.mockReturnValue(plainRepositoryMocks(withRawReaders(globalRepos), userRepos) as any)

    const summary = await previewDeleteAllUserData()
    expect(summary.characters).toBe(0)
    expect(summary.chats).toBe(0)
    expect(summary.memories).toBe(0)
    expect(summary.files).toBe(0)
    expect(summary.apiKeys).toBe(0)
    // memories.findByCharacterId should NOT be called when there are no characters
    expect(userRepos.memories.findByCharacterId).not.toHaveBeenCalled()
  })

  it('counts memories across multiple characters correctly', async () => {
    const characters = [{ id: 'c1' }, { id: 'c2' }, { id: 'c3' }]
    const userRepos = {
      characters: { findAll: jest.fn().mockResolvedValue(characters) },
      chats: { findAll: jest.fn().mockResolvedValue([]) },
      tags: { findAll: jest.fn().mockResolvedValue([]) },
      connections: { findAll: jest.fn().mockResolvedValue([]), getApiKeys: jest.fn().mockResolvedValue([]) },
      imageProfiles: { findAll: jest.fn().mockResolvedValue([]) },
      embeddingProfiles: { findAll: jest.fn().mockResolvedValue([]) },
      memories: {
        findByCharacterId: jest.fn()
          .mockResolvedValueOnce([{ id: 'm1' }, { id: 'm2' }])
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([{ id: 'm3' }, { id: 'm4' }, { id: 'm5' }]),
      },
      projects: { findAll: jest.fn().mockResolvedValue([]) },
    }
    const globalRepos = {
      promptTemplates: { findUserCreated: jest.fn().mockResolvedValue([]) },
      roleplayTemplates: { findUserCreated: jest.fn().mockResolvedValue([]) },
    }
    mockedGetRepositories.mockReturnValue(plainRepositoryMocks(withRawReaders(globalRepos), userRepos) as any)

    const summary = await previewDeleteAllUserData()
    expect(summary.memories).toBe(5) // 2 + 0 + 3
  })

  it('counts all API keys from connections', async () => {
    const userRepos = {
      characters: { findAll: jest.fn().mockResolvedValue([]) },
      chats: { findAll: jest.fn().mockResolvedValue([]) },
      tags: { findAll: jest.fn().mockResolvedValue([]) },
      connections: {
        findAll: jest.fn().mockResolvedValue([{ id: 'conn-1' }, { id: 'conn-2' }]),
        getApiKeys: jest.fn().mockResolvedValue([
          { id: 'api-1' },
          { id: 'api-2' },
          { id: 'api-3' },
          { id: 'api-4' },
        ]),
      },
      imageProfiles: { findAll: jest.fn().mockResolvedValue([]) },
      embeddingProfiles: { findAll: jest.fn().mockResolvedValue([]) },
      memories: { findByCharacterId: jest.fn() },
      projects: { findAll: jest.fn().mockResolvedValue([]) },
    }
    const globalRepos = {
      promptTemplates: { findUserCreated: jest.fn().mockResolvedValue([]) },
      roleplayTemplates: { findUserCreated: jest.fn().mockResolvedValue([]) },
    }
    mockedGetRepositories.mockReturnValue(plainRepositoryMocks(withRawReaders(globalRepos), userRepos) as any)

    const summary = await previewDeleteAllUserData()
    expect(summary.apiKeys).toBe(4)
    expect(summary.profiles.connection).toBe(2)
  })

  it('includes all profile types in delete preview', async () => {
    const userRepos = {
      characters: { findAll: jest.fn().mockResolvedValue([]) },
      chats: { findAll: jest.fn().mockResolvedValue([]) },
      tags: { findAll: jest.fn().mockResolvedValue([]) },
      connections: {
        findAll: jest.fn().mockResolvedValue([]),
        getApiKeys: jest.fn().mockResolvedValue([]),
      },
      imageProfiles: { findAll: jest.fn().mockResolvedValue([
        { id: 'img-1' },
        { id: 'img-2' },
        { id: 'img-3' },
      ]) },
      embeddingProfiles: { findAll: jest.fn().mockResolvedValue([
        { id: 'emb-1' },
        { id: 'emb-2' },
      ]) },
      memories: { findByCharacterId: jest.fn() },
      projects: { findAll: jest.fn().mockResolvedValue([]) },
    }
    const globalRepos = {
      promptTemplates: { findUserCreated: jest.fn().mockResolvedValue([]) },
      roleplayTemplates: { findUserCreated: jest.fn().mockResolvedValue([]) },
    }
    mockedGetRepositories.mockReturnValue(plainRepositoryMocks(withRawReaders(globalRepos), userRepos) as any)

    const summary = await previewDeleteAllUserData()
    expect(summary.profiles).toEqual({ connection: 0, image: 3, embedding: 2 })
  })

  it('counts tags correctly in delete preview', async () => {
    const userRepos = {
      characters: { findAll: jest.fn().mockResolvedValue([]) },
      chats: { findAll: jest.fn().mockResolvedValue([]) },
      tags: { findAll: jest.fn().mockResolvedValue([
        { id: 'tag-1' },
        { id: 'tag-2' },
        { id: 'tag-3' },
      ]) },
      connections: {
        findAll: jest.fn().mockResolvedValue([]),
        getApiKeys: jest.fn().mockResolvedValue([]),
      },
      imageProfiles: { findAll: jest.fn().mockResolvedValue([]) },
      embeddingProfiles: { findAll: jest.fn().mockResolvedValue([]) },
      memories: { findByCharacterId: jest.fn() },
      projects: { findAll: jest.fn().mockResolvedValue([]) },
    }
    const globalRepos = {
      promptTemplates: { findUserCreated: jest.fn().mockResolvedValue([]) },
      roleplayTemplates: { findUserCreated: jest.fn().mockResolvedValue([]) },
    }
    mockedGetRepositories.mockReturnValue(plainRepositoryMocks(withRawReaders(globalRepos), userRepos) as any)

    const summary = await previewDeleteAllUserData()
    expect(summary.tags).toBe(3)
  })

  it('counts prompt and roleplay templates from global repositories', async () => {
    const now = new Date().toISOString()
    const userRepos = {
      characters: { findAll: jest.fn().mockResolvedValue([]) },
      chats: { findAll: jest.fn().mockResolvedValue([]) },
      tags: { findAll: jest.fn().mockResolvedValue([]) },
      connections: {
        findAll: jest.fn().mockResolvedValue([]),
        getApiKeys: jest.fn().mockResolvedValue([]),
      },
      imageProfiles: { findAll: jest.fn().mockResolvedValue([]) },
      embeddingProfiles: { findAll: jest.fn().mockResolvedValue([]) },
      memories: { findByCharacterId: jest.fn() },
      projects: { findAll: jest.fn().mockResolvedValue([]) },
    }
    const globalRepos = {
      promptTemplates: {
        findUserCreated: jest.fn().mockResolvedValue([
          { id: 'pt-1', createdAt: now, updatedAt: now },
          { id: 'pt-2', createdAt: now, updatedAt: now },
          { id: 'pt-3', createdAt: now, updatedAt: now },
        ]),
      },
      roleplayTemplates: {
        findUserCreated: jest.fn().mockResolvedValue([
          { id: 'rp-1', createdAt: now, updatedAt: now },
          { id: 'rp-2', createdAt: now, updatedAt: now },
        ]),
      },
    }
    mockedGetRepositories.mockReturnValue(plainRepositoryMocks(withRawReaders(globalRepos), userRepos) as any)

    const summary = await previewDeleteAllUserData()
    expect(summary.templates).toEqual({ prompt: 3, roleplay: 2 })
  })

  it('counts projects in delete preview', async () => {
    const userRepos = {
      characters: { findAll: jest.fn().mockResolvedValue([]) },
      chats: { findAll: jest.fn().mockResolvedValue([]) },
      tags: { findAll: jest.fn().mockResolvedValue([]) },
      connections: {
        findAll: jest.fn().mockResolvedValue([]),
        getApiKeys: jest.fn().mockResolvedValue([]),
      },
      imageProfiles: { findAll: jest.fn().mockResolvedValue([]) },
      embeddingProfiles: { findAll: jest.fn().mockResolvedValue([]) },
      memories: { findByCharacterId: jest.fn() },
      projects: { findAll: jest.fn().mockResolvedValue([
        { id: 'proj-1' },
        { id: 'proj-2' },
        { id: 'proj-3' },
      ]) },
    }
    const globalRepos = {
      promptTemplates: { findUserCreated: jest.fn().mockResolvedValue([]) },
      roleplayTemplates: { findUserCreated: jest.fn().mockResolvedValue([]) },
    }
    mockedGetRepositories.mockReturnValue(plainRepositoryMocks(withRawReaders(globalRepos), userRepos) as any)

    const summary = await previewDeleteAllUserData()
    expect(summary.projects).toBe(3)
  })

  it('handles large counts across all entity types', async () => {
    const characters = Array.from({ length: 50 }, (_, i) => ({ id: `char-${i}` }))
    const chats = Array.from({ length: 200 }, (_, i) => ({ id: `chat-${i}` }))
    mockStoredFiles.n = 100

    const userRepos = {
      characters: { findAll: jest.fn().mockResolvedValue(characters) },
      chats: { findAll: jest.fn().mockResolvedValue(chats) },
      tags: { findAll: jest.fn().mockResolvedValue(Array.from({ length: 30 }, (_, i) => ({ id: `tag-${i}` }))) },
      connections: {
        findAll: jest.fn().mockResolvedValue(Array.from({ length: 15 }, (_, i) => ({ id: `conn-${i}` }))),
        getApiKeys: jest.fn().mockResolvedValue(Array.from({ length: 40 }, (_, i) => ({ id: `api-${i}` }))),
      },
      imageProfiles: { findAll: jest.fn().mockResolvedValue(Array.from({ length: 20 }, (_, i) => ({ id: `img-${i}` }))) },
      embeddingProfiles: { findAll: jest.fn().mockResolvedValue(Array.from({ length: 5 }, (_, i) => ({ id: `emb-${i}` }))) },
      memories: {
        findByCharacterId: jest.fn().mockResolvedValue(Array.from({ length: 10 }, (_, i) => ({ id: `mem-${i}` }))),
      },
      projects: { findAll: jest.fn().mockResolvedValue(Array.from({ length: 25 }, (_, i) => ({ id: `proj-${i}` }))) },
    }
    const globalRepos = {
      promptTemplates: { findUserCreated: jest.fn().mockResolvedValue(Array.from({ length: 15 }, (_, i) => ({ id: `pt-${i}` }))) },
      roleplayTemplates: { findUserCreated: jest.fn().mockResolvedValue(Array.from({ length: 8 }, (_, i) => ({ id: `rp-${i}` }))) },
    }
    mockedGetRepositories.mockReturnValue(plainRepositoryMocks(withRawReaders(globalRepos), userRepos) as any)

    const summary = await previewDeleteAllUserData()
    expect(summary.characters).toBe(50)
    expect(summary.chats).toBe(200)
    expect(summary.files).toBe(100)
    expect(summary.memories).toBe(500) // 50 characters * 10 memories per character
    expect(summary.apiKeys).toBe(40)
    expect(summary.projects).toBe(25)
  })

  it('returns empty templates object when no templates exist', async () => {
    const userRepos = {
      characters: { findAll: jest.fn().mockResolvedValue([]) },
      chats: { findAll: jest.fn().mockResolvedValue([]) },
      tags: { findAll: jest.fn().mockResolvedValue([]) },
      connections: {
        findAll: jest.fn().mockResolvedValue([]),
        getApiKeys: jest.fn().mockResolvedValue([]),
      },
      imageProfiles: { findAll: jest.fn().mockResolvedValue([]) },
      embeddingProfiles: { findAll: jest.fn().mockResolvedValue([]) },
      memories: { findByCharacterId: jest.fn() },
      projects: { findAll: jest.fn().mockResolvedValue([]) },
    }
    const globalRepos = {
      promptTemplates: { findUserCreated: jest.fn().mockResolvedValue([]) },
      roleplayTemplates: { findUserCreated: jest.fn().mockResolvedValue([]) },
    }
    mockedGetRepositories.mockReturnValue(plainRepositoryMocks(withRawReaders(globalRepos), userRepos) as any)

    const summary = await previewDeleteAllUserData()
    expect(summary.templates).toEqual({ prompt: 0, roleplay: 0 })
  })

  it('returns empty profiles object when no profiles exist', async () => {
    const userRepos = {
      characters: { findAll: jest.fn().mockResolvedValue([]) },
      chats: { findAll: jest.fn().mockResolvedValue([]) },
      tags: { findAll: jest.fn().mockResolvedValue([]) },
      connections: {
        findAll: jest.fn().mockResolvedValue([]),
        getApiKeys: jest.fn().mockResolvedValue([]),
      },
      imageProfiles: { findAll: jest.fn().mockResolvedValue([]) },
      embeddingProfiles: { findAll: jest.fn().mockResolvedValue([]) },
      memories: { findByCharacterId: jest.fn() },
      projects: { findAll: jest.fn().mockResolvedValue([]) },
    }
    const globalRepos = {
      promptTemplates: { findUserCreated: jest.fn().mockResolvedValue([]) },
      roleplayTemplates: { findUserCreated: jest.fn().mockResolvedValue([]) },
    }
    mockedGetRepositories.mockReturnValue(plainRepositoryMocks(withRawReaders(globalRepos), userRepos) as any)

    const summary = await previewDeleteAllUserData()
    expect(summary.profiles).toEqual({ connection: 0, image: 0, embedding: 0 })
  })
})
