/**
 * Courier Transport Service
 *
 * Alternate dispatch path for manual / clipboard ("Courier") transport. When a
 * chat's effective connection profile uses Courier, the orchestrator does not
 * call an LLM at all — instead it renders the assembled request as Markdown,
 * persists a placeholder assistant message in `pendingExternalTurn` state,
 * pauses the chat, and emits SSE events so the Salon can show the Courier
 * bubble. The user pastes the LLM's reply back through the paste resolver,
 * which clears the pause.
 *
 * Delta mode: when the responding character already has a resolved Courier
 * checkpoint in this chat (`lib/llm/courier/checkpoint.ts`), we render a delta
 * bundle (the rows the last answered bundle did not carry) as the primary and
 * keep the full bundle as a fallback the bubble can switch to.
 */

import { ESTABLISHED_FACT_SPEAKER_LABEL, framedEstablishedFactBody, isEstablishedFact, isEstablishedFactAnnouncement } from '@/lib/chat/established-fact'
import { loadSpeakerNames, nameInForce, nameOfSeatNow } from '@/lib/chat/speaker-names'
import { withWhisperMark } from '@/lib/chat/context/whisper-privacy'
import { filterMessagesByHistoryAccess, filterWhisperMessages, historyCutFor } from '@/lib/chat/context/message-attribution'
import { withoutSummaryPastCut } from '@/lib/chat/context/running-summary'
import { withoutSupersededSwipes } from '@/lib/chat/swipe-variants'
import { createServiceLogger } from '@/lib/logging/create-logger'
import {
  renderCourierRequestAsMarkdown,
  renderCourierDeltaAsMarkdown,
  type CourierAttachmentDescriptor,
  type CourierDeltaEvent,
} from '@/lib/llm/courier/render-markdown'
import { isParkedCourierRow, readCourierCheckpoint, type CourierCheckpoint } from '@/lib/llm/courier/checkpoint'
import {
  encodeDoneEvent,
  encodePendingExternalTurnEvent,
  safeEnqueue,
} from './streaming.service'

import type { LLMMessage } from '@quilltap/plugin-sdk'
import type { getRepositories } from '@/lib/repositories/factory'
import type { MailAlertsOwed } from '@/lib/post-office/mailbox'
import type { ChatEvent, ChatMetadataBase, Character, MessageEvent } from '@/lib/schemas/types'
import type { ProcessMessageResult, StreamingState } from './types'
import { resolveStoredFile, storedFileUrl } from '@/lib/files/stored-file-ref'
import { storedFileNameOf, storedMimeTypeOf } from '@/lib/files/stored-file-records'
import { getErrorMessage } from '@/lib/error-utils'

const logger = createServiceLogger('CourierTransport')

const COURIER_SYSTEM_SENDER_LABELS: Record<string, string> = {
  lantern: 'The Lantern',
  aurora: 'Aurora',
  librarian: 'The Librarian',
  concierge: 'The Concierge',
  prospero: 'Prospero',
  host: 'The Host',
  commonplaceBook: 'The Commonplace Book',
  ariel: 'Ariel',
}

export interface DispatchCourierTransportOptions {
  repos: ReturnType<typeof getRepositories>
  chatId: string
  chat: ChatMetadataBase
  character: Character
  characterParticipant: { id: string; status?: string }
  userParticipantId: string | null
  isMultiCharacter: boolean
  participantCharacters: Map<string, Character>
  resolvedIdentity: { name: string; description: string; characterId?: string | null }
  formattedMessages: unknown[]
  /**
   * What `buildContext` put in this turn that the Courier has to see delivered
   * itself. The passage is already in `formattedMessages` (the full bundle);
   * the delta is built from the chat's rows and is given it separately. The
   * debts are parked on the placeholder and spent when its reply is saved.
   */
  delivery: {
    informContent: string | null
    informRowIds: string[]
    mailAlertsOwed: MailAlertsOwed | null
  }
  /** Read-only here; we only consult `effectiveProfile.{modelName, provider, courierDeltaMode}`. */
  streaming: StreamingState
  controller: ReadableStreamDefaultController<Uint8Array>
  encoder: TextEncoder
}

/**
 * Render the assembled request as Markdown, persist a placeholder assistant
 * message, pause the chat, and emit SSE events so the Salon can render the
 * Courier bubble. Returns the orchestrator's standard ProcessMessageResult
 * (with isPaused=true) so the caller can `return` directly.
 */
export async function dispatchCourierTransport(
  opts: DispatchCourierTransportOptions
): Promise<ProcessMessageResult> {
  const {
    repos,
    chatId,
    chat,
    character,
    characterParticipant,
    userParticipantId,
    isMultiCharacter,
    participantCharacters,
    resolvedIdentity,
    formattedMessages,
    delivery,
    streaming,
    controller,
    encoder,
  } = opts

  // The date of this bundle and of its placeholder. It is taken before the
  // transcript is read: a row that lands during the read is dated after it, is
  // left out below, and is in the character's next delta.
  const renderedAt = new Date().toISOString()
  // `readEveryEvent` throws when it cannot read. `getMessages` would answer [],
  // which here means "nobody is waiting, nothing is new", and the lines it
  // could not read would never be handed over.
  const { rows: transcript } = await repos.chats.readEveryEvent(chatId)
  // This seat's own waiting turns are not listed. The outside app writes them.
  const stillParked = transcript
    .filter((row): row is MessageEvent => row.type === 'message')
    .filter((row) => isParkedCourierRow(row) && row.participantId !== characterParticipant.id)
    .map((row) => row.id)

  // Always render the full bundle. When delta mode applies (profile flag on
  // AND this character already has a checkpoint in this chat), we *also*
  // render a delta bundle and use it as the primary; the full bundle is
  // kept as a fallback the Salon bubble can switch to.
  const { markdown: fullMarkdown, attachments: fullAttachments } = renderCourierRequestAsMarkdown({
    messages: formattedMessages as unknown as LLMMessage[],
    characterName: character.name,
    modelLabel: streaming.effectiveProfile.modelName || undefined,
  })

  let deltaMarkdown: string | null = null
  let deltaAttachments: CourierAttachmentDescriptor[] = []
  let checkpointForLog: CourierCheckpoint | null = null
  const profileWantsDelta = streaming.effectiveProfile.courierDeltaMode !== false
  if (profileWantsDelta) {
    const checkpointMap = (chat.courierCheckpoints as Record<string, unknown> | null | undefined) ?? null
    const checkpoint = readCourierCheckpoint(checkpointMap?.[character.id])
    if (checkpoint) {
      checkpointForLog = checkpoint
      const deltaEvents = await buildCourierDeltaEvents({
        repos,
        chatId,
        transcript,
        checkpoint,
        renderedAt,
        chat,
        participantCharacters,
        respondingCharacter: character,
        respondingParticipantId: characterParticipant.id,
        resolvedIdentityName: resolvedIdentity.name,
        isMultiCharacter,
      })
      const rendered = renderCourierDeltaAsMarkdown({
        events: deltaEvents,
        trailingSection: delivery.informContent,
        characterName: character.name,
        modelLabel: streaming.effectiveProfile.modelName || undefined,
      })
      deltaMarkdown = rendered.markdown
      deltaAttachments = rendered.attachments
    }
  }

  // Primary bundle = delta when applicable, else full. Attachments surface
  // the union (the bubble may swap between bundles so the user needs every
  // referenced file available).
  const primaryMarkdown = deltaMarkdown ?? fullMarkdown
  const fullFallback = deltaMarkdown ? fullMarkdown : null
  const unionAttachments: CourierAttachmentDescriptor[] = [...fullAttachments]
  for (const a of deltaAttachments) {
    if (!unionAttachments.some((x) => x.fileId === a.fileId)) {
      unionAttachments.push(a)
    }
  }

  const mailAlertsOwed = delivery.mailAlertsOwed && delivery.mailAlertsOwed.paths.length > 0
    ? delivery.mailAlertsOwed
    : null
  const pendingExternalDelivery = delivery.informRowIds.length > 0 || mailAlertsOwed || stillParked.length > 0
    ? { informRowIds: delivery.informRowIds, mailAlertsOwed, ...(stillParked.length > 0 ? { stillParked } : {}) }
    : null

  // Read before the turn is parked: a turn that fails has parked nothing.
  const shownName = (await nameOfSeatNow(chat, characterParticipant.id)) ?? character.name

  const placeholderId = crypto.randomUUID()
  const placeholderMessage = {
    id: placeholderId,
    type: 'message' as const,
    role: 'ASSISTANT' as const,
    content: '',
    createdAt: renderedAt,
    attachments: [] as string[],
    participantId: characterParticipant.id,
    provider: streaming.effectiveProfile.provider || null,
    modelName: streaming.effectiveProfile.modelName || null,
    pendingExternalPrompt: primaryMarkdown,
    pendingExternalPromptFull: fullFallback,
    pendingExternalAttachments: unionAttachments,
    pendingExternalDelivery,
  }

  await repos.chats.addMessage(chatId, placeholderMessage)
  await repos.chats.update(chatId, { isPaused: true, updatedAt: renderedAt })

  safeEnqueue(controller, encodePendingExternalTurnEvent(encoder, {
    messageId: placeholderId,
    participantId: characterParticipant.id,
    characterName: shownName,
  }))

  safeEnqueue(controller, encodeDoneEvent(encoder, {
    messageId: placeholderId,
    participantId: characterParticipant.id,
    usage: null,
    cacheUsage: null,
    attachmentResults: null,
    toolsExecuted: false,
    provider: streaming.effectiveProfile.provider,
    modelName: streaming.effectiveProfile.modelName,
    pendingExternalTurn: true,
  }))

  logger.info('Courier transport: rendered request and parked placeholder', {
    chatId,
    messageId: placeholderId,
    characterName: character.name,
    attachmentCount: unionAttachments.length,
    promptLength: primaryMarkdown.length,
    deltaMode: !!deltaMarkdown,
    checkpoint: checkpointForLog?.lastResolvedMessageId ?? null,
    informsOwed: delivery.informRowIds.length,
    mailAlertsOwed: mailAlertsOwed?.paths.length ?? 0,
    stillParked: stillParked.length,
  })

  return {
    isMultiCharacter,
    hasContent: false,
    messageId: placeholderId,
    userParticipantId,
    isPaused: true,
  }
}

interface BuildCourierDeltaEventsInput {
  repos: ReturnType<typeof getRepositories>
  chatId: string
  /** The chat's rows, read after `renderedAt` was taken. */
  transcript: ChatEvent[]
  checkpoint: CourierCheckpoint
  /** The date of the bundle being made; a later row waits for the next one. */
  renderedAt: string
  chat: ChatMetadataBase
  participantCharacters: Map<string, Character>
  respondingCharacter: Character
  /** Participant ID of the responding character — used to filter targeted
   * whispers so the delta only carries messages this character would
   * normally see (its own, public, or addressed to it). */
  respondingParticipantId: string
  resolvedIdentityName: string
  /** The history cut applies in a multi-character chat only, as in the full bundle. */
  isMultiCharacter: boolean
}

/**
 * Pick the chat's persisted message events that the last answered bundle did
 * not carry: those dated after it was made, and the replies that turns waiting
 * for their paste then have had since. For each, resolve the speaker for human display, look up file
 * attachments, and hand back a chronological list of {@link CourierDeltaEvent}s
 * for the renderer. The responding character's own resolved Courier turns
 * are excluded (the desktop LLM client produced them itself); other
 * characters' turns, user messages, tool results, and Staff whispers are
 * all included.
 */
async function buildCourierDeltaEvents(
  input: BuildCourierDeltaEventsInput,
): Promise<CourierDeltaEvent[]> {
  const { repos, chatId, transcript, checkpoint, renderedAt, chat, respondingParticipantId, resolvedIdentityName, isMultiCharacter } = input

  // The transcript was read again for this bundle, so it has the user-message
  // and tool-results that recordOperatorPost recorded but never pushed into
  // the existingMessages snapshot.
  // Of a regenerated reply, only the newest version is handed over.
  const freshMessages = withoutSupersededSwipes(transcript)

  // The turns that waited when the last bundle was made, by row id, and by
  // swipe group as well: a regenerated reply is a new row with the old date.
  const parkedThen = new Set(checkpoint.stillParked)
  const parkedGroups = new Set<string>()
  for (const row of transcript) {
    if (row.type === 'message' && row.swipeGroupId && parkedThen.has(row.id)) parkedGroups.add(row.swipeGroupId)
  }
  const wasParkedThen = (row: MessageEvent): boolean =>
    parkedThen.has(row.id) || (!!row.swipeGroupId && parkedGroups.has(row.swipeGroupId))

  // The seat's history cut, as the full bundle applies it: a returned seat's
  // checkpoint may be older than its return, and a running summary may tell of
  // what was said before the seat's history begins.
  const seat = isMultiCharacter ? chat.participants.find(p => p.id === respondingParticipantId) : undefined
  const historyCut = seat ? historyCutFor(seat, freshMessages) ?? null : null
  const { rows: withoutSummary } = withoutSummaryPastCut(
    freshMessages.filter((event): event is MessageEvent => event.type === 'message'),
    historyCut,
    chat.summaryAnchorMessageIds,
    { chatId, participantId: respondingParticipantId, via: 'courier-delta' },
  )
  const readable = filterMessagesByHistoryAccess(
    // Whispers and private tool results this seat is no party to are left out.
    filterWhisperMessages(withoutSummary, respondingParticipantId).map(event => ({ event, createdAt: event.createdAt, isEstablishedFact: isEstablishedFact(event) })),
    historyCut,
  )

  // Every seat by the name it went by when it spoke — the shared resolver,
  // removed seats included.
  const speakerNames = await loadSpeakerNames(chat)

  const resolveSpeaker = (event: { role?: string | null; participantId?: string | null; createdAt?: string | null; systemSender?: string | null; systemKind?: string | null; customAnnouncer?: { kind: 'character' | 'custom'; characterId?: string | null; displayName?: string | null } | null }): string => {
    // A machine-delivered established fact belongs to no speaker.
    if (isEstablishedFactAnnouncement(event)) return `[${ESTABLISHED_FACT_SPEAKER_LABEL}]`
    if (event.systemSender) {
      return `[Staff: ${COURIER_SYSTEM_SENDER_LABELS[event.systemSender] ?? event.systemSender}]`
    }
    if (event.customAnnouncer) {
      if (event.customAnnouncer.kind === 'character' && event.customAnnouncer.characterId) {
        // The off-scene character may not be a participant; fall back to a generic
        // "Off-scene character" label if we cannot resolve a name from the chat.
        return event.customAnnouncer.displayName || 'Off-scene character'
      }
      if (event.customAnnouncer.kind === 'custom' && event.customAnnouncer.displayName) {
        return event.customAnnouncer.displayName
      }
    }
    if (event.role === 'USER') {
      return nameInForce(speakerNames, event.participantId, event.createdAt) || resolvedIdentityName || 'User'
    }
    if (event.role === 'TOOL') {
      const runner = nameInForce(speakerNames, event.participantId, event.createdAt)
      return runner && event.participantId !== respondingParticipantId ? `Tool result, run by ${runner}` : 'Tool result'
    }
    if (event.role === 'ASSISTANT') {
      return nameInForce(speakerNames, event.participantId, event.createdAt) || 'Assistant'
    }
    return event.role ?? 'Event'
  }

  const deltaEvents: CourierDeltaEvent[] = []
  let framedFacts = 0
  for (const { event } of readable) {
    // A turn that still waits for its paste has nothing to hand over.
    if (isParkedCourierRow(event)) continue
    // Skip what the last answered bundle carried, and what landed while this
    // one was being made.
    const isNew = event.createdAt > checkpoint.renderedAt && event.createdAt <= renderedAt
    if (!isNew && !wasParkedThen(event)) continue
    // Skip the resolved Courier turn itself (defensive: its date is
    // `renderedAt` by construction, but the guard makes the intent obvious).
    if (event.id === checkpoint.lastResolvedMessageId) continue

    // The `inform` record is record-only: it documents, for the operator, an
    // out-of-character passage that was delivered to the seat as its own
    // system block. The Courier builds its own transcript from the raw events
    // rather than from the context builder's output, so the strip that keeps
    // the record out of every model's history (`buildMessageContext`) does not
    // reach here — without this guard the Courier would be the one transport
    // that hands the record to a model.
    if (event.systemKind === 'inform') continue

    // Look up attachment descriptors. Each id resolves through the stored-file
    // door; the descriptor names the link (`fileId`, `downloadUrl`), with its
    // stored name, type and size. Ids that name
    // nothing are skipped (with the same "we already logged this" pattern
    // other call sites use).
    const attachments: CourierAttachmentDescriptor[] = []
    const attachmentIds = (event.attachments as string[] | undefined) ?? []
    for (const fileId of attachmentIds) {
      try {
        const resolved = await resolveStoredFile(fileId, repos)
        if (!resolved) {
          logger.debug('Courier delta: attachment names no stored file; left out', { fileId })
          continue
        }
        const { link } = resolved
        attachments.push({
          fileId: resolved.linkId,
          filename: storedFileNameOf(link),
          mimeType: storedMimeTypeOf(link),
          sizeBytes: link.fileSizeBytes,
          downloadUrl: storedFileUrl(resolved.linkId),
        })
      } catch (err) {
        logger.warn('Courier delta: could not load attachment metadata', {
          chatId,
          fileId,
          error: getErrorMessage(err),
        })
      }
    }

    // Established facts are framed here as everywhere a model reads them —
    // plain voice, matching `extractVisibleConversation`; this transport
    // reads raw rows, so the context builder's frame pass never reaches it.
    const framedFact = framedEstablishedFactBody(event, 'plain')
    if (framedFact !== null) framedFacts++

    deltaEvents.push({
      speaker: resolveSpeaker(event),
      createdAt: event.createdAt as string,
      content: framedFact ?? withWhisperMark(event, respondingParticipantId, speakerNames),
      attachments: attachments.length > 0 ? attachments : undefined,
    })
  }

  if (framedFacts > 0) {
    logger.debug('Courier delta: framed established facts', { chatId, framedFacts })
  }

  return deltaEvents
}
