/**
 * Unit Tests for User-Scoped Repositories
 * Tests lib/repositories/user-scoped.ts
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type {
  Character,
  ChatMetadata,
  Tag,
  ConnectionProfile,
  ImageProfile,
  EmbeddingProfile,
  Memory,
  ApiKey,
  ChatEvent,
} from '@/lib/schemas/types';

// Module-level mocks
const mockLogger = {
  debug: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
};

// Mock factory - This needs to be extensive as we test the wrappers
const mockFactoryRepos = {
  characters: {
    findById: jest.fn(),
    findByUserId: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
  },
  chats: {
    findById: jest.fn(),
    findByUserId: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
    findByCharacterId: jest.fn(),
    getMessages: jest.fn(),
    addMessage: jest.fn(),
  },
  tags: {
    findById: jest.fn(),
    findByUserId: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
    findByName: jest.fn(),
  },
  connections: {
    findById: jest.fn(),
    findByUserId: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
    findDefault: jest.fn(),
    getApiKeysByUserId: jest.fn(),
    findApiKeyByIdAndUserId: jest.fn(),
    createApiKey: jest.fn(),
    updateApiKey: jest.fn(),
    deleteApiKey: jest.fn(),
  },
  imageProfiles: {
    findById: jest.fn(),
    findByUserId: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
    findDefault: jest.fn(),
  },
  embeddingProfiles: {
    findById: jest.fn(),
    findByUserId: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
    findDefault: jest.fn(),
  },
  memories: {
    findById: jest.fn(),
    findByCharacterId: jest.fn(),
    create: jest.fn(),
  },
  files: {
    findById: jest.fn(),
    findByUserId: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
  },
  // Projects and groups belong to the instance, not a user: the container
  // hands these two out unwrapped.
  projects: {
    findById: jest.fn(),
  },
  groups: {
    findById: jest.fn(),
  },
};

//Test data
const TEST_USER_ID = 'user-123';
const TEST_USER_ID_2 = 'user-456';
const TEST_CHAR_ID = 'char-123';
const TEST_CHAT_ID = 'chat-123';
const TEST_TAG_ID = 'tag-123';

const makeCharacter = (overrides: Partial<Character> = {}): Character => ({
  id: TEST_CHAR_ID,
  userId: TEST_USER_ID,
  name: 'Test Character',
  description: 'A test character',
  tags: [],
  personaIds: [],
  isFavorite: false,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  ...overrides,
} as Character);

const makeChat = (overrides: Partial<ChatMetadata> = {}): ChatMetadata => ({
  id: TEST_CHAT_ID,
  userId: TEST_USER_ID,
  characterIds: [TEST_CHAR_ID],
  name: 'Test Chat',
  tags: [],
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  ...overrides,
} as ChatMetadata);

const makeTag = (overrides: Partial<Tag> = {}): Tag => ({
  id: TEST_TAG_ID,
  userId: TEST_USER_ID,
  name: 'Test Tag',
  color: '#ff0000',
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  ...overrides,
} as Tag);

describe('User-Scoped Repositories', () => {
  let userScoped: typeof import('@/lib/repositories/user-scoped');

  beforeEach(async () => {
    jest.clearAllMocks();
    jest.resetModules();
    
    // Set up mocks
    jest.doMock('@/lib/logger', () => ({ logger: mockLogger }));
    jest.doMock('@/lib/repositories/factory', () => ({
      getRepositories: jest.fn(() => mockFactoryRepos),
    }));

    // Import module fresh after mocks
    userScoped = await import('@/lib/repositories/user-scoped');
  });

  describe('getUserRepositories', () => {
    it('creates user-scoped repository container', () => {
      const repos = userScoped.getUserRepositories(TEST_USER_ID);
      
      expect(repos.userId).toBe(TEST_USER_ID);
      expect(repos.characters).toBeDefined();
      expect(repos.chats).toBeDefined();
      expect(repos.tags).toBeDefined();
      expect(repos.connections).toBeDefined();
      expect(repos.imageProfiles).toBeDefined();
      expect(repos.embeddingProfiles).toBeDefined();
      expect(repos.memories).toBeDefined();
      expect(repos.files).toBeDefined();
      expect(repos.projects).toBeDefined();
    });

    it('throws error when userId is missing', () => {
      expect(() => userScoped.getUserRepositories('')).toThrow('userId is required');
      expect(() => userScoped.getUserRepositories(null as any)).toThrow('userId is required');
      expect(() => userScoped.getUserRepositories(undefined as any)).toThrow('userId is required');
    });

    it('caches repository containers per user', () => {
      const repos1 = userScoped.getUserRepositories(TEST_USER_ID);
      const repos2 = userScoped.getUserRepositories(TEST_USER_ID);
      
      expect(repos1).toBe(repos2);
    });

    it('creates separate containers for different users', () => {
      const repos1 = userScoped.getUserRepositories(TEST_USER_ID);
      const repos2 = userScoped.getUserRepositories(TEST_USER_ID_2);
      
      expect(repos1).not.toBe(repos2);
      expect(repos1.userId).toBe(TEST_USER_ID);
      expect(repos2.userId).toBe(TEST_USER_ID_2);
    });

    it('hands out the projects and groups repositories as they are (neither belongs to a user)', () => {
      const repos = userScoped.getUserRepositories(TEST_USER_ID);
      expect(repos.projects).toBe(mockFactoryRepos.projects);
      expect(repos.groups).toBe(mockFactoryRepos.groups);
    });
  });

  describe('clearUserRepositoryCache', () => {
    it('clears cache for specific user', () => {
      const repos1 = userScoped.getUserRepositories(TEST_USER_ID);
      userScoped.clearUserRepositoryCache(TEST_USER_ID);
      const repos2 = userScoped.getUserRepositories(TEST_USER_ID);
      
      expect(repos1).not.toBe(repos2);
    });

    it('does not affect other user caches', () => {
      const repos1 = userScoped.getUserRepositories(TEST_USER_ID);
      const repos2 = userScoped.getUserRepositories(TEST_USER_ID_2);
      
      userScoped.clearUserRepositoryCache(TEST_USER_ID);
      
      const repos1New = userScoped.getUserRepositories(TEST_USER_ID);
      const repos2Same = userScoped.getUserRepositories(TEST_USER_ID_2);
      
      expect(repos1).not.toBe(repos1New);
      expect(repos2).toBe(repos2Same);
    });

    it('clears all caches when no userId provided', () => {
      const repos1 = userScoped.getUserRepositories(TEST_USER_ID);
      const repos2 = userScoped.getUserRepositories(TEST_USER_ID_2);
      
      userScoped.clearUserRepositoryCache();
      
      const repos1New = userScoped.getUserRepositories(TEST_USER_ID);
      const repos2New = userScoped.getUserRepositories(TEST_USER_ID_2);
      
      expect(repos1).not.toBe(repos1New);
      expect(repos2).not.toBe(repos2New);
    });

  });

  describe('UserScopedCharactersRepository', () => {
    it('findAll returns only user characters', async () => {
      const character = makeCharacter();
      mockFactoryRepos.characters.findByUserId.mockResolvedValue([character]);
      
      const repos = userScoped.getUserRepositories(TEST_USER_ID);
      const result = await repos.characters.findAll();
      
      expect(mockFactoryRepos.characters.findByUserId).toHaveBeenCalledWith(TEST_USER_ID);
      expect(result).toEqual([character]);
    });

    it('findById returns character when owned by user', async () => {
      const character = makeCharacter();
      mockFactoryRepos.characters.findById.mockResolvedValue(character);
      
      const repos = userScoped.getUserRepositories(TEST_USER_ID);
      const result = await repos.characters.findById(TEST_CHAR_ID);
      
      expect(result).toEqual(character);
    });

    it('findById returns null when character belongs to different user', async () => {
      const character = makeCharacter({ userId: TEST_USER_ID_2 });
      mockFactoryRepos.characters.findById.mockResolvedValue(character);
      
      const repos = userScoped.getUserRepositories(TEST_USER_ID);
      const result = await repos.characters.findById(TEST_CHAR_ID);
      
      expect(result).toBeNull();
    });

    it('findById returns null when character not found', async () => {
      mockFactoryRepos.characters.findById.mockResolvedValue(null);
      
      const repos = userScoped.getUserRepositories(TEST_USER_ID);
      const result = await repos.characters.findById(TEST_CHAR_ID);
      
      expect(result).toBeNull();
    });

    it('create automatically adds userId', async () => {
      const character = makeCharacter();
      mockFactoryRepos.characters.create.mockResolvedValue(character);
      
      const repos = userScoped.getUserRepositories(TEST_USER_ID);
      const result = await repos.characters.create({ name: 'New Character' } as any);
      
      expect(mockFactoryRepos.characters.create).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'New Character',
          userId: TEST_USER_ID,
        }),
        undefined
      );
      expect(result).toEqual(character);
    });

    it('update checks ownership before updating', async () => {
      const character = makeCharacter();
      mockFactoryRepos.characters.findById.mockResolvedValue(character);
      mockFactoryRepos.characters.update.mockResolvedValue(character);
      
      const repos = userScoped.getUserRepositories(TEST_USER_ID);
      const result = await repos.characters.update(TEST_CHAR_ID, { name: 'Updated' });
      
      expect(result).toEqual(character);
      expect(mockFactoryRepos.characters.update).toHaveBeenCalledWith(
        TEST_CHAR_ID,
        { name: 'Updated' }
      );
    });

    it('update returns null when character not owned by user', async () => {
      const character = makeCharacter({ userId: TEST_USER_ID_2 });
      mockFactoryRepos.characters.findById.mockResolvedValue(character);
      
      const repos = userScoped.getUserRepositories(TEST_USER_ID);
      const result = await repos.characters.update(TEST_CHAR_ID, { name: 'Updated' });
      
      expect(result).toBeNull();
      expect(mockFactoryRepos.characters.update).not.toHaveBeenCalled();
    });

    it('update strips userId from update data', async () => {
      const character = makeCharacter();
      mockFactoryRepos.characters.findById.mockResolvedValue(character);
      mockFactoryRepos.characters.update.mockResolvedValue(character);
      
      const repos = userScoped.getUserRepositories(TEST_USER_ID);
      await repos.characters.update(TEST_CHAR_ID, { userId: 'hacker', name: 'Updated' } as any);
      
      expect(mockFactoryRepos.characters.update).toHaveBeenCalledWith(
        TEST_CHAR_ID,
        { name: 'Updated' }
      );
    });

    it('delete checks ownership before deleting', async () => {
      const character = makeCharacter();
      mockFactoryRepos.characters.findById.mockResolvedValue(character);
      mockFactoryRepos.characters.delete.mockResolvedValue(true);
      
      const repos = userScoped.getUserRepositories(TEST_USER_ID);
      const result = await repos.characters.delete(TEST_CHAR_ID);
      
      expect(result).toBe(true);
      expect(mockFactoryRepos.characters.delete).toHaveBeenCalledWith(TEST_CHAR_ID);
    });

    it('delete returns false when character not owned by user', async () => {
      const character = makeCharacter({ userId: TEST_USER_ID_2 });
      mockFactoryRepos.characters.findById.mockResolvedValue(character);
      
      const repos = userScoped.getUserRepositories(TEST_USER_ID);
      const result = await repos.characters.delete(TEST_CHAR_ID);
      
      expect(result).toBe(false);
      expect(mockFactoryRepos.characters.delete).not.toHaveBeenCalled();
    });
  });

  describe('UserScopedChatsRepository', () => {
    it('findByCharacterId filters by user', async () => {
      const ownChat = makeChat({ id: 'chat-1', userId: TEST_USER_ID });
      const otherChat = makeChat({ id: 'chat-2', userId: TEST_USER_ID_2 });
      mockFactoryRepos.chats.findByCharacterId.mockResolvedValue([ownChat, otherChat]);
      
      const repos = userScoped.getUserRepositories(TEST_USER_ID);
      const result = await repos.chats.findByCharacterId(TEST_CHAR_ID);
      
      expect(result).toEqual([ownChat]);
    });

    it('getMessages checks ownership', async () => {
      const chat = makeChat();
      const messages: ChatEvent[] = [];
      mockFactoryRepos.chats.findById.mockResolvedValue(chat);
      mockFactoryRepos.chats.getMessages.mockResolvedValue(messages);
      
      const repos = userScoped.getUserRepositories(TEST_USER_ID);
      const result = await repos.chats.getMessages(TEST_CHAT_ID);
      
      expect(result).toEqual(messages);
    });

    it('getMessages returns empty array when chat not owned', async () => {
      const chat = makeChat({ userId: TEST_USER_ID_2 });
      mockFactoryRepos.chats.findById.mockResolvedValue(chat);
      
      const repos = userScoped.getUserRepositories(TEST_USER_ID);
      const result = await repos.chats.getMessages(TEST_CHAT_ID);
      
      expect(result).toEqual([]);
      expect(mockFactoryRepos.chats.getMessages).not.toHaveBeenCalled();
    });

    it('addMessage throws when chat not owned', async () => {
      const chat = makeChat({ userId: TEST_USER_ID_2 });
      mockFactoryRepos.chats.findById.mockResolvedValue(chat);
      
      const repos = userScoped.getUserRepositories(TEST_USER_ID);
      await expect(repos.chats.addMessage(TEST_CHAT_ID, {} as any))
        .rejects.toThrow('Chat not found or access denied');
    });
  });

  describe('UserScopedConnectionsRepository', () => {
    it('findDefault scopes to user', async () => {
      const connection = {} as ConnectionProfile;
      mockFactoryRepos.connections.findDefault.mockResolvedValue(connection);
      
      const repos = userScoped.getUserRepositories(TEST_USER_ID);
      const result = await repos.connections.findDefault();
      
      expect(mockFactoryRepos.connections.findDefault).toHaveBeenCalledWith(TEST_USER_ID);
      expect(result).toEqual(connection);
    });

    it('getAllApiKeys scopes to user', async () => {
      const keys: ApiKey[] = [];
      mockFactoryRepos.connections.getApiKeysByUserId.mockResolvedValue(keys);
      
      const repos = userScoped.getUserRepositories(TEST_USER_ID);
      const result = await repos.connections.getAllApiKeys();
      
      expect(mockFactoryRepos.connections.getApiKeysByUserId).toHaveBeenCalledWith(TEST_USER_ID);
      expect(result).toEqual(keys);
    });

    it('findApiKeyById scopes to user', async () => {
      const key = { id: 'key-1', userId: TEST_USER_ID } as ApiKey;
      mockFactoryRepos.connections.findApiKeyByIdAndUserId.mockResolvedValue(key);
      
      const repos = userScoped.getUserRepositories(TEST_USER_ID);
      const result = await repos.connections.findApiKeyById('key-1');
      
      expect(mockFactoryRepos.connections.findApiKeyByIdAndUserId)
        .toHaveBeenCalledWith('key-1', TEST_USER_ID);
    });

    it('createApiKey adds userId', async () => {
      const key = { id: 'key-1', userId: TEST_USER_ID } as ApiKey;
      mockFactoryRepos.connections.createApiKey.mockResolvedValue(key);
      
      const repos = userScoped.getUserRepositories(TEST_USER_ID);
      await repos.connections.createApiKey({ name: 'Test Key' } as any);
      
      expect(mockFactoryRepos.connections.createApiKey).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Test Key',
          userId: TEST_USER_ID,
        })
      );
    });
  });

  describe('UserScopedMemoriesRepository', () => {
    it('findByCharacterId checks character ownership', async () => {
      const character = makeCharacter();
      const memories: Memory[] = [];
      mockFactoryRepos.characters.findById.mockResolvedValue(character);
      mockFactoryRepos.memories.findByCharacterId.mockResolvedValue(memories);
      
      const repos = userScoped.getUserRepositories(TEST_USER_ID);
      const result = await repos.memories.findByCharacterId(TEST_CHAR_ID);
      
      expect(result).toEqual(memories);
    });

    it('findByCharacterId returns empty when character not owned', async () => {
      mockFactoryRepos.characters.findById.mockResolvedValue(null);
      
      const repos = userScoped.getUserRepositories(TEST_USER_ID);
      const result = await repos.memories.findByCharacterId(TEST_CHAR_ID);
      
      expect(result).toEqual([]);
      expect(mockFactoryRepos.memories.findByCharacterId).not.toHaveBeenCalled();
    });

    it('create checks character ownership', async () => {
      const character = makeCharacter();
      const memory = { id: 'mem-1', characterId: TEST_CHAR_ID } as Memory;
      mockFactoryRepos.characters.findById.mockResolvedValue(character);
      mockFactoryRepos.memories.create.mockResolvedValue(memory);
      
      const repos = userScoped.getUserRepositories(TEST_USER_ID);
      await repos.memories.create({ characterId: TEST_CHAR_ID, content: 'Test' } as any);
      
      expect(mockFactoryRepos.memories.create).toHaveBeenCalled();
    });

    it('create throws when character not owned', async () => {
      mockFactoryRepos.characters.findById.mockResolvedValue(null);
      
      const repos = userScoped.getUserRepositories(TEST_USER_ID);
      await expect(repos.memories.create({ characterId: TEST_CHAR_ID } as any))
        .rejects.toThrow('Character not found or access denied');
    });
  });
});
