/**
 * Chat Enrichment Service
 *
 * Consolidates duplicated enrichment functions from:
 * - server/routes/chats/route.ts (getCharacterSummary, enrichParticipantSummary)
 * - server/routes/chats/[id]/route.ts (getEnrichedCharacter, enrichParticipant)
 *
 * Provides unified enrichment for chat participants with options for different view modes.
 */

import type {
  ChatParticipantBase,
  ChatMetadata,
  Character,
  Project,
} from '@/lib/schemas/types'
import type { RepositoryContainer } from '@/lib/repositories/factory'
import {
  resolveStoredFileImage,
  resolveStoredFileImages,
  type StoredFileImage,
} from '@/lib/files/stored-file-ref'
import { logger } from '@/lib/logger'
import { readOr } from '@/lib/database/repositories/read-or'
import { byChatActivityDesc } from '@/lib/chat/chat-activity'
import type {
  EnrichedCharacterDetail,
  EnrichedCharacterSystemPrompt,
  EnrichedImage,
  EnrichedCharacterSummary,
  EnrichedChatSummary,
  EnrichedConnectionProfile,
  EnrichedImageProfile,
  EnrichedParticipantDetail,
  EnrichedParticipantSummary,
  EnrichedProject,
  EnrichedStoryBackground,
  EnrichedTag,
} from '@/lib/api/contract/responses/chats'
import { getConciergeProvenance, getConciergeReason, getConciergeState } from '@/lib/concierge/chat-override'
import { deriveScriptoriumStatus } from '@/lib/scriptorium/status'
import { diagramStyleOrDefault } from '@/lib/markdown/diagrams'

type Repos = RepositoryContainer

/**
 * Pre-loaded data for batched list enrichment. Populated once by
 * `enrichChatsForList` and threaded through the per-chat / per-participant
 * helpers so they skip per-row `findById` calls. Without this, 287 chats ×
 * N participants turned into ~500+ `characters.findById` calls, each of
 * which triggered the 8-query `applyDocumentStoreOverlay` block — a 4000+
 * query stall right after startup.
 */
export interface ChatListPreloaded {
  characters: Map<string, Character>
  /**
   * Character avatars and story backgrounds resolved up front
   * (`resolveStoredFileImages`), keyed by the id the reference holds, so the
   * per-character enrichment hot path stays one map lookup.
   */
  storedFiles: Map<string, StoredFileImage>
  projects: Map<string, Project>
  /** Memory counts per chatId (zero when absent). */
  memoryCounts: Map<string, number>
  /** Message-row counts per chatId (zero when absent). */
  messageCounts: Map<string, number>
  /**
   * Conversation-chunk totals per chatId (absent when no chunks exist).
   * The sole input to `scriptoriumStatus` (see lib/scriptorium/status.ts).
   */
  conversationChunkCounts: Map<string, { total: number; embedded: number }>
}

// ============================================================================
// Types
// ============================================================================

// The enriched shapes are what the chat routes answer, so they are declared in
// the API contract (`lib/api/contract/responses/chats.ts`) and built here.
export type {
  EnrichedImage,
  EnrichedCharacterBase,
  EnrichedCharacterSystemPrompt,
  EnrichedCharacterSummary,
  EnrichedCharacterDetail,
  EnrichedConnectionProfile,
  EnrichedImageProfile,
  EnrichedParticipantSummary,
  EnrichedParticipantDetail,
  EnrichedTag,
  EnrichedProject,
  EnrichedStoryBackground,
  EnrichedChatSummary,
} from '@/lib/api/contract/responses/chats'

// ============================================================================
// Character Enrichment
// ============================================================================

/** A character's picture for a card; the placeholder stands in for one that cannot be read. */
function portraitOf(imageId: string, repos: Repos): Promise<StoredFileImage | null> {
  return readOr(null, () => resolveStoredFileImage(imageId, repos), 'the character is shown without a picture')
}

/**
 * Get enriched character info for list/summary view (includes tags).
 *
 * When `preloaded` is supplied, both the character and its defaultImage are
 * read from the pre-fetched maps instead of hitting the repository — this is
 * the batched list path. Without `preloaded`, falls back to per-row lookups
 * for the single-character callers.
 */
export async function getCharacterSummary(
  characterId: string,
  repos: Repos,
  preloaded?: ChatListPreloaded,
): Promise<EnrichedCharacterSummary | null> {
  const character = preloaded
    ? preloaded.characters.get(characterId) ?? null
    : await readOr(null, () => repos.characters.findById(characterId), 'the seat is listed without its character')
  if (!character) {
    return null
  }

  let defaultImage: EnrichedImage | null = null
  if (character.defaultImageId) {
    if (preloaded) {
      const resolved = preloaded.storedFiles.get(character.defaultImageId)
      if (resolved) {
        defaultImage = { id: character.defaultImageId, filepath: resolved.url, url: null }
      }
    } else {
      const resolved = await portraitOf(character.defaultImageId, repos)
      if (resolved) {
        defaultImage = { id: resolved.id, filepath: resolved.url, url: null }
      }
    }
  }

  const avatarUrl: string | null = defaultImage ? defaultImage.filepath : null

  return {
    id: character.id,
    name: character.name,
    title: character.title ?? null,
    avatarUrl,
    defaultImageId: character.defaultImageId ?? null,
    defaultImage,
    talkativeness: character.talkativeness ?? 0.5,
    tags: character.tags || [],
  }
}

/**
 * Get enriched character info for detail view (no tags)
 * @param chatId Optional - if provided, checks avatarOverrides for chat-specific avatar
 */
export async function getCharacterDetail(
  characterId: string,
  repos: Repos,
  chatId?: string,
): Promise<EnrichedCharacterDetail | null> {
  // One vault that cannot be read costs the page that seat's card, not the chat.
  const character = await readOr(null, () => repos.characters.findById(characterId), 'the seat is shown without its character')
  if (!character) {

    return null
  }

  const systemPrompts: EnrichedCharacterSystemPrompt[] = (character.systemPrompts || []).map((p) => ({
    id: p.id,
    name: p.name,
    isDefault: p.isDefault ?? false,
  }))

  // Check for chat-specific avatar override (from wardrobe avatar generation)
  if (chatId && character.avatarOverrides?.length) {
    const override = character.avatarOverrides.find(o => o.chatId === chatId)
    if (override) {
      const resolved = await portraitOf(override.imageId, repos)
      if (resolved) {
        const overrideImage: EnrichedImage = { id: resolved.id, filepath: resolved.url, url: null }
        return {
          id: character.id,
          name: character.name,
          title: character.title ?? null,
          avatarUrl: resolved.url,
          defaultImageId: override.imageId,
          defaultImage: overrideImage,
          talkativeness: character.talkativeness ?? 0.5,
          systemPrompts,
          archivedAt: character.archivedAt ?? null,
          diagramStyle: diagramStyleOrDefault(character.diagramStyle),
        }
      }
    }
  }

  let defaultImage: EnrichedImage | null = null
  if (character.defaultImageId) {
    const resolved = await portraitOf(character.defaultImageId, repos)
    if (resolved) {
      defaultImage = { id: resolved.id, filepath: resolved.url, url: null }
    }
  }

  // Build avatar URL from defaultImage; the avatarUrl column has been retired.
  const avatarUrl: string | null = defaultImage ? defaultImage.filepath : null

  return {
    id: character.id,
    name: character.name,
    title: character.title ?? null,
    avatarUrl,
    defaultImageId: character.defaultImageId ?? null,
    defaultImage,
    talkativeness: character.talkativeness ?? 0.5,
    systemPrompts,
    // Bug 66: the chat GET renders the sidebar, so the archive badge needs
    // this projection here too — not only in the participants/PUT enrichment.
    archivedAt: character.archivedAt ?? null,
    diagramStyle: diagramStyleOrDefault(character.diagramStyle),
  }
}


// ============================================================================
// Profile Enrichment (for detail view)
// ============================================================================

/**
 * Get enriched connection profile info
 */
export async function getConnectionProfile(
  profileId: string,
  repos: Repos
): Promise<EnrichedConnectionProfile | null> {
  const profile = await readOr(null, () => repos.connections.findById(profileId), 'the seat is shown without its connection profile')
  if (!profile) {

    return null
  }

  let apiKeyInfo: EnrichedConnectionProfile['apiKey'] = null
  if (profile.apiKeyId) {
    const { apiKeyId } = profile
    const apiKey = await readOr(null, () => repos.connections.findApiKeyById(apiKeyId), 'the profile is shown without its API key')
    if (apiKey) {
      apiKeyInfo = { id: apiKey.id, provider: apiKey.provider, label: apiKey.label }
    }
  }

  return {
    id: profile.id,
    name: profile.name,
    provider: profile.provider,
    modelName: profile.modelName,
    allowToolUse: profile.allowToolUse ?? true,
    apiKey: apiKeyInfo,
  }
}

/**
 * Get enriched image profile info
 */
export async function getImageProfile(
  profileId: string,
  repos: Repos
): Promise<EnrichedImageProfile | null> {
  const imgProfile = await readOr(null, () => repos.imageProfiles.findById(profileId), 'the seat is shown without its image profile')
  if (!imgProfile) {

    return null
  }

  return {
    id: imgProfile.id,
    name: imgProfile.name,
    provider: imgProfile.provider,
    modelName: imgProfile.modelName,
  }
}

// ============================================================================
// Participant Enrichment
// ============================================================================

/**
 * Enrich participant for list/summary view (simpler output)
 */
export async function enrichParticipantSummary(
  participant: ChatParticipantBase,
  repos: Repos,
  preloaded?: ChatListPreloaded,
): Promise<EnrichedParticipantSummary> {
  const character = participant.type === 'CHARACTER' && participant.characterId
    ? await getCharacterSummary(participant.characterId, repos, preloaded)
    : null

  return {
    id: participant.id,
    type: participant.type,
    displayOrder: participant.displayOrder,
    isActive: participant.isActive,
    status: participant.status || 'active',
    removedAt: participant.removedAt ?? null,
    character,
  }
}

/**
 * Enrich participant for detail view (fuller output with profiles)
 */
export async function enrichParticipantDetail(
  participant: ChatParticipantBase,
  repos: Repos,
  chatId?: string,
): Promise<EnrichedParticipantDetail> {
  const character = participant.type === 'CHARACTER' && participant.characterId
    ? await getCharacterDetail(participant.characterId, repos, chatId)
    : null

  const connectionProfile = participant.connectionProfileId
    ? await getConnectionProfile(participant.connectionProfileId, repos)
    : null

  const imageProfile = participant.imageProfileId
    ? await getImageProfile(participant.imageProfileId, repos)
    : null

  return {
    id: participant.id,
    type: participant.type,
    controlledBy: participant.controlledBy || 'llm',
    displayOrder: participant.displayOrder,
    isActive: participant.isActive,
    status: participant.status || 'active',
    removedAt: participant.removedAt ?? null,
    character,
    connectionProfile,
    imageProfile,
    selectedSystemPromptId: participant.selectedSystemPromptId ?? null,
    selectedSubpromptIds: participant.selectedSubpromptIds ?? [],
    talkativeness: participant.talkativeness ?? null,
    createdAt: participant.createdAt,
    updatedAt: participant.updatedAt,
  }
}

// ============================================================================
// Tag Enrichment
// ============================================================================

/**
 * Enrich tag IDs to full tag objects (batched)
 * Uses a single query to fetch all tags for efficiency.
 */
export async function enrichTags(
  tagIds: string[],
  repos: Repos
): Promise<EnrichedTag[]> {
  if (tagIds.length === 0) {
    return []
  }

  // Use batched query instead of N+1 individual queries. Not a `readOr`: a
  // chat's own tags decide whether it is hidden from the list.
  const tags = await repos.tags.findByIds(tagIds)

  // Map to enriched format, preserving order from input tagIds
  const tagMap = new Map(tags.map(tag => [tag.id, tag]))
  const enriched: EnrichedTag[] = []

  for (const tagId of tagIds) {
    const tag = tagMap.get(tagId)
    if (tag) {
      enriched.push({ tag: { id: tag.id, name: tag.name } })
    }
  }

  return enriched
}

// ============================================================================
// Chat Enrichment
// ============================================================================

/**
 * Enrich a chat with participants for list/summary view
 */
export async function enrichChatForList(
  chat: ChatMetadata,
  repos: Repos,
  preloaded?: ChatListPreloaded,
): Promise<EnrichedChatSummary> {
  const participants = await Promise.all(
    chat.participants.map(p => enrichParticipantSummary(p, repos, preloaded))
  )

  const tags = await enrichTags(chat.tags, repos)

  const messageCount = preloaded
    ? preloaded.messageCounts.get(chat.id) ?? 0
    : await readOr(0, () => repos.chats.getMessageCount(chat.id), 'the chat is listed without its number of messages')

  let project: EnrichedProject | null = null
  const { projectId, storyBackgroundImageId } = chat
  if (projectId) {
    const projectData = preloaded
      ? preloaded.projects.get(projectId) ?? null
      : await readOr(null, () => repos.projects.findById(projectId), 'the chat is listed without its project')
    if (projectData) {
      project = {
        id: projectData.id,
        name: projectData.name,
        color: projectData.color ?? null,
      }
    }
  }

  let storyBackground: EnrichedStoryBackground | null = null
  if (storyBackgroundImageId) {
    // A link id; anything else names no stored file and shows no backdrop.
    const bg = preloaded
      ? preloaded.storedFiles.get(storyBackgroundImageId) ?? null
      : await readOr(null, () => resolveStoredFileImage(storyBackgroundImageId, repos), 'the chat is listed without its backdrop')
    if (bg) {
      storyBackground = {
        id: storyBackgroundImageId,
        filepath: bg.fileUrl,
      }
    }
  }

  // Collect all tag IDs from chat and characters for filtering
  const allTagIds: string[] = [...chat.tags]
  for (const participant of participants) {
    if (participant.character?.tags) {
      allTagIds.push(...participant.character.tags)
    }
  }

  // Memory + Scriptorium status. Prefer bulk-preloaded values; fall back to
  // per-chat reads when the single-chat path calls in without preload.
  const memoryCount = preloaded
    ? preloaded.memoryCounts.get(chat.id) ?? 0
    : await readOr(0, () => repos.memories.countByChatId(chat.id), 'the chat is listed without its number of memories')

  const chunkCounts = preloaded
    ? preloaded.conversationChunkCounts
    : await readOr(new Map<string, { total: number; embedded: number }>(), () => repos.conversationChunks.countByChatIds([chat.id]), 'the chat is listed without its search status')
  const chunkStats = chunkCounts.get(chat.id)
  const scriptoriumStatus = deriveScriptoriumStatus(chunkStats)

  return {
    id: chat.id,
    title: chat.title,
    contextSummary: chat.contextSummary ?? null,
    createdAt: chat.createdAt,
    updatedAt: chat.updatedAt,
    lastMessageAt: chat.lastMessageAt ?? null,
    participants,
    tags,
    project,
    storyBackground,
    conciergeState: getConciergeState(chat),
    conciergeSetBy: getConciergeProvenance(chat),
    conciergeReason: getConciergeReason(chat),
    dangerCategories: chat.dangerCategories ?? [],
    chatType: (chat.chatType ?? 'salon') as 'salon' | 'help' | 'autonomous' | 'brahma' | 'calliope',
    runState: chat.chatType === 'autonomous' ? (chat.runState ?? null) : null,
    scriptoriumStatus,
    _count: { messages: messageCount, memories: memoryCount },
    _allTagIds: allTagIds,
  }
}

/**
 * Enrich multiple chats for list view with sorting.
 *
 * Batches the cross-chat lookups (characters, their default images, chat
 * projects, chat story-background images) into three queries — one per
 * repository — before fanning out the per-chat enrichment. On instances with
 * hundreds of chats referencing the same one or two characters, this replaces
 * the old N+1 pattern where every participant triggered its own
 * `characters.findById` → `applyDocumentStoreOverlay` block.
 */
export async function enrichChatsForList(
  chats: ChatMetadata[],
  repos: Repos
): Promise<EnrichedChatSummary[]> {
  // Newest conversational activity first — when a character last posted, NOT
  // when the row last changed. See `lib/chat/chat-activity.ts`.
  const sortedChats = [...chats].sort(byChatActivityDesc)

  const characterIds = new Set<string>()
  const projectIds = new Set<string>()
  const storedFileIds = new Set<string>()
  for (const chat of sortedChats) {
    if (chat.projectId) projectIds.add(chat.projectId)
    if (chat.storyBackgroundImageId) storedFileIds.add(chat.storyBackgroundImageId)
    for (const p of chat.participants) {
      if (p.type === 'CHARACTER' && p.characterId) characterIds.add(p.characterId)
    }
  }

  // Not a `readOr`: the characters' tags, like the chat's own (`enrichTags`),
  // decide which chats are hidden, so the list fails when they cannot be read.
  // One broken vault is left out.
  const characters = characterIds.size > 0
    ? await repos.characters.findByIds(Array.from(characterIds))
    : []
  const charactersMap = new Map(characters.map(c => [c.id, c]))

  // Avatars and backdrops resolve through the one door, by link id.
  for (const character of characters) {
    if (character.defaultImageId) storedFileIds.add(character.defaultImageId)
  }

  const chatIds = sortedChats.map((c) => c.id)

  const [storedFiles, projects, memoryCounts, conversationChunkCounts, messageCounts] = await Promise.all([
    readOr(new Map<string, StoredFileImage>(), () => resolveStoredFileImages(Array.from(storedFileIds), repos), 'the chats are listed without their pictures'),
    projectIds.size > 0
      ? readOr([] as Project[], () => repos.projects.findByIds(Array.from(projectIds)), 'the chats are listed without their projects')
      : Promise.resolve([] as Project[]),
    chatIds.length > 0
      ? readOr(new Map<string, number>(), () => repos.memories.countByChatIds(chatIds), 'the chats are listed without their numbers of memories')
      : Promise.resolve(new Map<string, number>()),
    chatIds.length > 0
      ? readOr(new Map<string, { total: number; embedded: number }>(), () => repos.conversationChunks.countByChatIds(chatIds), 'the chats are listed without their search status')
      : Promise.resolve(new Map<string, { total: number; embedded: number }>()),
    chatIds.length > 0
      ? readOr(new Map<string, number>(), () => repos.chats.countMessagesByChatIds(chatIds), 'the chats are listed without their numbers of messages')
      : Promise.resolve(new Map<string, number>()),
  ])

  const preloaded: ChatListPreloaded = {
    characters: charactersMap,
    storedFiles,
    projects: new Map(projects.map(p => [p.id, p])),
    memoryCounts,
    conversationChunkCounts,
    messageCounts,
  }
  logger.debug('Chat list counts preloaded', {
    chats: chatIds.length,
    withMessages: messageCounts.size,
    withMemories: memoryCounts.size,
  })

  return Promise.all(sortedChats.map(chat => enrichChatForList(chat, repos, preloaded)))
}

/**
 * Filter enriched chats by excluded tag IDs
 */
export function filterChatsByExcludedTags(
  chats: EnrichedChatSummary[],
  excludeTagIds: string[]
): EnrichedChatSummary[] {
  if (excludeTagIds.length === 0) {
    return chats
  }

  const excludeSet = new Set(excludeTagIds)
  return chats.filter(chat => {
    const hasExcludedTag = chat._allTagIds.some(tagId => excludeSet.has(tagId))
    return !hasExcludedTag
  })
}

/**
 * Remove internal fields from enriched chats before returning
 */
export function cleanEnrichedChats<T extends EnrichedChatSummary>(
  chats: T[]
): Omit<T, '_allTagIds'>[] {
  return chats.map(({ _allTagIds, ...chat }) => chat)
}
