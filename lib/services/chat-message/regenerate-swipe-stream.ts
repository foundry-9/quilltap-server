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

import { logger } from '@/lib/logger'
import { regenerateMessageAsSwipe, type RegenerateSwipeOptions } from './regenerate-swipe.service'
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
import { runStoppable } from '@/lib/process/stoppable-runs'
import { getErrorMessage, toError } from '@/lib/error-utils'

export function streamSwipeRegeneration(
  options: Omit<RegenerateSwipeOptions, 'onProgress'>,
  logContext: string,
): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        const newSwipe = await runStoppable('regenerate-swipe', () => regenerateMessageAsSwipe({
          ...options,
          onProgress: (event) => {
            if (event.kind === 'status') {
              safeEnqueue(controller, encodeStatusEvent(encoder, event))
            } else if (event.kind === 'delta') {
              safeEnqueue(controller, encodeContentChunk(encoder, event.content))
            } else {
              safeEnqueue(controller, encodeReasoningChunk(encoder, event.reasoning))
            }
          },
        }), { close: () => safeClose(controller) })

        safeEnqueue(controller, encodeFrame(encoder, { kind: 'swipeDone', message: newSwipe }))
      } catch (error) {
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
