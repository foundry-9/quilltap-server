/**
 * Tool Execution Service
 *
 * Handles detection and execution of LLM tool calls,
 * including processing results and saving tool messages.
 */

import { linkStoreTakesWrites } from '@/lib/files/link-store-guard'
import { generatedPicturesText } from '@/lib/image-gen/generation-record'
import { isResearchKitResult } from '@/lib/research/result'
import { newWardrobeTurnContainers } from '@/lib/wardrobe/turn-containers'
import { createServiceLogger } from '@/lib/logging/create-logger'
import { detectToolCalls, executeToolCallWithContext, type ToolExecutionContext, type LoadedMemoriesContext } from '@/lib/chat/tool-executor'
import type { getRepositories } from '@/lib/repositories/factory'
import type { ToolMessage, GeneratedImage, ToolProcessingResult } from './types'
import { encodeStatusEvent, safeEnqueue } from './streaming.service'
import { encodeFrame } from '@/lib/chat/stream-frames'
import { isCurrentTurnStopped } from '@/lib/chat/turn-control'
import { isCurrentRunStopped } from '@/lib/process/stoppable-runs'
import { planToolCallSteps } from '@/lib/tools/parallel-calls'
import { unreadableCallMessage, type UnreadableCallForm } from '@/lib/tools/unreadable-call'
import { readOr } from '@/lib/database/repositories/read-or'
import { getChatParallelCallsSettings } from '@/lib/instance-settings'
import { ChatParallelCallsSettingsSchema } from '@/lib/schemas/settings.types'
import { mapLimited } from '@/lib/utils/map-limited'
import { getErrorMessage } from '@/lib/error-utils'
import { toolResultAudience } from '@/lib/tools/tool-result-audience'

const logger = createServiceLogger('ToolExecutionService')

function hasFormattedText(value: unknown): value is { formattedText: string } {
  return typeof value === 'object' && value !== null
    && typeof (value as { formattedText?: unknown }).formattedText === 'string'
}

// Tools whose visible artifact is a message somebody else authored. The TOOL row
// still persists — tool-call threading needs its callId linkage, and the model
// needs the result — but the Salon renders nothing for it, so the run shows up
// exactly once instead of twice.
const DELEGATED_DISPLAY_TOOLS = new Set<string>([
  // Pascal announces the outcome in his own bubble.
  'run_custom',
])

/**
 * Per-chat context used to decide whether a tool result should be whispered.
 */
export interface ToolWhisperContext {
  userParticipantId: string | null
  allowCrossCharacterVaultReads: boolean
  /**
   * The caller's seat wears a disguise: its vault reads are seen only by these
   * seats (the operator's and those in on it — `disguisedVaultTargets`), even
   * with shared vaults on, since the vault would name the wearer.
   */
  disguisedVaultTargets?: string[] | null
}

/**
 * Decide the `targetParticipantIds` for a tool-result message.
 * Returning null leaves the message public. Which tools are public at all is
 * `toolResultAudience`'s to say (`lib/tools/tool-result-audience.ts`): a result
 * is private unless its tool is named there.
 *
 * A whispered result always names the calling seat (and the operator's seat
 * when there is one). An empty target list means PUBLIC to every reader, so
 * a room with no operator seat must still list the caller, or "always
 * private" results would reach every character.
 */
function computeToolMessageTargets(
  toolName: string,
  whisperContext: ToolWhisperContext | undefined,
  callerParticipantId: string | null | undefined,
  args?: unknown,
): string[] | null {
  if (!whisperContext) return null
  const audience = toolResultAudience(toolName, args)
  const isVaultRead = audience === 'vault-read'
  // A disguised wearer's vault read narrows only a result that would
  // otherwise be public (shared vaults on). With shared vaults off it stays
  // with the caller and the operator, like any other vault read.
  if (
    isVaultRead
    && whisperContext.allowCrossCharacterVaultReads
    && whisperContext.disguisedVaultTargets
  ) {
    logger.debug('Narrowing a disguised wearer\'s shared vault read', {
      toolName,
      callerParticipantId,
      targets: whisperContext.disguisedVaultTargets.length,
    })
    return whisperContext.disguisedVaultTargets
  }
  const shouldWhisper = audience === 'private'
    || (isVaultRead && !whisperContext.allowCrossCharacterVaultReads)
  if (!shouldWhisper) return null
  const targets: string[] = []
  if (callerParticipantId) targets.push(callerParticipantId)
  if (whisperContext.userParticipantId && whisperContext.userParticipantId !== callerParticipantId) {
    targets.push(whisperContext.userParticipantId)
  }
  logger.debug('Whispering a private tool result', {
    toolName,
    callerParticipantId,
    hasOperatorSeat: !!whisperContext.userParticipantId,
    targets: targets.length,
  })
  if (targets.length === 0) {
    logger.warn('Private tool result has no seat to whisper to; it will be public', { toolName })
  }
  return targets
}

/**
 * Stream controller interface for sending tool updates
 */
export interface StreamController {
  enqueue: (data: Uint8Array) => void
}

/** What one call of a response came to: its row for the model and any pictures it made. */
interface ToolCallOutcome {
  message: ToolMessage
  images: GeneratedImage[]
}

/** The answer to a call that a Stop, or a lock, kept from starting. */
const NOT_RUN_TURN_STOPPED = 'Not run: the operator stopped the turn.'
/** The same when only the caller's own signal fired: a closed dialog, a spent time limit. */
const NOT_RUN_WORK_STOPPED = 'Not run: the work it was part of had been stopped.'

/**
 * Process one model response's tool calls and stream their results.
 *
 * Calls that only look something up run together, at most
 * `chatParallelCalls.maxParallelCalls` at a time; a call that changes anything
 * runs alone, in the model's order (`planToolCallSteps`,
 * `lib/tools/parallel-calls.ts` — the one place that decides which is which).
 * Whatever order the calls finish in, `toolMessages` and `generatedImagePaths`
 * come back in call order, and each `toolResult` frame carries its call's
 * position, so every reader pairs a result with its call.
 *
 * A call marked `argumentsUnreadable` (`readRequestedToolCalls`) is answered in
 * its place with a refusal and never reaches the executor.
 *
 * A Stop halts the rest of the batch. The turn's stop, the run's and the
 * caller's `signal` are read before each call, in a parallel step too. A call
 * already running goes on to its end; one not started is answered as not run
 * (`rejected: 'stopped'`), because providers need every call answered.
 */
export async function processToolCalls(
  toolCalls: Array<{ name: string; arguments: Record<string, unknown>; callId?: string; argumentsUnreadable?: true; unreadableForm?: UnreadableCallForm }>,
  toolContext: ToolExecutionContext,
  controller: StreamController,
  encoder: TextEncoder,
  statusContext?: { characterName: string; characterId: string },
  options?: { signal?: AbortSignal }
): Promise<ToolProcessingResult> {
  // Send tool detection info with tool names for proper UI handling
  safeEnqueue(controller, encodeFrame(encoder, {
    kind: 'toolsDetected',
    names: toolCalls.map(tc => tc.name),
    arguments: toolCalls.map(tc => tc.arguments),
  }))

  const steps = planToolCallSteps(toolCalls, {
    customToolEffects: toolContext.customToolEffects,
    pluginToolEffects: toolContext.pluginToolEffects,
  })
  // The cap is read once per response, and only when something could use it.
  const limit = steps.some(step => step.parallel)
    ? (await readOr(ChatParallelCallsSettingsSchema.parse({}), getChatParallelCallsSettings, 'the tool calls run at the default number at once')).maxParallelCalls
    : 1

  const outcomes = new Array<ToolCallOutcome | undefined>(toolCalls.length)

  const runCall = async (toolIndex: number): Promise<void> => {
    const toolCall = toolCalls[toolIndex]

    const answerUnrun = (content: string, rejected: 'unreadable' | 'stopped'): void => {
      outcomes[toolIndex] = {
        message: { toolName: toolCall.name, success: false, content, arguments: toolCall.arguments, callId: toolCall.callId, rejected },
        images: [],
      }
      safeEnqueue(controller, encodeFrame(encoder, {
        kind: 'toolResult',
        index: toolIndex,
        name: toolCall.name,
        success: false,
        result: null,
        error: content,
      }))
    }

    const turnStopped = isCurrentTurnStopped() || isCurrentRunStopped()
    if (turnStopped || options?.signal?.aborted) {
      logger.debug('Not running a tool call: stopped before it began', {
        chatId: toolContext.chatId,
        toolName: toolCall.name,
        toolIndex,
        batchSize: toolCalls.length,
        by: turnStopped ? 'turn' : 'caller',
      })
      answerUnrun(turnStopped ? NOT_RUN_TURN_STOPPED : NOT_RUN_WORK_STOPPED, 'stopped')
      return
    }

    if (toolCall.argumentsUnreadable) {
      logger.debug('Not running a tool call that could not be read', {
        chatId: toolContext.chatId,
        toolName: toolCall.name,
        unreadableForm: toolCall.unreadableForm,
      })
      answerUnrun(unreadableCallMessage(toolCall.name, toolCall.unreadableForm), 'unreadable')
      return
    }

    // Update status for each tool as it starts executing
    if (statusContext) {
      safeEnqueue(controller, encodeStatusEvent(encoder, {
        stage: 'tool_executing',
        message: `Running ${toolCall.name}...`,
        toolName: toolCall.name,
        characterName: statusContext.characterName,
        characterId: statusContext.characterId,
      }))
    }

    const toolResult = await executeToolCallWithContext(toolCall, toolContext)

    const images: GeneratedImage[] = []
    if (toolResult.success && Array.isArray(toolResult.result)) {
      for (const img of toolResult.result) {
        if (img.filepath && img.id) {
          images.push({
            id: img.id,
            filename: img.filename,
            filepath: img.filepath,
            mimeType: img.mimeType || 'image/png',
            size: img.size || 0,
            width: img.width,
            height: img.height,
            sha256: img.sha256,
          })
        }
      }
    }

    let resultText: string
    if (!toolResult.success) {
      resultText = `Error: ${toolResult.error || 'Unknown error'}${toolResult.message ? ` - ${toolResult.message}` : ''}`
    } else if (toolResult.toolName === 'generate_image') {
      resultText = generatedPicturesText((toolResult.result as unknown[])?.length || 1, toolResult.metadata?.failedPictures ?? 0)
    } else if (toolResult.toolName === 'show_image') {
      resultText = `Attached ${(toolResult.result as unknown[])?.length || 1} kept image(s)`
    } else if (isResearchKitResult(toolResult.result)) {
      // The research kit answers in text, already cut under its ceiling.
      resultText = toolResult.result.kitText
    } else if (toolResult.toolName === 'search' && hasFormattedText(toolResult.result)) {
      // Search's rendered text already says everything the model needs (memory
      // ids included); the raw `results` array beside it would send every hit
      // twice. The live tool card still gets the whole object below.
      resultText = toolResult.result.formattedText
      logger.debug('Search result sent to the model as rendered text', {
        chars: resultText.length,
      })
    } else {
      resultText = JSON.stringify(toolResult.result, null, 2)
    }

    outcomes[toolIndex] = {
      message: {
        toolName: toolResult.toolName,
        success: toolResult.success,
        content: resultText,
        arguments: toolCall.arguments,
        callId: toolCall.callId,
        metadata: toolResult.metadata,
        ...(images.length > 0 ? { imageIds: images.map(img => img.id) } : {}),
      },
      images,
    }

    // Build tool result payload. On failure, carry the human-readable error
    // text (same string persisted as the tool message's content) so live UIs
    // can show a useful message instead of a generic "failed" — the result
    // field itself is often null on error. `index` is the call's position in
    // the response, which is how a reader pairs it with its call when results
    // arrive out of order.
    safeEnqueue(controller, encodeFrame(encoder, {
      kind: 'toolResult',
      index: toolIndex,
      name: toolResult.toolName,
      success: toolResult.success,
      result: toolResult.result,
      ...(toolResult.success ? {} : { error: resultText }),
    }))
  }

  for (const step of steps) {
    if (!step.parallel || limit <= 1) {
      for (const toolIndex of step.indices) await runCall(toolIndex)
      continue
    }

    logger.debug('Running read-only tool calls together', {
      chatId: toolContext.chatId,
      tools: step.indices.map(i => toolCalls[i].name),
      limit,
    })
    // Every call of the step settles before a failure is reported, so nothing
    // is left running behind a turn that has already given up; the failure
    // reported is the earliest call's, as it would be one at a time.
    const failures = await mapLimited(step.indices, limit, async (toolIndex) => {
      try {
        await runCall(toolIndex)
        return null
      } catch (error) {
        return { error }
      }
    })
    const failed = failures.find(f => f !== null)
    if (failed) throw failed.error
  }

  const toolMessages: ToolMessage[] = []
  const generatedImagePaths: GeneratedImage[] = []
  for (const outcome of outcomes) {
    if (!outcome) continue
    toolMessages.push(outcome.message)
    generatedImagePaths.push(...outcome.images)
  }
  return { toolMessages, generatedImagePaths }
}

/**
 * Save tool messages to the chat and link generated images. Each row carries,
 * and each picture is filed under, only its own call (`ToolMessage.imageIds`).
 */
export async function saveToolMessages(
  repos: ReturnType<typeof getRepositories>,
  chatId: string,
  toolMessages: ToolMessage[],
  generatedImagePaths: GeneratedImage[],
  characterId?: string,
  participantId?: string,
  whisperContext?: ToolWhisperContext,
  /**
   * `createdAt` files the rows at a chosen moment instead of now — the
   * Concierge's "Try uncensored" puts a retried picture beside the original.
   */
  options?: { createdAt?: string }
): Promise<{ firstToolMessageId: string | null; generatedImageIds: string[] }> {
  let firstToolMessageId: string | null = null
  const generatedImageIds: string[] = generatedImagePaths.map(img => img.id)
  // The rows each picture belongs to. More than one when several calls attach
  // the same picture (`show_image`).
  const rowsByImageId = new Map<string, string[]>()

  for (const toolMsg of toolMessages) {
    const toolMessageId = crypto.randomUUID()
    // The row shows its own call's pictures, never the rest of the turn's.
    const toolAttachments = [...new Set(toolMsg.imageIds ?? [])]

    const targetParticipantIds = computeToolMessageTargets(toolMsg.toolName, whisperContext, participantId, toolMsg.arguments)

    const toolMessage = {
      id: toolMessageId,
      type: 'message' as const,
      role: 'TOOL' as const,
      participantId: participantId ?? null,
      targetParticipantIds,
      content: JSON.stringify({
        toolName: toolMsg.toolName,
        success: toolMsg.success,
        result: toolMsg.content,
        arguments: toolMsg.arguments,
        callId: toolMsg.callId,
        // Another message is this run's single visible artifact; this row is
        // persisted for threading and the model, but rendered by nobody.
        ...(DELEGATED_DISPLAY_TOOLS.has(toolMsg.toolName) ? { delegatedDisplay: true } : {}),
        // Prose offset where the character paused to call this tool, used by the
        // Salon UI to splice the block back into the message at that point.
        // Omitted (not null) when unavailable so legacy/end-anchored rows fall
        // through to bottom-of-bubble rendering.
        ...(typeof toolMsg.anchorOffset === 'number' ? { anchorOffset: toolMsg.anchorOffset } : {}),
        // Turn-monotonic sequence shared with reasoning segments so the Salon
        // orders same-offset thinking/tool items in true emission order.
        ...(typeof toolMsg.seq === 'number' ? { seq: toolMsg.seq } : {}),
        provider: toolMsg.metadata?.provider,
        model: toolMsg.metadata?.model,
        prompt: toolMsg.metadata?.expandedPrompt,
      }),
      createdAt: options?.createdAt ?? new Date().toISOString(),
      attachments: toolAttachments,
      // An image refused on the way carries the Concierge's call sheet — the
      // image profiles tried, in order (`generateImageWithConciergeFailover`).
      ...(toolMsg.metadata?.routeTrail && toolMsg.metadata.routeTrail.length > 0
        ? { routeTrail: toolMsg.metadata.routeTrail }
        : {}),
    }
    if (toolMsg.metadata?.routeTrail && toolMsg.metadata.routeTrail.length > 0) {
      logger.debug('Writing a Concierge route trail on a TOOL message', {
        chatId,
        toolMessageId,
        toolName: toolMsg.toolName,
        trailLength: toolMsg.metadata.routeTrail.length,
      })
    }
    await repos.chats.addMessage(chatId, toolMessage)

    if (!firstToolMessageId) {
      firstToolMessageId = toolMessageId
    }
    for (const imageId of toolAttachments) {
      rowsByImageId.set(imageId, [...(rowsByImageId.get(imageId) ?? []), toolMessageId])
    }
  }

  // Link each picture to its own call's row and add character tag
  for (const imageId of new Set(generatedImageIds)) {
    const messageIds = rowsByImageId.get(imageId) ?? []
    if (messageIds.length === 0) {
      logger.warn('Generated picture belongs to no tool message; it is filed under none', { chatId, imageId })
    }
    try {
      if (!(await linkStoreTakesWrites(imageId, 'tool-execution'))) {
        logger.debug('A generated picture is not filed for its message: its store takes no write', { chatId, imageId })
        continue
      }
      // The picture's link meta and subjects are its only record (refactor
      // 4.17 Phase 8 part 2): no `files` row edit.
      for (const messageId of messageIds) {
        await repos.docMountLinkMeta.addSubject(imageId, messageId)
      }
      // Add character tag so it shows up in character's gallery
      if (characterId) {
        await repos.docMountLinkMeta.addTag(imageId, characterId)
      }
      logger.debug('Filed a generated picture for its tool message', { imageId, messageIds, characterId: characterId ?? null })
    } catch (error) {
      logger.warn('Failed to link/tag generated image', {
        imageId,
        error: getErrorMessage(error),
      })
    }
  }

  return { firstToolMessageId, generatedImageIds }
}

/**
 * Detect tool calls in a response
 */
export function detectToolCallsInResponse(
  response: unknown,
  provider: string
): Array<{ name: string; arguments: Record<string, unknown>; callId?: string }> {
  return detectToolCalls(response, provider)
}

/**
 * Create tool execution context
 */
export function createToolContext(
  chatId: string,
  userId: string,
  characterId: string,
  characterParticipantId: string,
  imageProfileId?: string | null,
  embeddingProfileId?: string,
  projectId?: string | null,
  browserUserAgent?: string,
  loadedMemories?: LoadedMemoriesContext,
): ToolExecutionContext {
  return {
    chatId,
    userId,
    imageProfileId: imageProfileId || undefined,
    characterId,
    embeddingProfileId,
    callingParticipantId: characterParticipantId,
    projectId: projectId || undefined,
    browserUserAgent,
    loadedMemories,
    ...newWardrobeTurnContainers(),
  }
}
