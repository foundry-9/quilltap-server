/**
 * Regenerate-Swipe Stream — a swipe regeneration narrated as an SSE stream.
 *
 * One transport for every way a line gets re-rolled: the ordinary regenerate
 * (`POST /api/v1/messages/[id]?action=swipe&stream=1`) and the Concierge's
 * "Try uncensored" (`POST /api/v1/chats/[id]/messages/[messageId]?action=retry-uncensored`).
 * Each step is reported as it happens — a `status` line, `content` deltas
 * (append) and cumulative `reasoning` (replace) — then a final `swipeDone` carrying
 * the persisted swipe. A failure after the stream has opened is an `error`
 * event, because the headers are long gone; a caller that can refuse the
 * request outright must do so *before* calling this.
 *
 * @module services/chat-message/regenerate-swipe-stream
 */

import { endedWithoutFinishReason } from '@/lib/llm/extract-finish-reason'
import { logger } from '@/lib/logger'
import type { MessageEvent } from '@/lib/schemas/types'
import { regenerateMessageAsSwipe, SwipeStoppedError, type RegenerateSwipeOptions } from './regenerate-swipe.service'
import {
  encodeContentChunk,
  encodeReasoningChunk,
  encodeStatusEvent,
  encodeErrorEvent,
  safeClose,
  safeEnqueue,
} from './streaming.service'
import { sseStreamResponse } from './request-helpers'
import { encodeFrame } from '@/lib/chat/stream-frames'
import type { SettledLineMemories } from './message-edit-impact'
import { runWithTurnControl } from '@/lib/chat/turn-control'
import { getErrorMessage, toError } from '@/lib/error-utils'

/**
 * Regenerate a line as a registered run of its chat (`lib/chat/turn-control.ts`):
 * a page that loads meanwhile is told a reply is being written, the operator's
 * Stop reaches it, and nothing is sent beside it. The routes call this, streamed
 * or not, right after `refuseSecondRun`, and never the generator itself.
 */
export function runSwipeRegeneration(
  options: RegenerateSwipeOptions,
  close?: () => void,
): Promise<MessageEvent> {
  return runWithTurnControl(options.chat.id, () => regenerateMessageAsSwipe(options), {
    label: 'regenerate-swipe',
    close,
  })
}

/** Which half of the memories' part failed, for the page to say; undefined when neither did. */
function memoryTroubleOf(memories: SettledLineMemories | null): 'not-removed' | 'not-reread' | undefined {
  if (memories?.memoryDeleteFailed) return 'not-removed'
  return memories?.memoryRegenerateFailed ? 'not-reread' : undefined
}

export function streamSwipeRegeneration(
  options: Omit<RegenerateSwipeOptions, 'onProgress'>,
  logContext: string,
): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let memories: SettledLineMemories | null = null
      try {
        const newSwipe = await runSwipeRegeneration({
          ...options,
          onProgress: (event) => {
            if (event.kind === 'status') {
              safeEnqueue(controller, encodeStatusEvent(encoder, event))
            } else if (event.kind === 'delta') {
              safeEnqueue(controller, encodeContentChunk(encoder, event.content))
            } else if (event.kind === 'memories') {
              memories = event.outcome
            } else {
              safeEnqueue(controller, encodeReasoningChunk(encoder, event.reasoning))
            }
          },
        }, () => safeClose(controller))

        safeEnqueue(controller, encodeFrame(encoder, {
          kind: 'swipeDone',
          message: newSwipe,
          endedWithoutReason: endedWithoutFinishReason(newSwipe.rawResponse, newSwipe.provider) || undefined,
          memoryTrouble: memoryTroubleOf(memories),
        }))
      } catch (error) {
        if (error instanceof SwipeStoppedError) {
          safeEnqueue(controller, encodeErrorEvent(encoder, 'Stopped', 'stopped', error.message))
          return
        }
        logger.error(
          `${logContext} Streaming swipe generation failed`,
          { messageId: options.targetMessage.id, chatId: options.chat.id },
          toError(error)
        )
        safeEnqueue(
          controller,
          encodeErrorEvent(
            encoder,
            'Failed to generate alternative response',
            'regenerate_failed',
            getErrorMessage(error)
          )
        )
      } finally {
        safeClose(controller)
      }
    },
  })

  return sseStreamResponse(stream)
}
