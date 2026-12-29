/**
 * SillyTavern Import Service
 *
 * Handles importing of SillyTavern chat format files.
 */

import { chosenSwipeIndex, importedSwipeIndexes, swipeExtra, importSTChat, stChatDates, type STChat } from '@/lib/sillytavern/chat'
import { logger } from '@/lib/logger'
import { generateContextSummaryAsync } from '@/lib/chat/context-summary'
import { enqueueMemoryExtractionBatch, ensureProcessorRunning } from '@/lib/background-jobs'
import { enqueueWholeChatCatchups } from '@/lib/background-jobs/maintenance/fold-catchup'
import type { ChatEvent, ChatMetadata, ChatParticipantBase, Character, MessageEvent, Tag } from '@/lib/schemas/types'
import { listExtractionTurns, loadChatMessageEvents } from '@/lib/services/chat-message/turn-transcript'
import type { SpeakerMapping } from '@/lib/sillytavern/multi-char-parser'
import type { RepositoryContainer } from '@/lib/repositories/factory'
import { enrichWithDefaultImage } from '@/lib/api/middleware/enrichment'
import { getInstanceSettings } from '@/lib/instance-settings'
import { readExtractionSettings } from '@/lib/memory/settings'
import { isUnreadableError } from '@/lib/database/repository-errors'
import { replayTranscript, type ReplayReport } from '@/lib/chat/lines/replay-transcript'
import { TranscriptInsertError } from '@/lib/database/repositories/chats-transcript.ops'
import { readOr } from '@/lib/database/repositories/read-or'
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures'
import { getErrorMessage } from '@/lib/error-utils'
import { queueImportedChatRenders } from './queue-chat-renders'

const importLogger = logger.child({ module: 'sillytavern-import' })

/**
 * The roleplay template an imported chat starts on: the user's global default,
 * if it still exists. Stamped here because a chat's template is fixed when the
 * chat is made — a reply never inherits a default onto a null (#368).
 */
async function importedChatRoleplayTemplateId(
  repos: RepositoryContainer,
): Promise<string | null> {
  const defaultId = (await getInstanceSettings()).defaultRoleplayTemplateId
  if (!defaultId) return null
  const template = await repos.roleplayTemplates.findById(defaultId)
  importLogger.debug('Resolved the default roleplay template for an imported chat', {
    defaultRoleplayTemplateId: defaultId,
    found: !!template,
  })
  return template ? defaultId : null
}

// ============================================================================
// Types
// ============================================================================

/**
 * Options for multi-character import
 */
export interface MultiCharacterImportOptions {
  chatData: STChat
  mappings: SpeakerMapping[]
  defaultConnectionProfileId: string
  triggerTitleGeneration?: boolean
  createMemories?: boolean
  title?: string
}

/**
 * Options for legacy single-character import
 */
export interface LegacyImportOptions {
  chatData: STChat
  characterId: string
  connectionProfileId: string
  title?: string
}

/**
 * Result of import operation
 */
export interface ImportResult {
  chat: ChatMetadataWithMessages
  createdEntities?: {
    characters: Character[]
  }
  memoryJobCount?: number
}

/**
 * Chat with messages and enriched data
 */
interface ChatMetadataWithMessages {
  id: string
  title: string
  participants: EnrichedParticipant[]
  tags: TagData[]
  messages: MessageData[]
  sillyTavernMetadata: Record<string, unknown> | null
  createdAt: string
  updatedAt: string
  _count: { messages: number }
}

interface EnrichedParticipant extends ChatParticipantBase {
  character: (Character & { defaultImage: DefaultImageData | null }) | null
}

interface DefaultImageData {
  id: string
  filepath: string
  url: string | null
}

interface TagData {
  chatId: string
  tagId: string
  tag: {
    id: string
    name: string
    nameLower: string
    createdAt: string
    updatedAt: string
  }
}

interface MessageData {
  id: string
  chatId: string
  role: string
  content: string
  createdAt: string
  updatedAt: string
  swipeGroupId: string | null
  swipeIndex: number | null
  tokenCount: number | null
  rawResponse: Record<string, unknown> | null
}

// ============================================================================
// Helper Functions
// ============================================================================

/**
 * The parts of a SillyTavern message's `extra` that have a Quilltap field:
 * the model's reasoning (shown, never re-fed) and which model wrote it.
 */
export function stMessageExtras(extra: Record<string, unknown> | undefined): {
  reasoningContent?: string
  modelName?: string
} {
  if (!extra) return {}
  const result: { reasoningContent?: string; modelName?: string } = {}
  if (typeof extra.reasoning === 'string' && extra.reasoning.trim()) {
    result.reasoningContent = extra.reasoning
  }
  if (typeof extra.model === 'string' && extra.model.trim()) {
    result.modelName = extra.model
  }
  return result
}

/** When the last line of the file was said; null for a file with none. ISO dates, so the latest is the greatest. */
function lastLineDate(rows: readonly MessageEvent[]): string | null {
  return rows.reduce<string | null>((latest, { createdAt }) => (latest === null || createdAt > latest ? createdAt : latest), null)
}

/**
 * Put the file's lines into the chat both importers have just created, queue it
 * for conversation search, and answer its row as it is then.
 *
 * The file has no date of a last change, so the chat's is its last line's. It
 * carries no turn order either, so the next selection draws one.
 *
 * @throws when a line could not be stored, as nothing in the answer could say
 *   that one is missing, and when the chat was deleted meanwhile: nothing more
 *   is written or queued for it then. A chat whose lines are all in is
 *   imported, though its row could not be brought up to date: failing now would
 *   make the person import again and have the chat twice.
 */
async function fillImportedChat(
  created: ChatMetadata,
  rows: readonly MessageEvent[],
  repos: RepositoryContainer
): Promise<ChatMetadata> {
  const chatId = created.id
  const lastLine = lastLineDate(rows)
  const updatedAt = lastLine !== null && lastLine > created.createdAt ? lastLine : created.createdAt
  let report: ReplayReport
  try {
    report = await replayTranscript(repos.chats, chatId, rows, { dates: { kind: 'archive', updatedAt }, rotation: null })
  } catch (error) {
    if (!(error instanceof TranscriptInsertError)) throw error
    if (error.chatGone) throw deletedMeanwhile(chatId)
    if (error.stage === 'lines') {
      importLogger.error('Not all lines of an imported chat could be stored', {
        chatId,
        landed: error.report.landed.length,
        lines: rows.length,
        error: error.message,
      })
      throw error
    }
    importLogger.warn('Could not bring an imported chat up to date with its lines; it keeps what it was created with', {
      chatId,
      error: error.message,
    })
    report = error.report
  }
  const [refused] = report.refused
  if (refused) {
    importLogger.error('Lines of an imported chat were refused', { chatId, refused: report.refused.length, first: refused })
    throw new Error(`${report.refused.length} of the chat's ${rows.length} message(s) could not be stored: ${refused.detail}`)
  }

  await queueImportedChatRenders([chatId])

  let chat: ChatMetadata | null
  try {
    chat = await withStrictRepositoryFailures(() => repos.chats.findById(chatId))
  } catch (error) {
    // Not read is not gone: the lines are in.
    importLogger.warn('Could not read an imported chat back; answering with it as it was created', {
      chatId,
      error: getErrorMessage(error),
    })
    return { ...created, updatedAt }
  }
  if (!chat) throw deletedMeanwhile(chatId)
  importLogger.debug('Filled an imported chat', { chatId, lines: rows.length, lastLine, updatedAt: chat.updatedAt })
  return chat
}

function deletedMeanwhile(chatId: string): Error {
  importLogger.warn('A chat was deleted while it was being imported; nothing more is written for it', { chatId })
  return new Error('The chat was not imported: it was deleted while its messages were being put in.')
}

// ============================================================================
// Multi-Character Import
// ============================================================================

/** Who drives the seat of a mapping. A persona is always the user's, whatever the mapping says or leaves out. */
function controllerOf(mapping: SpeakerMapping): 'llm' | 'user' {
  const isPersona = mapping.mappingType === 'existing_persona' || mapping.mappingType === 'create_persona'
  return isPersona ? 'user' : (mapping.controlledBy || 'llm')
}

/**
 * The characters here that the mappings name, by id. Everything about the
 * mappings that refuses an import is settled in this function, before the
 * first new character is made: a refusal after that would leave it behind,
 * and each further try would make another.
 *
 * @throws when one of them is gone or cannot be read, and when no seat would
 *   be AI-controlled
 */
async function charactersOfMappings(
  mappings: readonly SpeakerMapping[],
  repos: RepositoryContainer
): Promise<Map<string, Character>> {
  const here = new Map<string, Character>()
  let hasLLMCharacter = false
  for (const mapping of mappings) {
    const { mappingType, entityName } = mapping
    if (mappingType === 'existing_character' || mappingType === 'existing_persona') {
      const entityId = mapping.entityId!
      // The first speaker mapped to a character says who drives the seat.
      if (here.has(entityId)) continue
      const character = await repos.characters.findById(entityId)
      if (!character) {
        throw new Error(mappingType === 'existing_persona'
          ? `Character (from persona import) not found: ${entityName}`
          : `Character not found: ${entityName}`)
      }
      here.set(entityId, character)
    } else if (mappingType !== 'create_character' && mappingType !== 'create_persona') {
      continue
    }
    if (controllerOf(mapping) === 'llm') hasLLMCharacter = true
  }
  if (!hasLLMCharacter) {
    throw new Error('At least one AI-controlled character must be mapped')
  }
  importLogger.debug('Settled who the speakers of an import are', { mappings: mappings.length, charactersHere: here.size })
  return here
}

/**
 * Import a SillyTavern chat with multi-character speaker mappings
 */
export async function importMultiCharacterChat(
  userId: string,
  options: MultiCharacterImportOptions,
  repos: RepositoryContainer
): Promise<ImportResult> {
  const {
    chatData,
    mappings,
    defaultConnectionProfileId,
    triggerTitleGeneration,
    createMemories,
    title,
  } = options

  importLogger.info('Multi-character import starting', {
    userId,
    mappingCount: mappings.length,
    messageCount: chatData.messages.length,
  })

  // Whatever can refuse the import comes before a mapping makes a character
  const defaultProfile = await repos.connections.findById(defaultConnectionProfileId)
  if (!defaultProfile) {
    throw new Error('Default connection profile not found')
  }
  const charactersHere = await charactersOfMappings(mappings, repos)
  const roleplayTemplateId = await importedChatRoleplayTemplateId(repos)

  // Build speaker name -> entity mapping
  const speakerToEntity = new Map<
    string,
    {
      entityId: string
      participantId: string
      connectionProfileId?: string
    }
  >()
  // One seat per character, even when several speakers map to them.
  const participantByEntity = new Map<string, string>()

  const createdEntities: { characters: Character[] } = {
    characters: [],
  }

  const tagIds = new Set<string>()
  const now = new Date().toISOString()
  // Everyone mapped was there from the first line: a seat dated at the import
  // would hide the whole file from its character (`historyCutFor`).
  const dates = stChatDates(chatData)
  const startedAt = dates.startedAt.toISOString()
  const participants: ChatParticipantBase[] = []
  let displayOrder = 0

  // Process each mapping
  for (const mapping of mappings) {
    if (mapping.mappingType === 'skip') {

      continue
    }

    let entityId: string
    let connectionProfileId: string | undefined
    const controlledBy = controllerOf(mapping)

    if (mapping.mappingType === 'existing_character') {
      const character = charactersHere.get(mapping.entityId!)!
      entityId = character.id
      // Only set connection profile for LLM-controlled characters
      if (controlledBy === 'llm') {
        connectionProfileId = mapping.connectionProfileId || defaultConnectionProfileId
      }

      if (character.tags) {
        for (const tagId of character.tags) {
          tagIds.add(tagId)
        }
      }

    } else if (mapping.mappingType === 'create_character') {
      const character = await repos.characters.create({
        name: mapping.entityName || mapping.speakerName,
        title: null,
        description: 'Character created during chat import',
        personality: null,
        firstMessage: null,
        exampleDialogues: null,
        controlledBy,
        defaultConnectionProfileId:
          controlledBy === 'llm' ? (mapping.connectionProfileId || defaultConnectionProfileId) : null,
        isFavorite: false,
        tags: [] as string[],
        partnerLinks: [] as { partnerId: string; isDefault: boolean }[],
        avatarOverrides: [] as { chatId: string; imageId: string }[],
        defaultImageId: null,
        physicalDescription: null,
      })
      entityId = character.id
      if (controlledBy === 'llm') {
        connectionProfileId = mapping.connectionProfileId || defaultConnectionProfileId
      }
      createdEntities.characters.push(character)

      importLogger.info('Created character', {
        characterId: character.id,
        name: character.name,
        controlledBy,
      })
    } else if (mapping.mappingType === 'existing_persona') {
      // Legacy: persona mappings should be treated as user-controlled characters
      const character = charactersHere.get(mapping.entityId!)!
      entityId = character.id
      // Personas are always user-controlled, so no connection profile needed

      if (character.tags) {
        for (const tagId of character.tags) {
          tagIds.add(tagId)
        }
      }

    } else if (mapping.mappingType === 'create_persona') {
      // Legacy: create a user-controlled character instead of persona
      const character = await repos.characters.create({
        name: mapping.entityName || mapping.speakerName,
        title: null,
        description: 'User character created during chat import',
        personality: null,
        firstMessage: null,
        exampleDialogues: null,
        controlledBy,
        defaultConnectionProfileId: null, // User-controlled characters don't need a connection profile
        isFavorite: false,
        tags: [] as string[],
        partnerLinks: [] as { partnerId: string; isDefault: boolean }[],
        avatarOverrides: [] as { chatId: string; imageId: string }[],
        defaultImageId: null,
        physicalDescription: null,
      })
      entityId = character.id
      createdEntities.characters.push(character)

      importLogger.info('Created user-controlled character (legacy persona)', {
        characterId: character.id,
        name: character.name,
        controlledBy,
      })
    } else {
      continue
    }

    const seatedParticipantId = participantByEntity.get(entityId)
    if (seatedParticipantId) {
      speakerToEntity.set(mapping.speakerName, { entityId, participantId: seatedParticipantId, connectionProfileId })
      importLogger.debug('Speaker shares an existing seat', { speakerName: mapping.speakerName, entityId })
      continue
    }

    const participantId = crypto.randomUUID()
    participantByEntity.set(entityId, participantId)
    speakerToEntity.set(mapping.speakerName, {
      entityId,
      participantId,
      connectionProfileId,
    })

    participants.push({
      id: participantId,
      type: 'CHARACTER',
      characterId: entityId,
      controlledBy,
      connectionProfileId: controlledBy === 'llm' ? (connectionProfileId || null) : null,
      imageProfileId: null,
      displayOrder: displayOrder++,
      isActive: true,
      status: 'active' as const,
      hasHistoryAccess: false,
      joinScenario: null,
      createdAt: startedAt,
      updatedAt: now,
    })
  }

  if (defaultProfile.tags) {
    for (const tagId of defaultProfile.tags) {
      tagIds.add(tagId)
    }
  }

  // Get chat metadata
  const chatMetadata = chatData.chat_metadata || {}
  const characterName = chatData.character_name

  const chatTitle =
    title || (characterName ? `Chat with ${characterName}` : null) || 'Imported Chat'

  // Build every row before the chat is made
  const messages = chatData.messages
  const rows: MessageEvent[] = []
  let skippedCount = 0

  for (let index = 0; index < messages.length; index++) {
    const msg = messages[index]
    const speakerName = msg.name

    const entityInfo = speakerToEntity.get(speakerName)
    if (!entityInfo) {
      skippedCount++
      continue
    }

    const role = msg.is_user === true ? 'USER' : 'ASSISTANT'
    const hasSwipes = msg.swipes && msg.swipes.length > 1
    const swipeGroupId = hasSwipes ? `swipe-${index}` : null

    if (hasSwipes) {
      const swipeIndexes = importedSwipeIndexes(msg)
      const swipeExtras = msg.swipes!.map((_, position) => swipeExtra(msg, position))
      importLogger.debug('Importing a line with swipes', {
        line: index,
        swipeCount: msg.swipes!.length,
        chosenSwipe: chosenSwipeIndex(msg),
        swipesWithExtra: swipeExtras.filter(Boolean).length,
      })
      for (let swipeIdx = 0; swipeIdx < msg.swipes!.length; swipeIdx++) {
        const swipeContent = msg.swipes![swipeIdx]
        if (!swipeContent && swipeContent !== '') continue

        const swipeInfo = msg.swipe_info?.[swipeIdx]
        const extra = swipeExtras[swipeIdx]
        rows.push({
          id: crypto.randomUUID(),
          type: 'message',
          role,
          content: swipeContent,
          swipeGroupId,
          swipeIndex: swipeIndexes[swipeIdx],
          participantId: entityInfo.participantId,
          ...stMessageExtras(extra),
          rawResponse: {
            speakerName,
            ...extra,
            swipe_info: swipeInfo,
          },
          attachments: [],
          createdAt: dates.lines[index].swipes[swipeIdx].toISOString(),
        })
      }
    } else {
      rows.push({
        id: crypto.randomUUID(),
        type: 'message',
        role,
        content: msg.mes || '',
        swipeGroupId: null,
        swipeIndex: null,
        participantId: entityInfo.participantId,
        ...stMessageExtras(msg.extra),
        rawResponse: {
          speakerName,
          ...msg.extra,
        },
        attachments: [],
        createdAt: dates.lines[index].said.toISOString(),
      })
    }
  }

  // Create chat
  const created = await repos.chats.create({
    participants,
    title: chatTitle,
    roleplayTemplateId,
    sillyTavernMetadata: chatMetadata,
    tags: Array.from(tagIds),
    messageCount: rows.length,
    lastMessageAt: lastLineDate(rows),
    lastRenameCheckInterchange: 0,
  }, { createdAt: startedAt })

  importLogger.info('Created chat', {
    chatId: created.id,
    title: chatTitle,
    participantCount: participants.length,
    startedAt,
  })

  const messageCount = rows.length
  const chat = await fillImportedChat(created, rows, repos)

  importLogger.info('Imported messages', {
    chatId: chat.id,
    messageCount,
    skippedCount,
  })

  // From here on the import is saved: a read that fails costs what it was for,
  // and does not report the chat as one that was not imported.

  // Trigger title generation if requested
  if (triggerTitleGeneration) {
    await triggerTitleGenerationAsync(userId, chat.id, participants, repos)
  }

  // Queue memory extraction jobs if requested
  let memoryJobCount = 0
  if (createMemories) {
    memoryJobCount = await queueMemoryExtractionJobs(
      chat.id,
      participants,
      rows
    )
  }

  // Build response
  const result = await buildImportResponse(
    chat,
    rows,
    participants,
    repos,
    createdEntities,
    triggerTitleGeneration,
    memoryJobCount
  )

  return result
}

// ============================================================================
// Legacy Single-Character Import
// ============================================================================

/**
 * Import a SillyTavern chat with single character (legacy mode)
 */
export async function importLegacyChat(
  options: LegacyImportOptions,
  repos: RepositoryContainer
): Promise<ImportResult> {
  const { chatData, characterId, connectionProfileId, title } = options

  importLogger.info('Legacy single-character import starting', {
    characterId,
    connectionProfileId,
  })

  // Verify character belongs to user
  const character = await repos.characters.findById(characterId)
  if (!character) {
    throw new Error('Character not found')
  }

  // Verify connection profile belongs to user
  const profile = await repos.connections.findById(connectionProfileId)
  if (!profile) {
    throw new Error('Connection profile not found')
  }

  // Import chat from SillyTavern format
  const importedData = importSTChat(chatData, characterId)

  // Collect tags
  const tagIds = new Set<string>()
  if (character.tags) {
    for (const tagId of character.tags) {
      tagIds.add(tagId)
    }
  }
  if (profile.tags) {
    for (const tagId of profile.tags) {
      tagIds.add(tagId)
    }
  }

  // Build participants array
  const now = new Date().toISOString()
  // There from the first line, as in the multi-character import
  const startedAt = importedData.startedAt.toISOString()
  const participants: ChatParticipantBase[] = []

  const characterParticipantId = crypto.randomUUID()
  participants.push({
    id: characterParticipantId,
    type: 'CHARACTER',
    characterId,
    controlledBy: 'llm',
    connectionProfileId,
    imageProfileId: null,
    displayOrder: 0,
    isActive: true,
    status: 'active' as const,
    hasHistoryAccess: false,
    joinScenario: null,
    createdAt: startedAt,
    updatedAt: now,
  })

  const rows = importedData.messages.map((msg): MessageEvent => ({
    id: crypto.randomUUID(),
    type: 'message',
    role: msg.role,
    content: msg.content,
    swipeGroupId: msg.swipeGroupId || null,
    swipeIndex: msg.swipeIndex ?? null,
    // The character's lines are theirs; the user has no seat in this chat.
    participantId: msg.role === 'ASSISTANT' ? characterParticipantId : null,
    ...stMessageExtras(msg.rawResponse ?? undefined),
    rawResponse: msg.rawResponse || null,
    attachments: [],
    createdAt: msg.createdAt.toISOString(),
  }))

  // Create chat
  const created = await repos.chats.create({
    participants,
    title: title || `Chat with ${character.name}`,
    roleplayTemplateId: await importedChatRoleplayTemplateId(repos),
    sillyTavernMetadata: importedData.metadata || null,
    tags: Array.from(tagIds),
    messageCount: rows.length,
    lastMessageAt: lastLineDate(rows),
    lastRenameCheckInterchange: 0,
  }, { createdAt: startedAt })

  importLogger.info('Created legacy chat', {
    chatId: created.id,
    title: created.title,
    participantCount: participants.length,
    startedAt,
  })

  const chat = await fillImportedChat(created, rows, repos)

  importLogger.info('Imported legacy chat messages', {
    chatId: chat.id,
    messageCount: rows.length,
  })

  // Build response
  const result = await buildLegacyImportResponse(
    chat,
    rows,
    character,
    repos
  )

  return result
}

// ============================================================================
// Helper Functions
// ============================================================================

async function triggerTitleGenerationAsync(
  userId: string,
  chatId: string,
  participants: ChatParticipantBase[],
  repos: RepositoryContainer
): Promise<void> {
  const firstCharacterParticipant = participants.find(
    p => p.type === 'CHARACTER' && p.connectionProfileId
  )
  if (!firstCharacterParticipant?.connectionProfileId) return

  const { connectionProfileId } = firstCharacterParticipant
  const profiles = await readOr(null, async () => ({
    own: await repos.connections.findById(connectionProfileId),
    all: await repos.connections.findAll(),
  }), 'the imported chat keeps the title it was given')
  if (!profiles?.own) return

  // The chat is imported. A fold that cannot tell its model asks none and logs
  // why, and the chat keeps the title it came with.
  importLogger.info('Triggering title generation', { chatId })
  generateContextSummaryAsync({
    userId,
    chatId,
    connectionProfile: profiles.own,
    availableProfiles: profiles.all,
    forceRegenerate: true,
  })
}

async function queueMemoryExtractionJobs(
  chatId: string,
  participants: ChatParticipantBase[],
  rows: MessageEvent[]
): Promise<number> {
  // Pull the connection-profile from any character participant so the
  // per-turn handler has a cheap-LLM target. The first character with a
  // configured profile is fine — every job uses the same profile.
  const profileSource = participants.find(
    p => p.type === 'CHARACTER' && p.characterId && p.connectionProfileId,
  )
  if (!profileSource?.connectionProfileId) {
    return 0
  }

  const allImportedMessages = await readOr(rows, () => loadChatMessageEvents(chatId), 'the lines are taken as they were put in')
  const turns = listExtractionTurns(allImportedMessages, null)

  if (turns.length === 0) return 0

  // What every job reads first. The chat is imported and stays; with no count
  // the wizard offers to ask again, and that answer says what is wrong.
  try {
    await readExtractionSettings()
  } catch (error) {
    if (!isUnreadableError(error)) throw error
    importLogger.warn('The settings that memory extraction goes by cannot be read; no jobs queued', {
      chatId,
      turnCount: turns.length,
      error: getErrorMessage(error),
    })
    return 0
  }

  importLogger.info('Queueing per-turn memory extraction jobs', {
    chatId,
    turnCount: turns.length,
  })

  const jobIds = await enqueueMemoryExtractionBatch(
    chatId,
    profileSource.connectionProfileId,
    turns,
  )
  await enqueueWholeChatCatchups({
    chatId,
    connectionProfileId: profileSource.connectionProfileId,
    lastMessageId: allImportedMessages.at(-1)?.id ?? null,
  })

  ensureProcessorRunning()
  return jobIds.length
}

/** The lines of an imported chat, for the answer: as stored, or as they were put in when they cannot be read back. */
function importedLines(chatId: string, rows: MessageEvent[], repos: RepositoryContainer): Promise<ChatEvent[]> {
  return readOr<ChatEvent[]>(rows, () => repos.chats.getMessages(chatId), 'the answer has the lines as they were put in')
}

/** Every tag, for the names of an imported chat's. */
function tagsForAnswer(repos: RepositoryContainer): Promise<Tag[]> {
  return readOr<Tag[]>([], () => repos.tags.findAll(), 'the answer goes without the names of the tags')
}

/** A character's picture, for the answer. */
function pictureForAnswer(imageId: string | null | undefined, repos: RepositoryContainer) {
  return readOr(null, () => enrichWithDefaultImage(imageId, repos), 'the answer goes without the portrait')
}

async function buildImportResponse(
  chat: { id: string; title: string; tags: string[]; sillyTavernMetadata?: Record<string, unknown> | null; createdAt: string; updatedAt: string },
  rows: MessageEvent[],
  participants: ChatParticipantBase[],
  repos: RepositoryContainer,
  createdEntities: { characters: Character[] },
  triggerTitleGeneration?: boolean,
  memoryJobCount?: number
): Promise<ImportResult> {
  const allMessages = await importedLines(chat.id, rows, repos)
  const messageEvents = allMessages.filter(m => m.type === 'message')

  const allTags = await tagsForAnswer(repos)
  const chatTagsData = allTags
    .filter(tag => chat.tags.includes(tag.id))
    .map(tag => ({
      chatId: chat.id,
      tagId: tag.id,
      tag: {
        id: tag.id,
        name: tag.name,
        nameLower: tag.nameLower,
        createdAt: tag.createdAt,
        updatedAt: tag.updatedAt,
      },
    }))

  const enrichedParticipants = await Promise.all(
    participants.map(async p => {
      if (p.type === 'CHARACTER' && p.characterId) {
        const { characterId } = p
        const character = await readOr(null, () => repos.characters.findById(characterId), 'the answer goes without the character of a seat')
        const defaultImage = await pictureForAnswer(character?.defaultImageId, repos)
        return {
          ...p,
          character: character ? { ...character, defaultImage } : null,
        }
      }
      return { ...p, character: null }
    })
  )

  const completeChat: ChatMetadataWithMessages = {
    id: chat.id,
    title: chat.title,
    participants: enrichedParticipants,
    tags: chatTagsData,
    messages: messageEvents.map(msg => ({
      id: msg.id,
      chatId: chat.id,
      role: msg.role,
      content: msg.content,
      createdAt: msg.createdAt,
      updatedAt: msg.createdAt,
      swipeGroupId: msg.swipeGroupId || null,
      swipeIndex: msg.swipeIndex || null,
      tokenCount: msg.tokenCount || null,
      rawResponse: msg.rawResponse || null,
    })),
    sillyTavernMetadata: chat.sillyTavernMetadata || null,
    createdAt: chat.createdAt,
    updatedAt: chat.updatedAt,
    _count: { messages: messageEvents.length },
  }

  return {
    chat: completeChat,
    createdEntities,
    memoryJobCount: memoryJobCount && memoryJobCount > 0 ? memoryJobCount : undefined,
  }
}

async function buildLegacyImportResponse(
  chat: { id: string; title: string; tags: string[]; sillyTavernMetadata?: Record<string, unknown> | null; createdAt: string; updatedAt: string; participants: ChatParticipantBase[] },
  rows: MessageEvent[],
  character: Character,
  repos: RepositoryContainer
): Promise<ImportResult> {
  const messages = await importedLines(chat.id, rows, repos)
  const messageEvents = messages.filter(m => m.type === 'message')

  const defaultImage = await pictureForAnswer(character.defaultImageId, repos)

  const allTags = await tagsForAnswer(repos)
  const chatTagsData = allTags
    .filter(tag => chat.tags.includes(tag.id))
    .map(tag => ({
      chatId: chat.id,
      tagId: tag.id,
      tag: {
        id: tag.id,
        name: tag.name,
        nameLower: tag.nameLower,
        createdAt: tag.createdAt,
        updatedAt: tag.updatedAt,
      },
    }))

  const enrichedParticipants: EnrichedParticipant[] = chat.participants.map(p => ({
    ...p,
    character: p.type === 'CHARACTER' ? { ...character, defaultImage } : null,
  }))

  const completeChat: ChatMetadataWithMessages = {
    id: chat.id,
    title: chat.title,
    participants: enrichedParticipants,
    tags: chatTagsData,
    messages: messageEvents.map(msg => ({
      id: msg.id,
      chatId: chat.id,
      role: msg.role,
      content: msg.content,
      createdAt: msg.createdAt,
      updatedAt: msg.createdAt,
      swipeGroupId: msg.swipeGroupId || null,
      swipeIndex: msg.swipeIndex || null,
      tokenCount: msg.tokenCount || null,
      rawResponse: msg.rawResponse || null,
    })),
    sillyTavernMetadata: chat.sillyTavernMetadata || null,
    createdAt: chat.createdAt,
    updatedAt: chat.updatedAt,
    _count: { messages: messageEvents.length },
  }

  return { chat: completeChat }
}
