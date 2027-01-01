/**
 * Turn Stream — the SSE stream a Salon turn (or a chain of them) runs in.
 *
 * Every Salon stream has the same lifecycle: it runs under one turn-control
 * handle (so the operator's Stop and raised hand reach every turn it carries),
 * pings keep-alives while a turn is quiet, and on any throw emits one error
 * frame that says what of the operator's submission had already been saved.
 * `openTurnStream` is that lifecycle; the send path and the storyteller run
 * supply only the body.
 */

import { z } from 'zod'
import { createServiceLogger } from '@/lib/logging/create-logger'
import { runWithTurnControl } from '@/lib/chat/turn-control'
import { isCurrentRunStopped } from '@/lib/process/stoppable-runs'
import { getRepositories } from '@/lib/repositories/factory'
import { isInvalidRowError, isReadFailure } from '@/lib/database/repository-errors'
import { getErrorMessage } from '@/lib/error-utils'
import { publicErrorMessage } from '@/lib/public-error-text'
import { pauseForStop } from './stop-pause'
import { encodeErrorEvent, encodeKeepAlive, safeClose, safeEnqueue } from './streaming.service'

const logger = createServiceLogger('TurnStream')

/**
 * What of the operator's submission has reached the database during one send
 * request. Flipped by the operator-post recorder right after each write
 * succeeds and read by `handleStreamError`, so the error frame can tell the
 * Salon whether the typed text has a row to fall back on or exists only in the
 * client (bug 241). Chained turns run in continue mode and never flip it.
 */
export interface SubmissionLedger {
  userMessagePersisted: boolean
  pendingToolResultsPersisted: boolean
}

export function newSubmissionLedger(): SubmissionLedger {
  return { userMessagePersisted: false, pendingToolResultsPersisted: false }
}

/**
 * Open a Salon turn stream. `body` writes its frames to the controller; the
 * stream is closed when it returns, and an error frame is emitted (and the
 * stream closed) if it throws. A lock ends it as the operator's Stop does; one
 * that begins while the instance is locking gets the error frame at once.
 *
 * A client that goes away does not end it: the body runs to its end, and its
 * frames are dropped (`safeEnqueue`).
 */
export function openTurnStream(
  chatId: string,
  body: (
    controller: ReadableStreamDefaultController<Uint8Array>,
    encoder: TextEncoder,
    ledger: SubmissionLedger
  ) => Promise<void>,
  options: { opening?: boolean } = {}
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  const ledger = newSubmissionLedger()

  return new ReadableStream({
    async start(controller) {
      try {
        await runWithTurnControl(chatId, async () => {
          try {
            await body(controller, encoder, ledger)
            await pauseIfLocked(chatId)
            safeClose(controller)
          } catch (error) {
            await pauseIfLocked(chatId)
            handleStreamError(error, controller, encoder, { chatId, ledger })
          }
        }, {
          keepAlive: () => safeEnqueue(controller, encodeKeepAlive(encoder)),
          close: () => safeClose(controller),
          opening: options.opening,
        })
      } catch (error) {
        handleStreamError(error, controller, encoder, { chatId, ledger })
      }
    },
    cancel() {
      logger.debug('[TurnStream] The client went away; the turn goes on without it', { chatId })
    },
  })
}

/**
 * A stream the lock stopped leaves its room paused, as the operator's Stop
 * does before it aborts one. A chat still opening is not paused: the next open
 * resumes its opening, greeting included.
 */
async function pauseIfLocked(chatId: string): Promise<void> {
  if (!isCurrentRunStopped()) return
  try {
    const repos = getRepositories()
    const chat = await repos.chats.findById(chatId)
    if (!chat) return
    if ((await repos.chats.getOpeningState(chatId)).state !== 'done') {
      logger.debug('[TurnStream] A lock fell on a chat still opening; its room is not paused', { chatId })
      return
    }
    await pauseForStop(repos, chat)
  } catch (error) {
    logger.warn('[TurnStream] Could not pause the room of a stream the lock stopped', {
      chatId,
      error: getErrorMessage(error),
    })
  }
}

/** What an error frame says of the error behind it. */
export function describeStreamError(error: unknown): { errorType: string; errorMessage: string } {
  if (error instanceof z.ZodError) {
    const firstError = error.issues[0]
    return {
      errorType: 'validation',
      errorMessage: firstError
        ? `Validation error: ${firstError.message} at ${firstError.path.join('.')}`
        : 'Response validation failed',
    }
  }
  if (error instanceof Error && (isInvalidRowError(error) || isReadFailure(error))) {
    return { errorType: error.name, errorMessage: publicErrorMessage(error) }
  }
  if (error instanceof Error) return { errorType: error.name, errorMessage: error.message }
  return { errorType: 'unknown', errorMessage: 'Unknown error' }
}

/**
 * Emit the error frame for a turn that threw, then close the stream.
 */
export function handleStreamError(
  error: unknown,
  controller: ReadableStreamDefaultController<Uint8Array>,
  encoder: TextEncoder,
  context: { chatId: string; ledger: SubmissionLedger }
): void {
  const { chatId, ledger } = context
  logger.error('Streaming error', {
    chatId,
    userMessagePersisted: ledger.userMessagePersisted,
    pendingToolResultsPersisted: ledger.pendingToolResultsPersisted,
  }, error as Error)

  const { errorType, errorMessage } = describeStreamError(error)

  logger.debug('[TurnStream] Emitting error frame', {
    chatId,
    errorType,
    userMessagePersisted: ledger.userMessagePersisted,
    pendingToolResultsPersisted: ledger.pendingToolResultsPersisted,
  })
  // Safe methods: the stream may already be closed (client gone).
  safeEnqueue(controller, encodeErrorEvent(encoder, 'Failed to generate response', errorType, errorMessage, {
    userMessagePersisted: ledger.userMessagePersisted,
    pendingToolResultsPersisted: ledger.pendingToolResultsPersisted,
  }))
  safeClose(controller)
}
