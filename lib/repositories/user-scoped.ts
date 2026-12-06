/**
 * User-Scoped Repository Wrappers
 *
 * These wrappers automatically scope all repository operations to a specific user,
 * making it impossible to accidentally access another user's data.
 *
 * Usage:
 *   const repos = getUserRepositories(session.user.id);
 *   const characters = await repos.characters.findAll(); // Only returns user's characters
 *   const character = await repos.characters.findById(id); // Returns null if not user's
 */

import {
  CharactersRepository,
  ChatsRepository,
  TagsRepository,
  ConnectionProfilesRepository,
  ImageProfilesRepository,
  EmbeddingProfilesRepository,
  MemoriesRepository,
  FilesRepository,
  ProjectsRepository,
  GroupsRepository,
  GroupCharacterMembersRepository,
  GroupDocMountLinksRepository,
  LLMLogsRepository,
  type CreateOptions,
  type LLMLogTypeStatsRow,
  type LLMLogProfileStatsRow,
  type LLMLogCacheStatsRow,
} from '@/lib/database/repositories';
import { getRepositories } from './factory';
import type { SetParticipantStatusOptions } from '@/lib/database/repositories/chats-participants.ops';
import type {
  Character,
  ChatMetadata,
  Tag,
  ConnectionProfile,
  ImageProfile,
  EmbeddingProfile,
  Memory,
  FileEntry,
  ApiKey,
  ChatEvent,
  LLMLog,
  LLMLogType,
  ParticipantStatus,
} from '@/lib/schemas/types';

// ============================================================================
// Generic Base Class
// ============================================================================

/**
 * Base class for user-scoped repositories.
 * Provides common CRUD operations with automatic user scoping. Concrete
 * (instantiated directly for Characters, Tags, Files, ImageProfiles and
 * EmbeddingProfiles, whose callers use nothing beyond the scoped CRUD).
 */
class UserScopedRepository<
  T extends { userId?: string; id: string },
  R extends {
    findById(id: string): Promise<T | null>;
    findByUserId(userId: string): Promise<T[]>;
    create(data: any, options?: CreateOptions): Promise<T>;
    update(id: string, data: any): Promise<T | null>;
    delete(id: string): Promise<boolean>;
  }
> {
  constructor(
    protected readonly userId: string,
    protected readonly baseRepo: R
  ) {}

  async findAll(): Promise<T[]> {
    return this.baseRepo.findByUserId(this.userId);
  }

  async findById(id: string): Promise<T | null> {
    const item = await this.baseRepo.findById(id);
    if (!item || item.userId !== this.userId) return null;
    return item;
  }

  async create(data: Omit<T, 'id' | 'createdAt' | 'updatedAt' | 'userId'>, options?: CreateOptions): Promise<T> {
    return this.baseRepo.create({ ...data, userId: this.userId }, options);
  }

  async update(id: string, data: Partial<T>): Promise<T | null> {
    const item = await this.findById(id);
    if (!item) return null;
    const { userId: _, ...safeData } = data as any;
    return this.baseRepo.update(id, safeData);
  }

  async delete(id: string): Promise<boolean> {
    const item = await this.findById(id);
    if (!item) return false;
    return this.baseRepo.delete(id);
  }

  /**
   * Filter results by user ownership
   */
  protected filterByUser(items: T[]): T[] {
    return items.filter(item => item.userId === this.userId);
  }
}

// ============================================================================
// Entity-Specific Repositories
// ============================================================================

/** The user's characters: the scoped CRUD and nothing more. */
type UserScopedCharactersRepository = UserScopedRepository<Character, CharactersRepository>;

/**
 * User-scoped Chats Repository
 */
class UserScopedChatsRepository extends UserScopedRepository<ChatMetadata, ChatsRepository> {
  async findByCharacterId(characterId: string): Promise<ChatMetadata[]> {
    const chats = await this.baseRepo.findByCharacterId(characterId);
    return this.filterByUser(chats);
  }

  async delete(id: string, options?: { syncVaults?: boolean }): Promise<boolean> {
    const chat = await this.findById(id);
    if (!chat) return false;
    return this.baseRepo.delete(id, options);
  }

  async getMessages(chatId: string): Promise<ChatEvent[]> {
    const chat = await this.findById(chatId);
    if (!chat) return [];
    return this.baseRepo.getMessages(chatId);
  }

  async getLastPlayedMessageAt(chatId: string): Promise<string | null> {
    return this.baseRepo.getLastPlayedMessageAt(chatId);
  }

  async addMessage(chatId: string, message: ChatEvent): Promise<ChatEvent> {
    const chat = await this.findById(chatId);
    if (!chat) throw new Error('Chat not found or access denied');
    return this.baseRepo.addMessage(chatId, message);
  }

  async setParticipantStatus(
    chatId: string,
    participantId: string,
    newStatus: ParticipantStatus,
    options?: SetParticipantStatusOptions
  ): Promise<{ chat: ChatMetadata | null; oldStatus: ParticipantStatus }> {
    const chat = await this.findById(chatId);
    if (!chat) throw new Error('Chat not found or access denied');
    return this.baseRepo.setParticipantStatus(chatId, participantId, newStatus, options);
  }
}

/**
 * User-scoped Connection Profiles Repository (includes API keys)
 */
class UserScopedConnectionsRepository extends UserScopedRepository<ConnectionProfile, ConnectionProfilesRepository> {
  async findDefault(): Promise<ConnectionProfile | null> {
    return this.baseRepo.findDefault(this.userId);
  }

  // API Keys - all scoped to user
  async getAllApiKeys(): Promise<ApiKey[]> {
    return this.baseRepo.getApiKeysByUserId(this.userId);
  }

  async findApiKeyById(id: string): Promise<ApiKey | null> {
    return this.baseRepo.findApiKeyByIdAndUserId(id, this.userId);
  }

  async createApiKey(data: Omit<ApiKey, 'id' | 'createdAt' | 'updatedAt' | 'userId'>): Promise<ApiKey> {
    return this.baseRepo.createApiKey({ ...data, userId: this.userId });
  }

  async updateApiKey(id: string, data: Partial<ApiKey>): Promise<ApiKey | null> {
    const apiKey = await this.findApiKeyById(id);
    if (!apiKey) return null;
    const { userId: _, ...safeData } = data;
    return this.baseRepo.updateApiKey(id, safeData);
  }

  async deleteApiKey(id: string): Promise<boolean> {
    const apiKey = await this.findApiKeyById(id);
    if (!apiKey) return false;
    return this.baseRepo.deleteApiKey(id);
  }
}

/**
 * User-scoped Memories Repository
 * Note: Uses charactersRepo for access control since memories belong to characters
 */
class UserScopedMemoriesRepository {
  constructor(
    private readonly baseRepo: MemoriesRepository,
    private readonly charactersRepo: UserScopedCharactersRepository
  ) {}

  async findByCharacterId(characterId: string): Promise<Memory[]> {
    const character = await this.charactersRepo.findById(characterId);
    if (!character) return [];
    return this.baseRepo.findByCharacterId(characterId);
  }

  async findById(id: string): Promise<Memory | null> {
    const memory = await this.baseRepo.findById(id);
    if (!memory) return null;
    const character = await this.charactersRepo.findById(memory.characterId);
    if (!character) return null;
    return memory;
  }

  /**
   * `options` is forwarded so callers can pin an explicit id — restore relies on
   * it to re-insert memories under their backed-up ids, which is what keeps
   * `relatedMemoryIds` edges resolving. This class scopes by character rather
   * than userId, so it doesn't inherit the generic wrapper's pass-through.
   */
  async create(data: Omit<Memory, 'id' | 'createdAt' | 'updatedAt'>, options?: CreateOptions): Promise<Memory> {
    const character = await this.charactersRepo.findById(data.characterId);
    if (!character) throw new Error('Character not found or access denied');
    return this.baseRepo.create(data, options);
  }
}

/**
 * User-scoped LLM Logs Repository
 * Note: LLM logs are user-scoped only (no tagging or special features)
 */
class UserScopedLLMLogsRepository extends UserScopedRepository<LLMLog, LLMLogsRepository> {
  async countByUserId(): Promise<number> {
    return this.baseRepo.countByUserId(this.userId);
  }

  async getTotalTokenUsage(): Promise<{ promptTokens: number; completionTokens: number; totalTokens: number }> {
    return this.baseRepo.getTotalTokenUsage(this.userId);
  }

  // --- Aggregates (The Almanack) -------------------------------------------

  /** Does the logs table carry the 4.9 profile-attribution columns yet? */
  hasProfileAttributionColumns(): boolean {
    return this.baseRepo.hasProfileAttributionColumns();
  }

  async getStatsByType(): Promise<LLMLogTypeStatsRow[]> {
    return this.baseRepo.getStatsByType(this.userId);
  }

  async getStatsByProfile(
    groupBy: 'connectionProfileId' | 'imageProfileId' | 'providerModel',
    options?: { type?: LLMLogType | readonly LLMLogType[] },
  ): Promise<LLMLogProfileStatsRow[]> {
    return this.baseRepo.getStatsByProfile(this.userId, groupBy, options ?? {});
  }

  async getMedianDurationByProfile(
    groupBy: 'connectionProfileId' | 'imageProfileId' | 'providerModel',
  ): Promise<Array<{ key: string; medianDurationMs: number }>> {
    return this.baseRepo.getMedianDurationByProfile(this.userId, groupBy);
  }

  async getCacheStats(
    groupBy: 'provider' | 'connectionProfileId',
  ): Promise<LLMLogCacheStatsRow[]> {
    return this.baseRepo.getCacheStats(this.userId, groupBy);
  }
}

// ============================================================================
// Container and Factory
// ============================================================================

/**
 * Container interface for user-scoped repositories
 */
export interface UserScopedRepositoryContainer {
  /** The user ID this container is scoped to */
  readonly userId: string;
  /** Characters repository - only returns user's characters */
  characters: UserScopedCharactersRepository;
  /** Chats repository - only returns user's chats */
  chats: UserScopedChatsRepository;
  /** Tags repository - only returns user's tags */
  tags: UserScopedRepository<Tag, TagsRepository>;
  /** Connection profiles & API keys repository - only returns user's profiles/keys */
  connections: UserScopedConnectionsRepository;
  /** Image profiles repository - only returns user's image profiles */
  imageProfiles: UserScopedRepository<ImageProfile, ImageProfilesRepository>;
  /** Embedding profiles repository - only returns user's embedding profiles */
  embeddingProfiles: UserScopedRepository<EmbeddingProfile, EmbeddingProfilesRepository>;
  /** Memories repository - only returns memories for user's characters */
  memories: UserScopedMemoriesRepository;
  /** Files repository - only returns user's files */
  files: UserScopedRepository<FileEntry, FilesRepository>;
  /** Projects repository (global: projects belong to the instance, not a user) */
  projects: ProjectsRepository;
  /** Groups repository (global: groups belong to the instance, not a user) */
  groups: GroupsRepository;
  /** Group character members repository (mount index) */
  groupCharacterMembers: GroupCharacterMembersRepository;
  /** Group document mount links repository (mount index) */
  groupDocMountLinks: GroupDocMountLinksRepository;
  /** LLM logs repository - only returns user's LLM logs */
  llmLogs: UserScopedLLMLogsRepository;
}

/**
 * Cache for user-scoped repository containers
 */
const userRepoCache = new Map<string, UserScopedRepositoryContainer>();

/**
 * Get a user-scoped repository container.
 * All operations through this container are automatically filtered to the specified user.
 *
 * @param userId The user ID to scope all operations to
 * @returns UserScopedRepositoryContainer with all repositories scoped to the user
 *
 * @example
 * ```typescript
 * const repos = getUserRepositories(session.user.id);
 *
 * // All operations are automatically scoped to the user
 * const characters = await repos.characters.findAll(); // Only user's characters
 * const character = await repos.characters.findById(id); // Returns null if not user's
 * const chat = await repos.chats.findById(chatId); // Returns null if not user's
 * ```
 */
export function getUserRepositories(userId: string): UserScopedRepositoryContainer {
  if (!userId) {
    throw new Error('userId is required for getUserRepositories');
  }

  // Check cache first
  const cached = userRepoCache.get(userId);
  if (cached) {
    return cached;
  }
  // Get the base repositories
  const baseRepos = getRepositories();

  // Create user-scoped wrappers
  const characters = new UserScopedRepository<Character, CharactersRepository>(userId, baseRepos.characters);
  const chats = new UserScopedChatsRepository(userId, baseRepos.chats);
  const tags = new UserScopedRepository<Tag, TagsRepository>(userId, baseRepos.tags);
  const connections = new UserScopedConnectionsRepository(userId, baseRepos.connections);
  const imageProfiles = new UserScopedRepository<ImageProfile, ImageProfilesRepository>(userId, baseRepos.imageProfiles);
  const embeddingProfiles = new UserScopedRepository<EmbeddingProfile, EmbeddingProfilesRepository>(userId, baseRepos.embeddingProfiles);
  const files = new UserScopedRepository<FileEntry, FilesRepository>(userId, baseRepos.files);
  const memories = new UserScopedMemoriesRepository(baseRepos.memories, characters);
  const llmLogs = new UserScopedLLMLogsRepository(userId, baseRepos.llmLogs);

  const container: UserScopedRepositoryContainer = {
    userId,
    characters,
    chats,
    tags,
    connections,
    imageProfiles,
    embeddingProfiles,
    memories,
    files,
    projects: baseRepos.projects,
    groups: baseRepos.groups,
    groupCharacterMembers: baseRepos.groupCharacterMembers,
    groupDocMountLinks: baseRepos.groupDocMountLinks,
    llmLogs,
  };

  // Cache the container
  userRepoCache.set(userId, container);
  return container;
}

/**
 * Clear the user repository cache.
 * Useful for testing or when user data changes significantly.
 */
export function clearUserRepositoryCache(userId?: string): void {
  if (userId) {
    userRepoCache.delete(userId);
  } else {
    userRepoCache.clear();
  }
}
