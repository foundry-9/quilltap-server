/**
 * Context Builder Service
 *
 * Handles building the LLM context for chat messages,
 * including message formatting, file attachments, and context management.
 */

import { findPersistedImageDescription } from '@/lib/photos/persisted-image-description'
import { findStoredFilesBySubject, storedFileNameOf, storedMimeTypeOf } from '@/lib/files/stored-file-records'
import { truncateText } from '@/lib/utils/truncate-text'
import { isOffSceneMentionIntroduction } from '@/lib/services/host-notifications/off-scene-kinds'
import { withoutSupersededSwipes } from '@/lib/chat/swipe-variants'
import { createServiceLogger } from '@/lib/logging/create-logger'
import { buildContext, type BuiltContext } from '@/lib/chat/context-manager'
import type { TurnTranscript } from '@/lib/chat/context/turn-transcript'
import {
  filterMessagesByHistoryAccess,
  filterWhisperMessages,
  historyCutFor,
  type MessageWithParticipant,
} from '@/lib/chat/context/message-attribution'
import { loadSpeakerNames, transcriptLineLabel } from '@/lib/chat/speaker-names'
import { nameInForce, type SpeakerNames } from '@/lib/chat/speaker-name-book'
import { withoutSummaryPastCut } from '@/lib/chat/context/running-summary'
import { learnContextWindow } from '@/lib/llm/model-context-data'
import { currentTurnStopSignal } from '@/lib/chat/turn-control'
import type { CompressibleMessage, UsableCompression } from '@/lib/chat/context/compression'
import { isSnapshotRow } from '@/lib/chat/snapshot-whispers'
import type { PreRecall } from '@/lib/memory/recall/assemble'
import type { CheapLLMSelection } from '@/lib/llm/cheap-llm'
import { toVisibleConversationMessage, type UncensoredFallbackOptions } from '@/lib/memory/cheap-llm-tasks'
import type { ContextCompressionSettings } from '@/lib/schemas/settings.types'
import { formatMessagesForProvider } from '@/lib/llm/message-formatter'
import { profileUsesNamePrefill } from '@/lib/llm/multi-character-prefill'
import { loadChatFilesForLLM } from '@/lib/chat-files'
import { applyImageTransportBudget, tagForTransport } from '@/lib/chat/image-transport-budget'
import { getErrorMessage } from '@/lib/error-utils'
import {
  processFileAttachmentFallback,
  formatFallbackAsMessagePrefix,
  isImageFile,
  type FallbackResult,
} from '@/lib/chat/file-attachment-fallback'
import { resolveTimezone } from '@/lib/chat/timestamp-utils'
import { getRepositories } from '@/lib/repositories/factory'
import {
  attributeAdhocAnnouncements,
  collectAnnouncerCharacterIds,
  type CustomAnnouncer,
} from '@/lib/chat/context/announcement-attribution'
import type {
  ChatMetadataBase,
  ChatParticipantBase,
  Character,
  ConnectionProfile,
  MessageEvent,
  TimestampConfig,
} from '@/lib/schemas/types'
import type { AttachedFile } from './types'
import { RECALL_MIN_IMPORTANCE } from '@/lib/memory/scoring';
import { countEstablishedFacts, frameEstablishedFacts, isEstablishedFact } from '@/lib/chat/established-fact';
import { frameIncomingWhispers, frameOwnWhispers, isOwnSeatWhisper } from '@/lib/chat/context/whisper-privacy';
import { chatIsOpaqueAnywhere } from '@/lib/chat/context/opaque-anywhere';
import {
  buildTurnDocReferences,
  collectDocReferenceSources,
  type ResolvedDocReference,
} from '@/lib/chat/context/doc-references-section';
import { resolveToolResultVerbatimTurns } from '@/lib/llm/connection-profile-utils'
import { DEFAULT_TOOL_RESULT_VERBATIM_TURNS } from '@/lib/schemas/profile.types'
import { resolveChatSetting } from '@/lib/settings/chat-ladder'

const logger = createServiceLogger('ContextBuilderService')

/**
 * Options for building message context
 */
export interface BuildMessageContextOptions {
  repos: ReturnType<typeof getRepositories>
  userId: string
  chat: ChatMetadataBase
  character: Character
  characterParticipant: ChatParticipantBase
  connectionProfile: ConnectionProfile
  userCharacter: { name: string; description: string } | null
  isMultiCharacter: boolean
  participantCharacters?: Map<string, Character>
  roleplayTemplate: { systemPrompt: string } | null
  chatSettings: { cheapLLMSettings?: Record<string, unknown>; defaultTimestampConfig?: TimestampConfig | null; timezone?: string | null } | null
  toolInstructions?: string
  /** The responding seat holds the `whisper` tool this turn (shapes the whisper-reply note). */
  whisperToolOffered?: boolean
  /**
   * The responding seat holds `doc_read_file` this turn. A `#` document
   * reference is then a trailing note naming the address; without the tool
   * (the default) the document is attached instead. See
   * `lib/chat/context/doc-references-section.ts`.
   */
  docReadOffered?: boolean
  newUserMessage?: string
  /**
   * The operator's words on this send exactly as typed — `newUserMessage`
   * without the attachment prefix, the established-fact frame or the whisper
   * mark. Document references are read from this.
   */
  newUserContent?: string
  /** The user-controlled participant the human is "Speaking As" for this turn */
  activeUserParticipantId?: string | null
  isContinueMode: boolean
  /** Context compression settings (if enabled) */
  contextCompressionSettings?: ContextCompressionSettings | null
  /** Cheap LLM selection for compression (required if compression is enabled) */
  cheapLLMSelection?: CheapLLMSelection | null
  /** Whether to bypass compression for this request */
  bypassCompression?: boolean
  /** Pre-computed compression from the async cache (avoids blocking on compression) */
  cachedCompression?: UsableCompression | null
  /**
   * The proactive recall: its query (distilled and embedded once) and what it
   * found. buildContext's recall reuses both rather than distilling or
   * embedding again.
   */
  preRecall?: PreRecall
  /** Whether to generate a memory recap for this character (chat start or character join) */
  generateMemoryRecap?: boolean
  /** Uncensored fallback options for memory recap in dangerous chats */
  uncensoredFallbackOptions?: UncensoredFallbackOptions
  /** Optional callback to emit status events during context building phases */
  onStatusChange?: (stage: string, message: string) => void
  /**
   * Autonomous-room per-turn context cap (tokens). When set, clamps the
   * model-derived `maxAvailable` budget down to this value so a token-budgeted
   * room paces its run across multiple turns. Undefined for everything else.
   */
  autonomousContextCap?: number
  /**
   * Tokens the caller will add to the payload after this returns — the tool
   * schemas plus any system message the orchestrator splices in (agent-mode
   * instructions, tool-change notice). Held back from the message budget so
   * history is not packed into space they will occupy. See `collectTurnExtras`
   * in `turn-extras.ts`, which builds and measures them together.
   */
  reservedOutgoingTokens?: number
  /**
   * "Nothing to add" turn-skipping — per-turn instruction control. When
   * `offerSkip` is true, a Turn note is injected inviting the character to pass
   * with the `[NOTHING TO ADD]` sentinel; `recentlyAddressed` adds a caution to
   * answer rather than pass. Undefined / `offerSkip: false` → no note. Ephemeral,
   * never persisted.
   */
  turnSkip?: { offerSkip: boolean; recentlyAddressed: boolean; characterName: string }
  /**
   * The operator's raised hand landed on this turn: inject the `[YIELD]` Turn
   * note (`buildTurnYieldInstruction`). Ephemeral, never persisted.
   */
  offerYield?: boolean
  /**
   * `'bid'` for a storyteller bid's dry build, `'opening'` for a chat's first
   * line (see `BuildContextOptions.purpose`).
   */
  purpose?: 'turn' | 'bid' | 'opening'
  /** The storyteller bid or plan section, appended as the last trailing section. */
  storytellerSection?: string
  /**
   * A rebuild of a turn already built once (the text-tool retry): the first
   * build's `builtContext.transcript`, so the rebuild's gates and cadences
   * decide as the first build's did. See `BuildContextOptions.transcript`.
   */
  transcript?: TurnTranscript
  /**
   * Swipe re-apply: the message being re-rolled plus every id in its swipe
   * group. Passed through to `buildContext`, where it makes the inform block
   * carry the rows those generations consumed and no pending row at all.
   * Undefined for every ordinary turn.
   */
  regenerationOfMessageIds?: string[]
}

/**
 * Result of context building
 */
export interface MessageContextResult {
  builtContext: BuiltContext
  formattedMessages: Array<{
    role: string
    content: string
    attachments?: unknown[]
    name?: string
    thoughtSignature?: string
    toolCallId?: string
    toolCalls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>
  }>
  isInitialMessage: boolean
  /** What the background compression pass summarises for this seat. */
  seatConversation: SeatConversation
}

/**
 * File processing result
 */
export interface FileProcessingResult {
  attachedFiles: AttachedFile[]
  fileAttachments: Awaited<ReturnType<typeof loadChatFilesForLLM>>
  fallbackResults: FallbackResult[]
  messageContentPrefix: string
  attachmentsToSend: Awaited<ReturnType<typeof loadChatFilesForLLM>>
}

/**
 * The operator's uploads named by a send, as the chat's own stored files: only
 * ids that name a link filed for this chat (a subject of the link, what
 * `files.linkedTo` held; refactor 4.17 Phase 8) count, so a stale or foreign id
 * is dropped rather than linked to the new message. A send names its uploads by
 * link id (`linkIds`, asserted by the send routes).
 */
export async function findAttachedFiles(
  repos: ReturnType<typeof getRepositories>,
  chatId: string,
  fileIds?: string[]
): Promise<AttachedFile[]> {
  if (!fileIds || fileIds.length === 0) return []
  const chatFiles = await findStoredFilesBySubject(chatId, repos)
  const requested = new Set(fileIds)
  // In the order the chat's files were filed, as the row read listed them.
  const attached = chatFiles
    .filter(record => requested.has(record.linkId))
    .map(record => ({
      id: record.linkId,
      filepath: `api/files/${record.linkId}`,
      filename: storedFileNameOf(record.link),
      mimeType: storedMimeTypeOf(record.link),
      size: record.link.fileSizeBytes,
    }))
  logger.debug('Attached files found for the turn', {
    chatId,
    requested: fileIds.length,
    filedForChat: chatFiles.length,
    found: attached.length,
  })
  return attached
}

/**
 * One turn's loaded attachments made ready for a request: images tagged as
 * this turn's uploads and passed on whole (`applyImageTransportBudget` decides
 * capability, count and bytes for them once, on the final array, for whichever
 * profile is called); everything else decided here — text inlined into the
 * user's own message, a natively supported type kept, a failed fallback
 * dropped rather than tripping the provider's rejection.
 *
 * The Salon's `loadAndProcessFiles` and the Brahma Console both call it.
 */
export async function prepareTurnAttachments(
  fileAttachments: Awaited<ReturnType<typeof loadChatFilesForLLM>>,
  args: {
    connectionProfile: ConnectionProfile
    repos: ReturnType<typeof getRepositories>
    userId: string
    chatId: string
    /** The file's metadata, for the fallback (defaults to the attachment itself). */
    metadataFor?: (fileAttachment: Awaited<ReturnType<typeof loadChatFilesForLLM>>[number], index: number) => AttachedFile | undefined
    /** Epoch ms the images are tagged with (default now). */
    uploadedAt?: number
    /** This turn's uploads (default) or an earlier turn's, carried again. */
    origin?: 'upload' | 'rehydrated'
  },
): Promise<{
  attachmentsToSend: Awaited<ReturnType<typeof loadChatFilesForLLM>>
  fallbackResults: FallbackResult[]
  messageContentPrefix: string
}> {
  const fallbackResults: FallbackResult[] = []
  let messageContentPrefix = ''
  const uploadedAt = args.uploadedAt ?? Date.now()
  const attachmentsToSend: typeof fileAttachments = []

  for (let i = 0; i < fileAttachments.length; i++) {
    const fileAttachment = fileAttachments[i]

    if (isImageFile(fileAttachment.mimeType)) {
      attachmentsToSend.push(
        tagForTransport(fileAttachment, { origin: args.origin ?? 'upload', createdAt: uploadedAt, describable: true }),
      )
      continue
    }

    const fileMetadata: AttachedFile = args.metadataFor?.(fileAttachment, i) ?? {
      id: fileAttachment.id,
      filepath: fileAttachment.filepath ?? `/api/v1/files/${fileAttachment.id}`,
      filename: fileAttachment.filename,
      mimeType: fileAttachment.mimeType,
      size: fileAttachment.size,
    }

    const fallbackResult = await processFileAttachmentFallback(
      fileMetadata,
      fileAttachment,
      args.connectionProfile,
      args.repos,
      args.userId,
      { chatId: args.chatId }
    )

    fallbackResults.push(fallbackResult)

    // Add fallback content to message prefix
    const fallbackPrefix = formatFallbackAsMessagePrefix(fallbackResult)
    if (fallbackPrefix) {
      messageContentPrefix += fallbackPrefix
    }

    // Keep the attachment only when the provider natively supports it
    // (processFileAttachmentFallback returns type 'unsupported' with no error
    // in that case). A text result replaces the attachment with prefix text;
    // 'unsupported' with an error means fallback was attempted and failed —
    // sending the raw bytes anyway would just trip the provider's rejection.
    if (fallbackResult.type === 'unsupported' && !fallbackResult.error) {
      attachmentsToSend.push(fileAttachment)
    }
  }

  return { attachmentsToSend, fallbackResults, messageContentPrefix }
}

/**
 * Load and process attached files for a message
 */
export async function loadAndProcessFiles(
  repos: ReturnType<typeof getRepositories>,
  chatId: string,
  userId: string,
  connectionProfile: ConnectionProfile,
  fileIds?: string[]
): Promise<FileProcessingResult> {
  if (!fileIds || fileIds.length === 0) {
    return {
      attachedFiles: [],
      fileAttachments: [],
      fallbackResults: [],
      messageContentPrefix: '',
      attachmentsToSend: [],
    }
  }

  const attachedFiles = await findAttachedFiles(repos, chatId, fileIds)

  // Load file data for LLM with provider-aware image resizing
  const fileAttachments = await loadChatFilesForLLM(
    attachedFiles.map(f => f.id),
    { provider: connectionProfile.provider }
  )

  const { attachmentsToSend, fallbackResults, messageContentPrefix } = await prepareTurnAttachments(
    fileAttachments,
    {
      connectionProfile,
      repos,
      userId,
      chatId,
      metadataFor: (fileAttachment, i) => attachedFiles.find(f => f.id === fileAttachment.id) ?? attachedFiles[i],
    },
  )

  return {
    attachedFiles,
    fileAttachments,
    fallbackResults,
    messageContentPrefix,
    attachmentsToSend,
  }
}

/**
 * Walk the tail of existingMessages and collect Lantern-image file IDs that
 * the given character has not yet seen, so they can be loaded as vision
 * content on the character's next LLM turn. A Lantern image is any image
 * file ID attached to an ASSISTANT-role message (story background, avatar
 * regeneration, or a `generate_image` tool invocation — all three pipelines
 * write the announcement through postLanternImageNotification).
 *
 * The walk stops at the character's own most recent ASSISTANT message —
 * anything older than that was already surfaced on a previous turn and
 * must not be re-delivered. A `historyCutoff` (ISO timestamp) can be
 * supplied for a joining character with no history access; images older
 * than the cutoff are skipped even on the character's first turn.
 *
 * `lookback` caps how many ASSISTANT messages we scan before giving up
 * (safety bound for very long chats).
 *
 * Returns file IDs in chronological order (oldest first), deduped.
 *
 * Exported for unit testing.
 */
export function collectLanternImageFileIdsForCharacter(
  existingMessages: Array<{ type: string; role?: string; attachments?: string[] | null; participantId?: string | null; createdAt?: string }>,
  characterParticipantId: string,
  isMultiCharacter: boolean,
  historyCutoff: string | null,
  lookback: number,
): string[] {
  const collected: string[] = []
  const seen = new Set<string>()
  let scanned = 0
  for (let i = existingMessages.length - 1; i >= 0 && scanned < lookback; i--) {
    const msg = existingMessages[i]
    if (msg.type !== 'message' || msg.role !== 'ASSISTANT') continue

    const atts = msg.attachments
    const hasAttachments = Array.isArray(atts) && atts.length > 0

    // Anything older than the character's own previous turn was already
    // delivered, so we stop the walk there.
    if (isCharactersOwnPriorResponse(msg, characterParticipantId, isMultiCharacter)) break

    scanned++

    if (!hasAttachments) continue

    // History-access guard: a participant joining mid-chat without history
    // access must not see images from before they joined.
    if (historyCutoff && msg.createdAt && msg.createdAt < historyCutoff) continue

    for (const fileId of atts!) {
      if (typeof fileId === 'string' && !seen.has(fileId)) {
        seen.add(fileId)
        collected.push(fileId)
      }
    }
  }
  return collected.reverse()
}

/**
 * Has this ASSISTANT message been authored by the character we are building
 * context for? Both attachment walkers stop there: anything older was already
 * delivered on a previous turn and must not be re-sent.
 *
 * Multi-character chats set `participantId` on every character response, while
 * Staff notifications leave it null — a direct id match is enough. Single-
 * character chats don't populate participantId on character responses, so we
 * fall back to the structural signal: Staff image notifications always carry
 * attachments and character responses never do, so an ASSISTANT message
 * without attachments is the character's own prior turn.
 */
function isCharactersOwnPriorResponse(
  msg: { attachments?: string[] | null; participantId?: string | null },
  characterParticipantId: string,
  isMultiCharacter: boolean,
): boolean {
  if (isMultiCharacter) return msg.participantId === characterParticipantId
  return !(Array.isArray(msg.attachments) && msg.attachments.length > 0)
}

/**
 * The USER-side counterpart of `collectLanternImageFileIdsForCharacter`: walk
 * the tail of existingMessages and collect the attachments the *human* shared
 * that this character has not yet been shown.
 *
 * Bug 121. A file the user attaches is expanded into prompt text (or carried
 * as raw bytes) at request-assembly time by `loadAndProcessFiles`, from the
 * `fileIds` on that one HTTP request, and the expansion is never written down
 * — `chat_messages` keeps the user's typed words and a pointer. The second
 * character to speak in a multi-character turn is a fresh request with no
 * `fileIds`, assembling context from those rows, so it received the typed
 * words alone: in the reported scene a 29 KB transcript reached 1 of 13 model
 * calls while the attachment chip sat in the UI telling the user otherwise.
 * The Lantern walk could not cover it, because its first filter is
 * `role !== 'ASSISTANT'` and a user upload is a USER-role message.
 *
 * Returns rows in chronological order so the caller can splice each file back
 * in at the message that carried it, rather than restating it at the tail.
 * The same "stop at the character's own prior response" rule bounds the walk
 * and bounds what it re-sends: a character is shown a given attachment once,
 * on its first turn after the upload, and never again.
 *
 * `historyCutoff` (ISO timestamp) excludes uploads older than a joining
 * character's arrival; `lookback` caps the scan for very long chats.
 *
 * Exported for unit testing.
 */
export function collectUnseenUserAttachmentsForCharacter(
  existingMessages: Array<{ type: string; role?: string; id?: string; attachments?: string[] | null; participantId?: string | null; createdAt?: string; systemSender?: string | null }>,
  characterParticipantId: string,
  isMultiCharacter: boolean,
  historyCutoff: string | null,
  lookback: number,
): Array<{ messageId: string; fileIds: string[] }> {
  const collected: Array<{ messageId: string; fileIds: string[] }> = []
  const seen = new Set<string>()
  let scanned = 0

  for (let i = existingMessages.length - 1; i >= 0 && scanned < lookback; i--) {
    const msg = existingMessages[i]
    if (msg.type !== 'message') continue

    if (msg.role === 'ASSISTANT') {
      if (isCharactersOwnPriorResponse(msg, characterParticipantId, isMultiCharacter)) break
      scanned++
      continue
    }

    if (msg.role !== 'USER') continue
    scanned++

    const atts = msg.attachments
    if (!Array.isArray(atts) || atts.length === 0) continue
    if (!msg.id) continue

    // A joining participant without history access must not see uploads from
    // before they arrived — symmetric with the Lantern walk's own guard.
    if (historyCutoff && msg.createdAt && msg.createdAt < historyCutoff) continue

    const fileIds = atts.filter((id): id is string => typeof id === 'string' && !seen.has(id))
    if (fileIds.length === 0) continue
    for (const id of fileIds) seen.add(id)
    collected.push({ messageId: msg.id, fileIds })
  }

  return collected.reverse()
}

/**
 * Is a description of this image on file, so that describing it past the
 * request budget costs no vision call? Mirrors the reuse check in
 * `generateImageDescription`: a generated image's (revised) prompt, or a
 * stored caption. The id is a link: its meta holds the generation record and
 * the link (or an older file's row) its caption
 * (`findPersistedImageDescription`). Never throws.
 */
async function hasPersistedImageDescription(
  repos: ReturnType<typeof getRepositories>,
  fileId: string,
): Promise<boolean> {
  try {
    const persisted = await findPersistedImageDescription(fileId, repos)
    logger.debug('Persisted-description probe', { fileId, found: persisted?.source ?? null })
    return !!persisted
  } catch (err) {
    logger.debug('Persisted-description probe failed; treating the image as not describable', {
      fileId,
      error: getErrorMessage(err),
    })
    return false
  }
}

/**
 * How far back either attachment walk will look for a user upload the
 * character has not seen. The real bound is the character's own previous turn;
 * this is the safety cap for a very long chat, or a character that has never
 * spoken and so has no previous turn to stop at.
 */
const USER_ATTACHMENT_LOOKBACK = 20

/**
 * Load the user uploads a character has not yet been shown and turn them back
 * into prompt content. See `collectUnseenUserAttachmentsForCharacter` and bug
 * 121 for why this is a read-side derivation rather than a stored body.
 *
 * Returns the text to splice in ahead of each carrying message, keyed by that
 * message's row id, plus any raw attachments the provider takes natively
 * (images on a vision profile) for the caller to anchor the usual way.
 *
 * Never throws: an unreadable file leaves the turn exactly as it was before
 * this existed.
 *
 * Exported for unit testing.
 */
export async function rehydrateUserAttachments(args: {
  messages: Array<{ type: string; role?: string; id?: string; content?: string; attachments?: string[] | null; participantId?: string | null; createdAt?: string }>
  characterParticipantId?: string
  isMultiCharacter: boolean
  historyCutoff: string | null
  connectionProfile: ConnectionProfile
  repos: ReturnType<typeof getRepositories>
  userId: string
  chatId: string
}): Promise<{ rehydratedContentByMessageId: Map<string, string>; rehydratedAttachmentsToKeep: unknown[] }> {
  const rehydratedContentByMessageId = new Map<string, string>()
  const rehydratedAttachmentsToKeep: unknown[] = []
  const { characterParticipantId } = args
  if (!characterParticipantId) return { rehydratedContentByMessageId, rehydratedAttachmentsToKeep }

  try {
    const unseen = collectUnseenUserAttachmentsForCharacter(
      args.messages,
      characterParticipantId,
      args.isMultiCharacter,
      args.historyCutoff,
      USER_ATTACHMENT_LOOKBACK,
    )
    if (unseen.length === 0) return { rehydratedContentByMessageId, rehydratedAttachmentsToKeep }

    const repos = args.repos ?? getRepositories()
    let charactersUsed = 0
    const carriedAt = new Map<string, number>()
    for (const m of args.messages) {
      if (m.id && m.createdAt) carriedAt.set(m.id, Date.parse(m.createdAt) || 0)
    }

    for (const { messageId, fileIds } of unseen) {
      const loaded = await loadChatFilesForLLM(fileIds, { provider: args.connectionProfile.provider })
      let prefix = ''

      for (const fileAttachment of loaded) {
        // Images go on whole, tagged; `applyImageTransportBudget` decides
        // capability, count and bytes for them on the final array (an image
        // the profile cannot read is described there, at the anchor).
        if (isImageFile(fileAttachment.mimeType)) {
          rehydratedAttachmentsToKeep.push(
            tagForTransport(fileAttachment, {
              origin: 'rehydrated',
              createdAt: carriedAt.get(messageId) ?? 0,
              describable: true,
            }),
          )
          continue
        }

        const fallbackResult = await processFileAttachmentFallback(
          {
            id: fileAttachment.id,
            filepath: fileAttachment.filepath ?? `/api/v1/files/${fileAttachment.id}`,
            filename: fileAttachment.filename,
            mimeType: fileAttachment.mimeType,
            size: fileAttachment.size,
          },
          fileAttachment,
          args.connectionProfile,
          repos,
          args.userId,
          { chatId: args.chatId },
        )

        // Mirror the `loadAndProcessFiles` filter: keep the raw bytes only
        // when the provider takes them natively. A failed fallback drops the
        // file rather than tripping the provider's refusal.
        if (fallbackResult.type === 'unsupported') {
          if (!fallbackResult.error) rehydratedAttachmentsToKeep.push(fileAttachment)
          continue
        }

        // No size cap (bug 259): the first character to answer is handed
        // every file whole by `loadAndProcessFiles`, and each later one must
        // see exactly what it saw. `buildContext` budgets the result like any
        // other message body.
        const text = formatFallbackAsMessagePrefix(fallbackResult)
        if (!text) continue
        charactersUsed += text.length
        prefix += text
      }

      if (prefix) rehydratedContentByMessageId.set(messageId, prefix)
    }

    if (rehydratedContentByMessageId.size > 0 || rehydratedAttachmentsToKeep.length > 0) {
      logger.debug('Re-hydrated user attachments from history', {
        messagesExpanded: rehydratedContentByMessageId.size,
        rawAttachmentsKept: rehydratedAttachmentsToKeep.length,
        charactersUsed,
        characterParticipantId,
      })
    }
  } catch (err) {
    logger.warn('Failed to re-hydrate user attachments from history', {
      error: getErrorMessage(err),
      characterParticipantId,
    })
  }

  return { rehydratedContentByMessageId, rehydratedAttachmentsToKeep }
}

/**
 * Hand over the documents a `#` reference pointed at, for a seat that cannot
 * open them itself: each is loaded through the file-attachment path
 * (`loadChatFilesForLLM`, which reads a store file by its link id) and made
 * ready the way an upload is (`prepareTurnAttachments`) — text inlined ahead of
 * the message that pointed at it, an image tagged for the transport budget, a
 * type the provider takes natively kept whole.
 *
 * Returns the text for the message being sent now, the text for each carrying
 * message already in history (keyed by row id), and the raw attachments to
 * anchor the usual way. Never throws: a document that cannot be loaded is
 * logged and left out.
 *
 * Exported for unit testing.
 */
export async function attachDocReferences(args: {
  toAttach: ReadonlyArray<{ messageId: string | null; reference: ResolvedDocReference }>
  connectionProfile: ConnectionProfile
  repos: ReturnType<typeof getRepositories>
  userId: string
  chatId: string
}): Promise<{ newMessagePrefix: string; prefixByMessageId: Map<string, string>; attachmentsToKeep: unknown[] }> {
  const prefixByMessageId = new Map<string, string>()
  const attachmentsToKeep: unknown[] = []
  let newMessagePrefix = ''

  for (const { messageId, reference } of args.toAttach) {
    try {
      const loaded = await loadChatFilesForLLM([reference.linkId], { provider: args.connectionProfile.provider })
      if (loaded.length === 0) {
        logger.warn('[DocRefs] A referenced document could not be loaded for attachment; skipping it', {
          chatId: args.chatId,
          uri: reference.uri,
          linkId: reference.linkId,
        })
        continue
      }
      const prepared = await prepareTurnAttachments(loaded, {
        connectionProfile: args.connectionProfile,
        repos: args.repos,
        userId: args.userId,
        chatId: args.chatId,
        origin: messageId === null ? 'upload' : 'rehydrated',
      })
      attachmentsToKeep.push(...prepared.attachmentsToSend)
      if (prepared.messageContentPrefix) {
        if (messageId === null) newMessagePrefix += prepared.messageContentPrefix
        else prefixByMessageId.set(messageId, (prefixByMessageId.get(messageId) ?? '') + prepared.messageContentPrefix)
      }
      logger.debug('[DocRefs] Attached a referenced document', {
        chatId: args.chatId,
        uri: reference.uri,
        linkId: reference.linkId,
        inlinedCharacters: prepared.messageContentPrefix.length,
        rawAttachmentsKept: prepared.attachmentsToSend.length,
        onNewUserMessage: messageId === null,
      })
    } catch (err) {
      logger.warn('[DocRefs] Failed to attach a referenced document; skipping it', {
        chatId: args.chatId,
        uri: reference.uri,
        linkId: reference.linkId,
        error: getErrorMessage(err),
      })
    }
  }

  return { newMessagePrefix, prefixByMessageId, attachmentsToKeep }
}

/**
 * Render the content string for a single TOOL message in the outgoing context.
 *
 * A TOOL message's result body is elided once `verbatimTurns` ASSISTANT
 * messages follow it: the raw payload becomes a compact stub. Counting
 * ASSISTANT messages is the turn proxy agreed for both interactive (≈1 per
 * turn) and autonomous (all-ASSISTANT) rooms. The window is the responding
 * profile's `toolResultVerbatimTurns` (resolved by the caller through
 * `resolveToolResultVerbatimTurns`); `0` never elides.
 *
 * @param toolData   Parsed tool payload ({ toolName|tool, result, arguments, … })
 * @param assistantAfter  Number of ASSISTANT messages that follow this TOOL msg
 *                         in the filtered sequence.
 * @param verbatimTurns   Turns a result stays in full; 0 = never elide.
 * @param ranBy           The other character who ran the tool, when the reader
 *                         did not: without the name a model takes the result
 *                         for its own work.
 * @returns          Formatted content string, role will be USER in the output.
 */
function renderToolResultContent(
  toolData: { toolName?: string; tool?: string; result?: unknown; arguments?: unknown },
  assistantAfter: number,
  verbatimTurns: number,
  ranBy?: string,
): string {
  // Readers of the frame find its end at the first `]` on the line.
  const runner = ranBy?.replace(/[[\]\s]+/g, ' ').trim()
  const toolName = `${toolData.toolName || toolData.tool || 'Unknown'}${runner ? `, run by ${runner}` : ''}`
  if (verbatimTurns > 0 && assistantAfter >= verbatimTurns) {
    // Elide: include compact argument summary so context is not opaque.
    let compactArgs = ''
    if (toolData.arguments !== undefined && toolData.arguments !== null) {
      try {
        const raw = JSON.stringify(toolData.arguments)
        compactArgs = truncateText(raw, 200)
      } catch {
        compactArgs = truncateText(String(toolData.arguments), 200, { ellipsis: '' })
      }
    }
    return `[Tool Result: ${toolName}] (args: ${compactArgs}) — result elided (>${verbatimTurns} turns old); call again to re-read.`
  }
  const resultText = toolData.result !== undefined && toolData.result !== null && toolData.result !== ''
    ? String(toolData.result)
    : 'No result'
  return `[Tool Result: ${toolName}]\n${resultText}`
}

/** A tool result is sent in the user's role; the user did not say it. */
const TOOL_RESULT_SPEAKER = 'System'

/**
 * Build conversation messages for context.
 *
 * `toolResultVerbatimTurns` is how many turns a tool result is sent in full
 * before it is elided (0 = never); callers pass the responding profile's
 * value from `resolveToolResultVerbatimTurns`, and it defaults to the
 * documented default when omitted.
 *
 * With `reader`, a tool result that another seat's character ran names that
 * character, by the name it went by then.
 */
export function buildConversationMessages(
  existingMessages: Array<{ type: string; role?: string; content?: string; id?: string; thoughtSignature?: string | null; participantId?: string | null; targetParticipantIds?: string[] | null; createdAt?: string; speaker?: string; drewOnClosedFile?: boolean | null }>,
  isMultiCharacter: boolean,
  toolResultVerbatimTurns: number = DEFAULT_TOOL_RESULT_VERBATIM_TURNS,
  reader?: { participantId: string; names: SpeakerNames },
): {
  conversationMessages: Array<{ role: string; content: string; id?: string; thoughtSignature?: string | null; participantId?: string | null; targetParticipantIds?: string[] | null; createdAt?: string; speaker?: string; drewOnClosedFile?: true }>
  messagesWithParticipants?: MessageWithParticipant[]
} {
  // Filtered sequence: only type=message, roles USER/ASSISTANT/TOOL.
  const filtered = existingMessages.filter(msg => {
    if (msg.type !== 'message') return false
    const role = msg.role
    return role === 'USER' || role === 'ASSISTANT' || role === 'TOOL'
  })

  // Compute assistantAfter[i] — the number of ASSISTANT-role messages that
  // appear after filtered[i]. One O(n) reverse pass; TOOL messages are NOT in
  // the turn partition so counting ASSISTANT-after is the agreed turn proxy
  // for both interactive (≈1 per turn) and autonomous (all-ASSISTANT) rooms.
  const assistantAfter: number[] = new Array(filtered.length).fill(0)
  let trailingAssistants = 0
  for (let i = filtered.length - 1; i >= 0; i--) {
    assistantAfter[i] = trailingAssistants
    if (filtered[i].role === 'ASSISTANT') trailingAssistants++
  }

  const ranByAnother = (msg: { participantId?: string | null; createdAt?: string }): string | undefined =>
    reader && msg.participantId && msg.participantId !== reader.participantId
      ? nameInForce(reader.names, msg.participantId, msg.createdAt)
      : undefined

  // Map to output shape, using renderToolResultContent for TOOL messages.
  const conversationMessages = filtered
    .map((msg, i) => {
      if (msg.role === 'TOOL') {
        try {
          const toolData = JSON.parse(msg.content || '{}')
          return {
            role: 'USER' as const,
            content: renderToolResultContent(toolData, assistantAfter[i], toolResultVerbatimTurns, ranByAnother(msg)),
            id: msg.id,
            speaker: TOOL_RESULT_SPEAKER,
            // Recall does not search on it.
            ...(msg.drewOnClosedFile ? { drewOnClosedFile: true as const } : {}),
          }
        } catch {
          return null
        }
      }

      return {
        role: msg.role as string,
        content: msg.content as string,
        id: msg.id,
        thoughtSignature: msg.role === 'ASSISTANT' ? msg.thoughtSignature : undefined,
        // Who said it and who it was for: recall's transcripts read only
        // what the responding seat could hear (a whisper to another seat
        // is not theirs to search on).
        ...(msg.participantId ? { participantId: msg.participantId } : {}),
        ...(msg.targetParticipantIds?.length ? { targetParticipantIds: msg.targetParticipantIds } : {}),
        // When it was said: a line carries the name its seat went by then.
        ...(msg.createdAt ? { createdAt: msg.createdAt } : {}),
        ...(msg.speaker ? { speaker: msg.speaker } : {}),
        ...(msg.drewOnClosedFile ? { drewOnClosedFile: true as const } : {}),
      }
    })
    .filter((msg): msg is NonNullable<typeof msg> => msg !== null)

  // Build messages with participant info for multi-character context
  let messagesWithParticipants: MessageWithParticipant[] | undefined

  if (isMultiCharacter) {
    messagesWithParticipants = filtered
      .map((msg, i) => {
        if (msg.role === 'TOOL') {
          try {
            const toolData = JSON.parse(msg.content || '{}')
            return {
              role: 'USER' as const,
              content: renderToolResultContent(toolData, assistantAfter[i], toolResultVerbatimTurns, ranByAnother(msg)),
              id: msg.id,
              createdAt: msg.createdAt,
              participantId: null,
              speaker: TOOL_RESULT_SPEAKER,
            }
          } catch {
            return null
          }
        }

        return {
          role: msg.role as string,
          content: msg.content as string,
          id: msg.id,
          thoughtSignature: msg.role === 'ASSISTANT' ? msg.thoughtSignature : undefined,
          participantId: msg.participantId,
          targetParticipantIds: (msg as any).targetParticipantIds || null,
          createdAt: msg.createdAt,
          ...(msg.speaker ? { speaker: msg.speaker } : {}),
        }
      })
      .filter((msg): msg is NonNullable<typeof msg> => msg !== null)
  }

  return { conversationMessages, messagesWithParticipants }
}

/**
 * Whisper-role normalization. Staff messages (`systemSender` set) are
 * stored as `role: ASSISTANT` because that's how the Salon UI groups them
 * — but for the LLM they are external annotations to the character, not
 * the character's own speech. Two reasons to re-role them as USER here:
 *
 *   1. Conceptual: the Librarian filing a document, the Host noting the
 *      time, Prospero summarising a project — these are inputs *to* the
 *      character, not utterances *from* it.
 *   2. Practical: Anthropic Sonnet 4.6 rejects requests whose final
 *      message is `role: assistant` with "This model does not support
 *      assistant message prefill. The conversation must end with a user
 *      message." Any chat where a character's response failed and then
 *      synthetic whispers accumulated (Lantern image generation,
 *      memory recap, host event, etc.) ends with assistant-role whispers
 *      at the tail and 400s on the next turn.
 *
 * Exception: whispers that carry attachments stay as `role: ASSISTANT`.
 * `collectLanternImageFileIdsForCharacter` discriminates Lantern-published
 * images structurally as "assistant + attachments" — re-roling those
 * would break the image walker. The whispers we actually need to flip
 * (host, prospero, librarian-no-attach, commonplace) have no attachments,
 * so this carve-out is naturally safe for the prefill-error fix.
 *
 * The opaque-anywhere body swap rides on the same map: where systemSender
 * is set and isOpaqueAnywhere is on, the persona-free `opaqueContent`
 * body replaces `content`. The systemSender field is cleared because no
 * downstream consumer in the LLM-bound path reads it (the field never
 * reaches the wire).
 *
 * Non-whisper messages (`systemSender` null/undefined) pass through
 * untouched. Exported for unit testing.
 */
export function normalizeWhisperRoles<
  T extends {
    role?: string
    content?: string
    opaqueContent?: string | null
    attachments?: string[] | null
    systemSender?: string | null
    systemKind?: string | null
    speaker?: string
  }
>(messages: T[], isOpaqueAnywhere: boolean): T[] {
  return messages.map(m => {
    if (!m.systemSender) return m
    const hasAttachments = Array.isArray(m.attachments) && m.attachments.length > 0
    const body = isOpaqueAnywhere ? (m.opaqueContent ?? m.content) : m.content
    return {
      ...m,
      systemSender: null,
      // The last place that knows that no seat said it: a transcript would take the
      // new role for the user's, or an attachment's for a character's (#1587).
      speaker: transcriptLineLabel({ role: 'system', content: '', systemSender: m.systemSender, systemKind: m.systemKind }, new Map()),
      role: hasAttachments ? (m.role ?? 'ASSISTANT') : 'USER',
      content: body,
    }
  })
}

/**
 * Pick the message that image attachments (and the Lantern description
 * prefix) should ride on.
 *
 * Bug 95: this used to be "the last message, if it happens to be role user".
 * Staff whispers format as `role: user` and routinely accumulate after the
 * human's turn — a Host timestamp, a Prospero context memorandum, a
 * connection-profile-change bubble — so on any regenerate or swipe the picture
 * was stapled to "Abigail's current response model is now …" while the
 * Librarian's announcement was telling the model the bytes rode with the
 * user's message. Worse, after a tool call the tail isn't role user at all,
 * and the attachments were dropped on the floor without a word.
 *
 * Preference order:
 *  1. the message flagged as *this* turn's user input (`metadata.isUserTurn`),
 *     set by the context manager where `newUserMessage` is appended;
 *  2. the last `role: user` message whose source row was a genuine human turn
 *     — the regenerate/swipe case, where there is no new user message and the
 *     human's words are already in history;
 *  3. the last `role: user` message of any kind. This is the old behaviour,
 *     kept as a floor: a context shape we haven't anticipated should still
 *     deliver the bytes *somewhere* rather than silently discard them.
 *
 * Returns -1 when there is no user-role message at all, which the caller logs
 * — the attachments genuinely cannot be delivered in that shape.
 *
 * Exported for unit testing.
 */
export function selectAttachmentAnchorIndex(
  contextMessages: Array<{ role: string; metadata?: { messageId?: string; isUserTurn?: boolean } }>,
  userTurnMessageIds: ReadonlySet<string>
): number {
  for (let i = contextMessages.length - 1; i >= 0; i--) {
    if (contextMessages[i].metadata?.isUserTurn) return i
  }
  for (let i = contextMessages.length - 1; i >= 0; i--) {
    const id = contextMessages[i].metadata?.messageId
    if (contextMessages[i].role === 'user' && id && userTurnMessageIds.has(id)) return i
  }
  for (let i = contextMessages.length - 1; i >= 0; i--) {
    if (contextMessages[i].role === 'user') return i
  }
  return -1
}

// The multi-character turn anchor lives in lib/chat/multi-character-anchor.ts
// so the failover service can re-anchor a substitute without importing this module (#217).
export { GROUP_SCENE_DISCIPLINE, applyMultiCharacterTurnAnchor } from '@/lib/chat/multi-character-anchor'
import { applyMultiCharacterTurnAnchor, multiCharacterAnchorTokens } from '@/lib/chat/multi-character-anchor'
import { isGroupChat } from '@/lib/chat/turn-manager'

/**
 * Record-only: a transcript row that exists for the operator and must never
 * reach a model. Three kinds qualify, for different reasons.
 *
 * 1. **Persisted Commonplace Book whispers.** Recall is recomputed per turn and
 *    inlined into the new user message body, so past whispers piling up across
 *    turns would only bloat the window with stale recall. EXCEPTION: the
 *    `relevant-conversations` kind (posted on each summary fold) is NOT
 *    recomputed per turn and intentionally persists, so it is kept and reaches
 *    the LLM like any other persistent Staff whisper.
 *
 * 2. **The `inform` record.** A Host message documenting an out-of-character
 *    passage the operator handed a seat. The passage itself is delivered as its
 *    own system block by `buildInformBlock`; the record is bookkeeping, and
 *    letting it through would deliver the same words twice, to everyone,
 *    forever. It wears `role: 'ASSISTANT'`, so a role filter alone lets it past
 *    — this predicate is what stops it.
 *
 * 3. **The Host's "spoken of" introductions** (`isOffSceneMentionIntroduction`).
 *    Absent people now reach the model through the referent ledger's trailing
 *    section, card and all, on every turn they are named. Left in the history,
 *    the card landed between a line and the reply that leaned on it ("…how
 *    she documents." / Greg's card / "When she's not scolding Vergil") and the
 *    pronoun lost its antecedent. Left-behind notices are not records.
 *
 * Deliberately blind to system transparency, roster size and whether the turn
 * is a fresh generation or a swipe: every generation routes through
 * `buildMessageContext`, and there is exactly one call site
 * (`seatReadableRows`), so there is no dimension along which a record could
 * slip through on one path and not another.
 */
export function isRecordOnlyMessage(
  m: { systemSender?: string | null; systemKind?: string | null; content?: string | null },
): boolean {
  if (m.systemKind === 'inform') return true
  if (isOffSceneMentionIntroduction(m)) return true
  return m.systemSender === 'commonplaceBook' && m.systemKind !== 'relevant-conversations'
}

/** The fields of a stored row that say who may read it. */
type StoredRow = {
  id?: string
  role?: string
  attachments?: string[] | null
  swipeGroupId?: string | null
  swipeIndex?: number | null
  systemSender?: string | null
  systemKind?: string | null
  content?: string | null
  participantId?: string | null
  targetParticipantIds?: string[] | null
}

/**
 * What a model reads where the operator sent files and no words (#1094). The
 * row is stored with an empty body, and a provider refuses an empty message;
 * without a body the line would also lose its whisper mark.
 */
function withWordlessPostBody<T extends StoredRow>(row: T): T {
  const count = row.attachments?.length ?? 0
  if (row.role !== 'USER' || row.systemSender || count === 0 || row.content?.trim()) return row
  return { ...row, content: count === 1 ? '[Shared a file without a message.]' : `[Shared ${count} files without a message.]` }
}

/**
 * The stored rows a seat may read: of a regenerated reply the newest version
 * only, no record-only rows, and no whisper the seat is not a party to.
 * Operator-only Prospero runs (run-tool with `private: true`) target the
 * userId, so no seat ever matches and they are left out of every context.
 * A post of files alone is given a body here, for the turn and the compression
 * look-up alike.
 *
 * Where the chat begins for the seat (`historyCutFor`) is applied after this:
 * the turn needs the earlier rows too, to tell a newcomer from a new chat.
 */
export function seatReadableRows<T extends StoredRow>(
  stored: readonly T[],
  participantId: string | undefined,
): T[] {
  const spoken = withoutSupersededSwipes(stored).filter(m => !isRecordOnlyMessage(m)).map(withWordlessPostBody)
  return participantId ? filterWhisperMessages(spoken, participantId) : spoken
}

/** A seat's conversation, as compression counts and summarises it. */
export interface SeatConversation {
  messages: CompressibleMessage[]
  /**
   * What the seat could read when this was taken. A stored summary made under
   * another scope is not this seat's to read, or was counted over other rows.
   * The leading number changes when the rule for the rows does, or for their labels.
   */
  scope: string
}

const SEAT_CONVERSATION_RULE = 6

/**
 * The visible conversation of a {@link readSeat}, from the seat's history cut on. The
 * background compression pass is given this, and the look-up of its stored summary
 * compares this: read in two ways, no summary would ever be found as it was left.
 */
export function buildSeatConversation(seat: SeatReading, toolResultVerbatimTurns?: number): SeatConversation {
  const { historyCut, factRowIds, snapshotRowIds } = seat
  const rows = filterMessagesByHistoryAccess(
    seat.rows.map(m => ({ ...m, isEstablishedFact: !!m.id && factRowIds.has(m.id) })),
    historyCut,
  )
  const { conversationMessages } = buildConversationMessages(rows, false, toolResultVerbatimTurns)
  // A result is cut short as the chat goes on, and the row it is of has not changed.
  const unelided = conversationMessages.some(m => m.speaker === TOOL_RESULT_SPEAKER)
    ? buildConversationMessages(rows, false, 0).conversationMessages
    : conversationMessages
  const messages: CompressibleMessage[] = []
  conversationMessages.forEach((m, i) => {
    const line = toVisibleConversationMessage(m)
    if (!line) return
    messages.push({
      ...line,
      ...(unelided[i].content === m.content ? {} : { unelidedContent: unelided[i].content }),
      ...(m.id && snapshotRowIds.has(m.id) ? { isSnapshot: true } : {}),
    })
  })
  return { messages, scope: `${SEAT_CONVERSATION_RULE}:${historyCut ?? 'all'}` }
}

/** The ids of the rows that are established facts, read before roles are normalized. */
export function establishedFactRowIds(rows: ReadonlyArray<StoredRow & { isEstablishedFact?: boolean | null }>): Set<string> {
  return new Set(rows.filter(m => m.id && isEstablishedFact(m)).map(m => m.id as string))
}

/** A stored row as a turn reads it. */
type StoredTurnRow = { type: string; role?: string; content?: string; opaqueContent?: string | null; id?: string; swipeGroupId?: string | null; swipeIndex?: number | null; thoughtSignature?: string | null; participantId?: string | null; targetParticipantIds?: string[] | null; createdAt?: string; attachments?: string[] | null; systemSender?: string | null; systemKind?: string | null; customAnnouncer?: CustomAnnouncer | null; isEstablishedFact?: boolean | null; drewOnClosedFile?: boolean | null }

/** The seat whose reading is asked for, and the cast that decides how Staff lines are worded. */
export interface SeatReader {
  chat: ChatMetadataBase
  character: Character
  characterParticipant: Pick<ChatParticipantBase, 'id' | 'hasHistoryAccess' | 'createdAt'> | undefined
  isMultiCharacter: boolean
  participantCharacters?: Map<string, Character>
}

/** A chat's stored rows as one seat reads them. */
export interface SeatReading {
  /** The stored rows, of a regenerated reply the newest version only. */
  existingMessages: StoredTurnRow[]
  historyCut: string | null
  summaryWithheld: boolean
  /** The rows the seat may read, worded and marked as stored but for the announcer's name. */
  messagesAfterWhisperFilter: StoredTurnRow[]
  isOpaqueAnywhere: boolean
  /** The same rows as the model is given them: facts framed, whispers marked, Staff lines re-roled. */
  rows: Array<StoredTurnRow & { speaker?: string }>
  /** Rows that are established facts: a history cut keeps them. */
  factRowIds: ReadonlySet<string>
  /** Staff lines that a fresher copy replaces (`isSnapshotRow`). */
  snapshotRowIds: ReadonlySet<string>
}

/**
 * Read a chat's rows as one seat does: which ones, and in what words. The turn and the
 * look-up of its stored compression (`runPreContextPreCompute`) both read through here,
 * because the look-up compares the covered lines word for word.
 *
 * @throws RepositoryReadError when the seat sent a whisper and the names of its
 *   recipients cannot be read
 */
export async function readSeat(
  storedMessages: StoredTurnRow[],
  reader: SeatReader,
  via: 'context' | 'compression-lookup',
): Promise<SeatReading> {
  const { chat, character, characterParticipant, isMultiCharacter, participantCharacters } = reader

  // Of a regenerated reply only the newest version is what was said; the ones it
  // replaced never reach a model (`lib/chat/swipe-variants.ts`).
  const existingMessages = withoutSupersededSwipes(storedMessages)
  if (existingMessages.length < storedMessages.length) {
    logger.debug('[Context] Left replaced reply versions out of LLM history', {
      chatId: chat.id,
      via,
      supersededCount: storedMessages.length - existingMessages.length,
    })
  }

  // Drop what this seat may not read — records, and whispers it is no party
  // to — before anything else touches the history, in single-character chats
  // too, so no path is the one place a private aside leaks.
  const respondingParticipantId = characterParticipant?.id
  const heardRows = seatReadableRows(existingMessages, respondingParticipantId)
  if (heardRows.length < existingMessages.length) {
    logger.debug('[Context] Left rows the seat may not read out of LLM history', {
      chatId: chat.id,
      via,
      participantId: respondingParticipantId,
      leftOut: existingMessages.length - heardRows.length,
    })
  }
  // Where the chat begins for this seat, and whether the running summary tells
  // of anything before that. One that does is withheld here, while the row
  // still carries its marks, and the seat keeps the folded turns it heard.
  const historyCut = isMultiCharacter && characterParticipant ? historyCutFor(characterParticipant, existingMessages) : null
  const { rows: readableRows, withheld: summaryWithheld } = withoutSummaryPastCut(
    heardRows,
    historyCut,
    chat.summaryAnchorMessageIds,
    { chatId: chat.id, participantId: respondingParticipantId, via },
  )

  // Name the speaker on ad-hoc announcements. `customAnnouncer` is a rendering
  // field — the Salon paints the name and avatar on the bubble — so without
  // this the model receives an anonymous block of prose and guesses who said
  // it. See lib/chat/context/announcement-attribution.ts.
  const announcerCharacterIds = collectAnnouncerCharacterIds(readableRows)
  const announcerNames = new Map<string, string>()
  if (announcerCharacterIds.length > 0) {
    const announcerRepos = getRepositories()
    await Promise.all(
      announcerCharacterIds.map(async id => {
        try {
          const character = await announcerRepos.characters.findById(id)
          if (character?.name) announcerNames.set(id, character.name)
        } catch (error) {
          // A deleted or unreadable character stays unnamed rather than
          // blocking the turn; the announcement passes through as it did before.
          logger.warn('[Context] Could not resolve announcer name', {
            characterId: id,
            error: getErrorMessage(error),
          })
        }
      }),
    )
  }
  // Always run the pass: a `custom` announcer carries its own display name and
  // needs no lookup, so gating on the resolved-name map would skip it.
  const messagesAfterWhisperFilter = attributeAdhocAnnouncements(readableRows, announcerNames)

  // System transparency: when any non-user-character participant in this chat
  // has systemTransparency !== true, the whole chat goes "opaque-anywhere" —
  // every character's LLM context reads Staff messages with the persona-free
  // `opaqueContent` body in place of `content`. This preserves a shared
  // reality across participants: no character should hear the Staff by name
  // when a companion can't. The user character (controlledBy === 'user') does
  // NOT count toward the test — they stay transparent by default. The salon
  // UI is unaffected (the human user always sees Staff-attributed messages
  // with their full persona voicing and avatars).
  //
  // Doc-side gates on `character.systemTransparency` (self_inventory tool
  // availability, peer-vault visibility in doc_* handlers) remain per-character
  // and are unrelated to this swap.
  let isOpaqueAnywhere: boolean
  if (isMultiCharacter && participantCharacters) {
    // The rule itself — which seats count, and that an unknown character
    // record reads as opaque — is `chatIsOpaqueAnywhere`'s.
    isOpaqueAnywhere = chatIsOpaqueAnywhere(chat.participants, id => participantCharacters.get(id))
  } else {
    // Single-character mode: the only LLM-controlled non-user character is
    // `character` itself.
    isOpaqueAnywhere = character.systemTransparency !== true
  }

  // Established facts: frame each fact row's body for the model while
  // `systemSender` / `systemKind` / `isEstablishedFact` are still on the rows.
  // The voice follows the same chat-wide opacity rule as the Staff swap: if
  // any LLM seat is opaque, everyone reads the plain frame with no Host. See
  // lib/chat/established-fact.ts — the frame is never stored.
  const factVoice = isOpaqueAnywhere ? 'plain' : 'host'
  const factCounts = countEstablishedFacts(messagesAfterWhisperFilter)
  const messagesFramed = factCounts.seat + factCounts.announcement > 0
    ? frameEstablishedFacts(messagesAfterWhisperFilter, { voice: factVoice })
    : messagesAfterWhisperFilter
  if (factCounts.seat + factCounts.announcement > 0) {
    logger.debug('[Context] Framed established facts', {
      chatId: chat.id,
      via,
      seatLines: factCounts.seat,
      machineFacts: factCounts.announcement,
      voice: factVoice,
    })
  }

  // Seat whispers to this character: marked as private in its context (read
  // time, never stored), while `systemSender` still tells a seat's whisper
  // from a Staff one. See lib/chat/context/whisper-privacy.ts.
  const whispersMarked = respondingParticipantId
    ? frameIncomingWhispers(messagesFramed, respondingParticipantId)
    : { rows: messagesFramed, framed: 0 }
  if (whispersMarked.framed > 0) {
    logger.debug('[Context] Marked incoming whispers as private', {
      chatId: chat.id,
      via,
      participantId: respondingParticipantId,
      framed: whispersMarked.framed,
    })
  }

  // Its own whispers, marked and handed over in the user's role, so that the
  // character can tell them from what it said aloud.
  const ownWhispersMarked = respondingParticipantId && whispersMarked.rows.some(m => isOwnSeatWhisper(m, respondingParticipantId))
    ? frameOwnWhispers(whispersMarked.rows, respondingParticipantId, await loadSpeakerNames(chat))
    : { rows: whispersMarked.rows, framed: 0 }
  if (ownWhispersMarked.framed > 0) {
    logger.debug('[Context] Marked the seat\'s own whispers as private', {
      chatId: chat.id,
      via,
      participantId: respondingParticipantId,
      framed: ownWhispersMarked.framed,
    })
  }

  // Whisper-role normalization (re-role Staff whispers to USER, preserve
  // attachment-bearing whispers as ASSISTANT, apply opaque body swap). See
  // `normalizeWhisperRoles` for the full rationale.
  const rows = normalizeWhisperRoles(ownWhispersMarked.rows, isOpaqueAnywhere)

  return {
    existingMessages,
    historyCut,
    summaryWithheld,
    messagesAfterWhisperFilter,
    isOpaqueAnywhere,
    rows,
    factRowIds: establishedFactRowIds(messagesAfterWhisperFilter),
    snapshotRowIds: new Set(messagesAfterWhisperFilter.filter(m => m.id && isSnapshotRow(m)).map(m => m.id as string)),
  }
}

/**
 * Build the full message context for the LLM
 */
export async function buildMessageContext(
  options: BuildMessageContextOptions,
  storedMessages: StoredTurnRow[],
  attachmentsToSend: unknown[]
): Promise<MessageContextResult> {
  const {
    userId,
    chat,
    character,
    characterParticipant,
    connectionProfile,
    userCharacter,
    isMultiCharacter,
    participantCharacters,
    roleplayTemplate,
    chatSettings,
    toolInstructions,
    newUserMessage,
    activeUserParticipantId,
    contextCompressionSettings,
    cheapLLMSelection,
    bypassCompression,
    cachedCompression,
    preRecall,
    generateMemoryRecap: requestMemoryRecap,
    uncensoredFallbackOptions,
  } = options

  const respondingParticipantId = characterParticipant?.id
  const seat = await readSeat(storedMessages, { chat, character, characterParticipant, isMultiCharacter, participantCharacters }, 'context')
  const { existingMessages, historyCut, summaryWithheld, messagesAfterWhisperFilter, isOpaqueAnywhere, rows: filteredExistingMessages } = seat

  // Row ids of the *human's* own turns, captured before normalization erases
  // the distinction. Staff whispers are re-roled to USER above, so after this
  // point "role === 'user'" no longer means "the user said it" — and the image
  // attachment anchor needs it to (bug 95).
  const userTurnMessageIds = new Set(
    messagesAfterWhisperFilter
      .filter(m => m.type === 'message' && m.role === 'USER' && !m.systemSender && m.id)
      .map(m => m.id as string)
  )

  // If this is a joining character without history access and they have not
  // yet responded, clamp both attachment walks to messages posted after they
  // joined. Computed from the filtered set so opaque characters never reach
  // Staff attachments either — symmetric with their text-side filter.
  // A seat that was removed and came back joined again at its return: what it
  // said in its first stay is history it has no access to either.
  const sinceCut = (m: { createdAt?: string }) =>
    historyCut === null || !m.createdAt || Date.parse(m.createdAt) >= Date.parse(historyCut)
  // Asked of the rows as they were: a whisper is no longer the seat's own line above.
  const hasPriorResponse = messagesAfterWhisperFilter.some(
    m => m.type === 'message' && m.role === 'ASSISTANT' && m.participantId === characterParticipant?.id && sinceCut(m)
  )
  const attachmentHistoryCutoff = hasPriorResponse ? null : historyCut

  // Bug 121: re-hydrate the human's own attachments out of history.
  //
  // `loadAndProcessFiles` expands the files on *this* request's `fileIds` and
  // the expansion dies with the request — the row keeps the typed words and a
  // pointer. Everyone after the first character to answer therefore saw a bare
  // message where a document had been. Re-deriving from the file here (rather
  // than persisting the expanded body) keeps the file the single source of
  // truth, and survives regenerate, swipe, import and restore. A text file is
  // inlined here by `processFileAttachmentFallback`; an image is handed back
  // whole and tagged, for `applyImageTransportBudget` to send, describe or
  // omit with every other image on the request.
  //
  // This runs *before* `buildContext` so the tokens are budgeted, compressed
  // and trimmed like any other message content — the Lantern prefix is spliced
  // in after budgeting, which is affordable for a description and would not be
  // for a 29 KB transcript.
  const { rehydratedContentByMessageId, rehydratedAttachmentsToKeep } =
    await rehydrateUserAttachments({
      messages: filteredExistingMessages,
      characterParticipantId: characterParticipant?.id,
      isMultiCharacter,
      historyCutoff: attachmentHistoryCutoff,
      connectionProfile,
      repos: options.repos,
      userId,
      chatId: chat.id,
    })

  // Documents the operator pointed at with `#`, in the lines this seat has not
  // answered yet. A seat that holds `doc_read_file` gets a trailing note
  // naming each address; one that does not gets the document itself, loaded
  // here — before `buildContext`, like the re-hydrated uploads above — so its
  // text is budgeted with the message that carries it. Read from the rows
  // before role normalization, where a Staff line is still told from the
  // operator's. See lib/chat/context/doc-references-section.ts.
  const docReferences = await buildTurnDocReferences({
    sources: collectDocReferenceSources({
      messages: messagesAfterWhisperFilter,
      respondingParticipantId,
      isMultiCharacter,
      historyCutoff: attachmentHistoryCutoff,
      newUserContent: options.newUserContent,
    }),
    docReadOffered: options.docReadOffered === true,
    operatorName: userCharacter?.name || 'The User',
    repos: options.repos ?? getRepositories(),
    chatId: chat.id,
    projectId: chat.projectId ?? null,
    participantId: respondingParticipantId,
  })
  const docReferenceAttachments = docReferences.toAttach.length > 0
    ? await attachDocReferences({
        toAttach: docReferences.toAttach,
        connectionProfile,
        repos: options.repos ?? getRepositories(),
        userId,
        chatId: chat.id,
      })
    : null
  const docReferencePrefixes = docReferenceAttachments?.prefixByMessageId ?? null
  const newUserMessageWithDocuments = newUserMessage && docReferenceAttachments?.newMessagePrefix
    ? docReferenceAttachments.newMessagePrefix + newUserMessage
    : newUserMessage

  const messagesForConversation = rehydratedContentByMessageId.size > 0 || (docReferencePrefixes?.size ?? 0) > 0
    ? filteredExistingMessages.map(m => {
        const prefix = m.id
          ? (rehydratedContentByMessageId.get(m.id) ?? '') + (docReferencePrefixes?.get(m.id) ?? '')
          : ''
        return prefix ? { ...m, content: prefix + (m.content ?? '') } : m
      })
    : filteredExistingMessages

  // Build conversation messages
  const toolResultVerbatimTurns = resolveToolResultVerbatimTurns(connectionProfile)
  logger.debug('Building conversation history', {
    chatId: chat.id,
    profileId: connectionProfile.id,
    toolResultVerbatimTurns,
  })
  const { conversationMessages, messagesWithParticipants: builtWithParticipants } = buildConversationMessages(
    messagesForConversation,
    isMultiCharacter,
    toolResultVerbatimTurns,
    isMultiCharacter && respondingParticipantId && messagesForConversation.some(m => m.role === 'TOOL')
      ? { participantId: respondingParticipantId, names: await loadSpeakerNames(chat) }
      : undefined,
  )
  // Mark fact rows on the multi-character sequence: everybody knows an
  // established fact, so the history-access cut must not hide one from a seat
  // that joined after it was posted. Ids are taken before normalization erases
  // the Host row's `systemSender`.
  const { factRowIds } = seat
  // For the background compression pass: the rows as the seat reads them, with
  // no attached document inlined (the look-up reads them from the stored rows).
  const seatConversation = buildSeatConversation(seat, toolResultVerbatimTurns)
  const messagesWithParticipants = factRowIds.size > 0 && builtWithParticipants
    ? builtWithParticipants.map(m => (m.id && factRowIds.has(m.id) ? { ...m, isEstablishedFact: true } : m))
    : builtWithParticipants

  // Determine if this is the first user message (for timestamp START_ONLY mode)
  const isInitialMessage = conversationMessages.filter(m => m.role === 'user' || m.role === 'USER').length === 0

  // Detect if this is the first time this character is responding in this chat
  // (either it's the very first message, or this character just joined an existing chat)
  const isCharacterFirstResponse = isInitialMessage || (
    isMultiCharacter &&
    characterParticipant &&
    !characterParticipant.hasHistoryAccess &&
    messagesWithParticipants !== undefined &&
    !messagesWithParticipants.some(
      m => m.participantId === characterParticipant.id &&
           (m.role === 'assistant' || m.role === 'ASSISTANT') &&
           sinceCut(m)
    )
  )

  // Generate memory recap on first message or character join, unless explicitly
  // overridden. A chat's opening line is always a first response: the staff's
  // opening whispers already sit in history, which is why it is named outright.
  const shouldGenerateRecap = requestMemoryRecap ?? (options.purpose === 'opening' || isCharacterFirstResponse)

  // The chat's timestamp config, else the instance's (the ladder's `timestampConfig`
  // row at use: no request, and no character, so chat → instance)
  const timestampConfig = resolveChatSetting('timestampConfig', { chat, instance: chatSettings }).value

  // Resolve timezone from fallback chain: per-chat → Salon settings → QUILLTAP_TIMEZONE env var → system default
  const timezone = resolveTimezone(
    timestampConfig?.timezone,
    chatSettings?.timezone
  )

  // Build context with intelligent token management
  // The multi-character turn anchor joins the system message after history is
  // packed (applyMultiCharacterTurnAnchor, below), so its room is measured
  // now, at the larger of its two routes: a substitute may swap them (#773).
  // The group-scene discipline rides only with two or more model characters.
  const groupScene = isGroupChat(chat.participants)
  const anchorTokens = isMultiCharacter
    ? multiCharacterAnchorTokens(character.name, groupScene, connectionProfile.provider)
    : 0
  if (anchorTokens > 0) {
    logger.debug('Reserving room for the multi-character turn anchor', { chatId: chat.id, anchorTokens, groupScene })
  }
  // The budget is the window's: one only the server knows is asked for first
  // (a no-op when the turn has asked already; a regenerate has not).
  await learnContextWindow(connectionProfile.provider, connectionProfile.modelName, connectionProfile, currentTurnStopSignal())
  const builtContext = await buildContext({
    provider: connectionProfile.provider,
    modelName: connectionProfile.modelName,
    userId,
    character,
    userCharacter,
    chat,
    existingMessages: conversationMessages,
    newUserMessage: newUserMessageWithDocuments,
    activeUserParticipantId,
    roleplayTemplate,
    embeddingProfileId: undefined, // always use default embedding profile
    skipMemories: false,
    minMemoryImportance: RECALL_MIN_IMPORTANCE,
    // Multi-character context building options
    // In single-character chats too, so the identity stack and the inform
    // block can find their seat.
    respondingParticipant: characterParticipant,
    allParticipants: isMultiCharacter ? chat.participants : undefined,
    participantCharacters: isMultiCharacter ? participantCharacters : undefined,
    messagesWithParticipants: isMultiCharacter ? messagesWithParticipants : undefined,
    historyCut,
    // With the summary withheld there is nothing standing in for the folded rows.
    summaryAnchorIds: summaryWithheld ? [] : undefined,
    // Tool instructions (native tool rules or text-block tool instructions)
    toolInstructions,
    whisperToolOffered: options.whisperToolOffered,
    // Timestamp injection
    timestampConfig,
    isInitialMessage,
    timezone,
    // Connection profile (for budget-driven compression)
    connectionProfile,
    // Context compression
    contextCompressionSettings,
    cheapLLMSelection,
    bypassCompression,
    cachedCompression,
    // Proactive memory recall
    preRecall,
    // Memory recap (chat start or character join)
    generateMemoryRecap: shouldGenerateRecap,
    uncensoredFallbackOptions,
    // Aurora Core whisper: skip on continuation / nudge / chained autonomous turn
    isContinueMode: options.isContinueMode,
    // Status callback for streaming events
    onStatusChange: options.onStatusChange,
    // Autonomous-room per-turn context cap (tokens) — clamps the model-derived
    // budget so a token-budgeted room paces its run across multiple turns.
    autonomousContextCap: options.autonomousContextCap,
    // Room held back for the tool schemas and the system messages the caller
    // splices in after this returns.
    reservedOutgoingTokens: options.reservedOutgoingTokens,
    // The multi-character turn anchor this function appends to the system
    // message once the context is built: inside the system prompt's share (#773).
    systemPromptAdditionTokens: anchorTokens,
    // "Nothing to add" turn-skipping — per-turn ephemeral instruction control.
    turnSkip: options.turnSkip,
    // Raised hand — the yield Turn note, same ephemeral footing.
    offerYield: options.offerYield,
    // Storyteller: a bid's dry build, and the bid or plan section.
    purpose: options.purpose,
    storytellerSection: options.storytellerSection,
    // A rebuild reads the chat as the first build did.
    transcript: options.transcript,
    // Documents the operator pointed at, for a seat that can read them itself.
    docReferencesSection: docReferences.section,
    // Swipe re-apply: deliver the informs the re-rolled line's generation saw.
    regenerationOfMessageIds: options.regenerationOfMessageIds,
    // The human's own turns, for the chained-turn scene note.
    humanTurnMessageIds: userTurnMessageIds,
  })

  // Log context building results for debugging
  if (builtContext.warnings.length > 0) {
    logger.warn('Context Manager warnings', { warnings: builtContext.warnings })
  }

  // Apply provider-aware message formatting for multi-character support
  const formattedContextMessages = isMultiCharacter
    ? formatMessagesForProvider(
        builtContext.messages.map(msg => ({
          role: msg.role,
          content: msg.content,
          name: msg.name,
          thoughtSignature: msg.thoughtSignature,
        })),
        connectionProfile.provider,
        character.name
      )
    : builtContext.messages

  // Additionally surface image attachments from Lantern notifications
  // (story background, avatar regeneration, or the generate_image tool).
  // Without this, vision-capable providers would only see the announcement
  // text but not the actual image.
  //
  // The walk only collects candidates. Each is tagged `lantern` with the time
  // of the message that carried it, and whether describing it is free (a
  // generated image whose prompt is on file); `applyImageTransportBudget`
  // below decides — for the profile actually being called — which are sent,
  // which are described, and which are omitted with a note. That pass spends
  // one count cap and one byte budget over every image on the request, which
  // is what bug 151 (4.52 MB of base64 under a `compressionNeeded: false` log
  // line) needed and a Lantern-only budget could not give.
  //
  // `ASSISTANT_IMAGE_LOOKBACK` bounds how many messages are scanned.
  const ASSISTANT_IMAGE_LOOKBACK = 6
  let mergedAttachmentsToSend: unknown[] = [
    ...attachmentsToSend,
    ...rehydratedAttachmentsToKeep,
    ...(docReferenceAttachments?.attachmentsToKeep ?? []),
  ]
  try {
    const recentAssistantImageFileIds = collectLanternImageFileIdsForCharacter(
      filteredExistingMessages,
      characterParticipant.id,
      isMultiCharacter,
      attachmentHistoryCutoff,
      ASSISTANT_IMAGE_LOOKBACK,
    )
    if (recentAssistantImageFileIds.length > 0) {
      const extra = await loadChatFilesForLLM(recentAssistantImageFileIds, {
        provider: connectionProfile.provider,
      })
      if (extra.length > 0) {
        const carriedAt = new Map<string, number>()
        for (const m of filteredExistingMessages) {
          if (m.role !== 'ASSISTANT' || !Array.isArray(m.attachments) || !m.createdAt) continue
          const at = Date.parse(m.createdAt) || 0
          for (const id of m.attachments) {
            if (typeof id === 'string') carriedAt.set(id, Math.max(carriedAt.get(id) ?? 0, at))
          }
        }
        const repos = options.repos ?? getRepositories()
        const tagged = []
        for (const fileAttachment of extra) {
          tagged.push(tagForTransport(fileAttachment, {
            origin: 'lantern',
            createdAt: carriedAt.get(fileAttachment.id) ?? 0,
            describable: await hasPersistedImageDescription(repos, fileAttachment.id),
          }))
        }
        mergedAttachmentsToSend = [...mergedAttachmentsToSend, ...tagged]
      }
    }
  } catch (err) {
    logger.warn('Failed to load recent assistant image attachments for vision', {
      error: getErrorMessage(err),
    })
  }

  // `formatMessagesForProvider` is a pure map, so indices stay parallel with
  // `builtContext.messages` and an index chosen against one applies to the other.
  const attachmentAnchorIndex = selectAttachmentAnchorIndex(
    builtContext.messages,
    userTurnMessageIds
  )

  if (mergedAttachmentsToSend.length > 0 && attachmentAnchorIndex === -1) {
    logger.warn('Image attachments could not be anchored — no user-role message in context; images will not reach the model', {
      attachmentCount: mergedAttachmentsToSend.length,
      contextMessageCount: builtContext.messages.length,
    })
  }

  // Prepare final messages for LLM
  const assembledMessages = formattedContextMessages.map((msg, idx) => {
    const isAnchor = idx === attachmentAnchorIndex
    const content = msg.content
    if (isAnchor && mergedAttachmentsToSend.length > 0) {
      return {
        role: msg.role,
        content,
        attachments: mergedAttachmentsToSend,
        name: msg.name,
      }
    }
    return {
      role: msg.role,
      content,
      thoughtSignature: msg.thoughtSignature ?? undefined,
      name: msg.name,
    }
  })

  // One transport budget for every image on the request: capability, the
  // profile's per-request image cap and the total byte budget, spent down a
  // ranked list (uploads, re-hydrated uploads, Lantern images, each newest
  // first). The failover service runs the same pass for each substitute. With
  // nothing to change it hands back the same array.
  const formattedMessages = assembledMessages.length > 0 && mergedAttachmentsToSend.length > 0
    ? (await applyImageTransportBudget(
        assembledMessages,
        connectionProfile,
        {
          repos: options.repos ?? getRepositories(),
          userId,
          logContext: { chatId: chat.id, characterParticipantId: characterParticipant.id },
          describeOptions: { chatId: chat.id },
        },
      )).messages
    : assembledMessages

  if (isMultiCharacter) {
    applyMultiCharacterTurnAnchor(
      formattedMessages,
      character.name,
      // A stored boolean wins; a profile that never chose gets the default (off).
      profileUsesNamePrefill(connectionProfile),
      builtContext.seatNames?.anchorName ?? character.name,
      groupScene,
    )
  }

  return {
    builtContext,
    formattedMessages,
    isInitialMessage,
    seatConversation,
  }
}
