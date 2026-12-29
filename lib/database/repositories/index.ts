/**
 * Database Repositories Index
 *
 * Central export point for all backend-agnostic repository classes.
 * These repositories work with SQLite through the
 * database abstraction layer.
 */

import { logger } from '@/lib/logger';

// Export base repository and types
export { AbstractBaseRepository, TaggableBaseRepository } from './base.repository';
export type { CreateOptions } from './base.repository';
export type { EveryRow, SkippedRow } from './every-row';

// Export all repository classes
export { BackgroundJobsRepository, type QueueStats } from './background-jobs.repository';
export { CharactersRepository } from './characters.repository';
export { ChatsRepository } from './chats.repository';
export { ConnectionProfilesRepository } from './connection-profiles.repository';
export { EmbeddingProfilesRepository } from './embedding-profiles.repository';
export { ImageProfilesRepository } from './image-profiles.repository';
export { LLMLogsRepository } from './llm-logs.repository';
export { LogEntriesRepository, type LogEntryFilter } from './log-entries.repository';
export type {
  LLMLogTypeStatsRow,
  LLMLogProfileStatsRow,
  LLMLogCacheStatsRow,
} from './llm-logs.repository';
export { MemoriesRepository } from './memories.repository';
export { PluginConfigRepository } from './plugin-config.repository';
export { ProjectsRepository } from './projects.repository';
export { GroupsRepository } from './groups.repository';
export { PromptTemplatesRepository } from './prompt-templates.repository';
export { ProviderModelsRepository } from './provider-models.repository';
export { RoleplayTemplatesRepository } from './roleplay-templates.repository';
export { TagsRepository } from './tags.repository';
export { UsersRepository } from './users.repository';
export { TfidfVocabularyRepository } from './tfidf-vocabulary.repository';
export { EmbeddingStatusRepository } from './embedding-status.repository';
export { WardrobeRepository } from './wardrobe.repository';
export { CharacterPluginDataRepository } from './character-plugin-data.repository';
export { ConversationAnnotationsRepository } from './conversation-annotations.repository';
export { ConversationChunksRepository } from './conversation-chunks.repository';
export { HelpDocsRepository } from './help-docs.repository';
export { HelpDocChunksRepository } from './help-doc-chunks.repository';
export { DocMountPointsRepository } from './doc-mount-points.repository';
export { DocMountFilesRepository } from './doc-mount-files.repository';
export { DocMountFileLinksRepository } from './doc-mount-file-links.repository';
export { DocMountFoldersRepository } from './doc-mount-folders.repository';
export { DocMountChunksRepository } from './doc-mount-chunks.repository';
export { DocMountDocumentsRepository } from './doc-mount-documents.repository';
export { DocMountBlobsRepository } from './doc-mount-blobs.repository';
export { DocMountLinkAliasesRepository } from './doc-mount-link-aliases.repository';
export { DocMountLinkMetaRepository } from './doc-mount-link-meta.repository';
export { ProjectDocMountLinksRepository } from './project-doc-mount-links.repository';
export { GroupDocMountLinksRepository } from './group-doc-mount-links.repository';
export { GroupCharacterMembersRepository } from './group-character-members.repository';
export { ChatDocumentsRepository } from './chat-documents.repository';
export { ChatInformsRepository } from './chat-informs.repository';
export { HistoriesRepository } from './histories.repository';
export { HistorySweepCursorsRepository } from './history-sweep-cursors.repository';
export { HistoryFilingsRepository } from './history-filings.repository';
export { ChatSceneClosesRepository } from './chat-scene-closes.repository';
export { StorytellerRoundsRepository } from './storyteller-rounds.repository';
export { MemoryExtractionCursorsRepository } from './memory-extraction-cursors.repository';
export { WardrobeWearRepository } from './wardrobe-wear.repository';
export { ChatWardrobeHistoryRepository } from './chat-wardrobe-history.repository';
export { ChatAvatarTimelineRepository } from './chat-avatar-timeline.repository';
export { ChatDisguiseTimelineRepository } from './chat-disguise-timeline.repository';
export { HeldMailRepository } from './held-mail.repository';
export { TerminalSessionsRepository } from './terminal-sessions.repository';
export { TextReplacementRulesRepository, TextReplacementRuleConflictError } from './text-replacement-rules.repository';

// Import all repository classes for container
import { BackgroundJobsRepository } from './background-jobs.repository';
import { CharactersRepository } from './characters.repository';
import { ChatsRepository } from './chats.repository';
import { ConnectionProfilesRepository } from './connection-profiles.repository';
import { EmbeddingProfilesRepository } from './embedding-profiles.repository';
import { ImageProfilesRepository } from './image-profiles.repository';
import { LLMLogsRepository } from './llm-logs.repository';
import { LogEntriesRepository } from './log-entries.repository';
import { MemoriesRepository } from './memories.repository';
import { PluginConfigRepository } from './plugin-config.repository';
import { ProjectsRepository } from './projects.repository';
import { GroupsRepository } from './groups.repository';
import { PromptTemplatesRepository } from './prompt-templates.repository';
import { ProviderModelsRepository } from './provider-models.repository';
import { RoleplayTemplatesRepository } from './roleplay-templates.repository';
import { TagsRepository } from './tags.repository';
import { UsersRepository } from './users.repository';
import { TfidfVocabularyRepository } from './tfidf-vocabulary.repository';
import { EmbeddingStatusRepository } from './embedding-status.repository';
import { WardrobeRepository } from './wardrobe.repository';
import { CharacterPluginDataRepository } from './character-plugin-data.repository';
import { ConversationAnnotationsRepository } from './conversation-annotations.repository';
import { ConversationChunksRepository } from './conversation-chunks.repository';
import { HelpDocsRepository } from './help-docs.repository';
import { HelpDocChunksRepository } from './help-doc-chunks.repository';
import { DocMountPointsRepository } from './doc-mount-points.repository';
import { DocMountFilesRepository } from './doc-mount-files.repository';
import { DocMountFileLinksRepository } from './doc-mount-file-links.repository';
import { DocMountFoldersRepository } from './doc-mount-folders.repository';
import { DocMountChunksRepository } from './doc-mount-chunks.repository';
import { DocMountDocumentsRepository } from './doc-mount-documents.repository';
import { DocMountBlobsRepository } from './doc-mount-blobs.repository';
import { DocMountLinkAliasesRepository } from './doc-mount-link-aliases.repository';
import { DocMountLinkMetaRepository } from './doc-mount-link-meta.repository';
import { ProjectDocMountLinksRepository } from './project-doc-mount-links.repository';
import { GroupDocMountLinksRepository } from './group-doc-mount-links.repository';
import { GroupCharacterMembersRepository } from './group-character-members.repository';
import { ChatDocumentsRepository } from './chat-documents.repository';
import { ChatInformsRepository } from './chat-informs.repository';
import { HistoriesRepository } from './histories.repository';
import { HistorySweepCursorsRepository } from './history-sweep-cursors.repository';
import { HistoryFilingsRepository } from './history-filings.repository';
import { ChatSceneClosesRepository } from './chat-scene-closes.repository';
import { StorytellerRoundsRepository } from './storyteller-rounds.repository';
import { MemoryExtractionCursorsRepository } from './memory-extraction-cursors.repository';
import { WardrobeWearRepository } from './wardrobe-wear.repository';
import { ChatWardrobeHistoryRepository } from './chat-wardrobe-history.repository';
import { ChatAvatarTimelineRepository } from './chat-avatar-timeline.repository';
import { ChatDisguiseTimelineRepository } from './chat-disguise-timeline.repository';
import { HeldMailRepository } from './held-mail.repository';
import { TerminalSessionsRepository } from './terminal-sessions.repository';
import { TextReplacementRulesRepository } from './text-replacement-rules.repository';
import { getErrorMessage } from '@/lib/error-utils';

/**
 * Container interface for all repository instances.
 * Provides type-safe access to repositories throughout the application.
 */
export interface RepositoryContainer {
  backgroundJobs: BackgroundJobsRepository;
  characters: CharactersRepository;
  chats: ChatsRepository;
  connections: ConnectionProfilesRepository;
  embeddingProfiles: EmbeddingProfilesRepository;
  imageProfiles: ImageProfilesRepository;
  llmLogs: LLMLogsRepository;
  logEntries: LogEntriesRepository;
  memories: MemoriesRepository;
  pluginConfigs: PluginConfigRepository;
  projects: ProjectsRepository;
  groups: GroupsRepository;
  promptTemplates: PromptTemplatesRepository;
  providerModels: ProviderModelsRepository;
  roleplayTemplates: RoleplayTemplatesRepository;
  tags: TagsRepository;
  users: UsersRepository;
  tfidfVocabularies: TfidfVocabularyRepository;
  embeddingStatus: EmbeddingStatusRepository;
  wardrobe: WardrobeRepository;
  characterPluginData: CharacterPluginDataRepository;
  conversationAnnotations: ConversationAnnotationsRepository;
  conversationChunks: ConversationChunksRepository;
  helpDocs: HelpDocsRepository;
  helpDocChunks: HelpDocChunksRepository;
  docMountPoints: DocMountPointsRepository;
  docMountFiles: DocMountFilesRepository;
  docMountFileLinks: DocMountFileLinksRepository;
  docMountFolders: DocMountFoldersRepository;
  docMountChunks: DocMountChunksRepository;
  docMountDocuments: DocMountDocumentsRepository;
  docMountBlobs: DocMountBlobsRepository;
  docMountLinkAliases: DocMountLinkAliasesRepository;
  docMountLinkMeta: DocMountLinkMetaRepository;
  projectDocMountLinks: ProjectDocMountLinksRepository;
  groupDocMountLinks: GroupDocMountLinksRepository;
  groupCharacterMembers: GroupCharacterMembersRepository;
  chatDocuments: ChatDocumentsRepository;
  chatInforms: ChatInformsRepository;
  histories: HistoriesRepository;
  historySweepCursors: HistorySweepCursorsRepository;
  historyFilings: HistoryFilingsRepository;
  chatSceneCloses: ChatSceneClosesRepository;
  storytellerRounds: StorytellerRoundsRepository;
  memoryExtractionCursors: MemoryExtractionCursorsRepository;
  wardrobeWear: WardrobeWearRepository;
  wardrobeHistory: ChatWardrobeHistoryRepository;
  avatarTimeline: ChatAvatarTimelineRepository;
  disguiseTimeline: ChatDisguiseTimelineRepository;
  heldMail: HeldMailRepository;
  terminalSessions: TerminalSessionsRepository;
  textReplacementRules: TextReplacementRulesRepository;
}

/**
 * Singleton instance of the repository container
 */
let repositoryInstance: RepositoryContainer | null = null;

/**
 * Create a new instance of all repositories.
 * This function instantiates all repository classes and returns them in a container.
 *
 * @returns {RepositoryContainer} Container with all repository instances
 */
export function createRepositories(): RepositoryContainer {
  try {
    const chatsRepo = new ChatsRepository();

    const repositories: RepositoryContainer = {
      backgroundJobs: new BackgroundJobsRepository(),
      characters: new CharactersRepository(),
      chats: chatsRepo,
      connections: new ConnectionProfilesRepository(),
      embeddingProfiles: new EmbeddingProfilesRepository(),
      imageProfiles: new ImageProfilesRepository(),
      llmLogs: new LLMLogsRepository(),
      logEntries: new LogEntriesRepository(),
      memories: new MemoriesRepository(),
      pluginConfigs: new PluginConfigRepository(),
      projects: new ProjectsRepository(),
      groups: new GroupsRepository(),
      promptTemplates: new PromptTemplatesRepository(),
      providerModels: new ProviderModelsRepository(),
      roleplayTemplates: new RoleplayTemplatesRepository(),
      tags: new TagsRepository(),
      users: new UsersRepository(),
      tfidfVocabularies: new TfidfVocabularyRepository(),
      embeddingStatus: new EmbeddingStatusRepository(),
      wardrobe: new WardrobeRepository(),
      characterPluginData: new CharacterPluginDataRepository(),
      conversationAnnotations: new ConversationAnnotationsRepository(),
      conversationChunks: new ConversationChunksRepository(),
      helpDocs: new HelpDocsRepository(),
      helpDocChunks: new HelpDocChunksRepository(),
      docMountPoints: new DocMountPointsRepository(),
      docMountFiles: new DocMountFilesRepository(),
      docMountFileLinks: new DocMountFileLinksRepository(),
      docMountFolders: new DocMountFoldersRepository(),
      docMountChunks: new DocMountChunksRepository(),
      docMountDocuments: new DocMountDocumentsRepository(),
      docMountBlobs: new DocMountBlobsRepository(),
      // Retired files.id → link (refactor 4.17 Phase 4); read by resolveStoredFile for ids from text.
      docMountLinkAliases: new DocMountLinkAliasesRepository(),
      // What a files row knew, beside the link: meta and subjects (refactor 4.17 Phase 7).
      docMountLinkMeta: new DocMountLinkMetaRepository(),
      projectDocMountLinks: new ProjectDocMountLinksRepository(),
      groupDocMountLinks: new GroupDocMountLinksRepository(),
      groupCharacterMembers: new GroupCharacterMembersRepository(),
      chatDocuments: new ChatDocumentsRepository(),
      chatInforms: new ChatInformsRepository(),
      // The running history and scene closes (docs/developer/features/complete/scene-closing-and-history.md).
      histories: new HistoriesRepository(),
      historySweepCursors: new HistorySweepCursorsRepository(),
      historyFilings: new HistoryFilingsRepository(),
      chatSceneCloses: new ChatSceneClosesRepository(),
      storytellerRounds: new StorytellerRoundsRepository(),
      memoryExtractionCursors: new MemoryExtractionCursorsRepository(),
      // The wear ledger's chokepoint writes equipped slots through this chats repo.
      wardrobeWear: new WardrobeWearRepository(chatsRepo),
      // Outfit history: `settle` reads the live slots through this chats repo.
      wardrobeHistory: new ChatWardrobeHistoryRepository(chatsRepo),
      // Salon avatar timeline: `record` is the one runtime writer.
      avatarTimeline: new ChatAvatarTimelineRepository(),
      disguiseTimeline: new ChatDisguiseTimelineRepository(),
      heldMail: new HeldMailRepository(),
      terminalSessions: new TerminalSessionsRepository(),
      textReplacementRules: new TextReplacementRulesRepository(),
    };
    return repositories;
  } catch (error) {
    logger.error('Failed to create database repository container', {
      error: getErrorMessage(error),
    });
    throw error;
  }
}

/**
 * Get the singleton instance of the repository container.
 * Creates the instance on first call, subsequent calls return the cached instance.
 *
 * @returns {RepositoryContainer} Singleton repository container instance
 */
export function getRepositories(): RepositoryContainer {
  if (!repositoryInstance) {
    repositoryInstance = createRepositories();
  }

  return repositoryInstance;
}

/**
 * Drop the cached container, so the next `getRepositories()` builds new
 * repositories. For tests that start a second instance in one process: each
 * repository remembers that it has ensured its table, which is true only of
 * the database it ensured it on. Nothing in the server calls this.
 */
export function _resetRepositoriesForTesting(): void {
  repositoryInstance = null;
}
