/**
 * Request Full Context Tool Handler
 * Context Compression Feature
 *
 * This handler sets a flag on the chat metadata to trigger
 * a full context reload on the next message, bypassing compression.
 */

import { getRepositories } from '@/lib/repositories/factory'
import { logger } from '@/lib/logger'
import {
  RequestFullContextToolOutput,
  validateRequestFullContextInput,
} from '../request-full-context-tool'
import { toError } from '@/lib/error-utils'
import { publicErrorMessage } from '@/lib/public-error-text'

/**
 * Context required for request full context execution
 */
export interface RequestFullContextToolContext {
  /** Chat ID to set the flag on */
  chatId: string
}

/**
 * Execute the request full context tool
 *
 * Sets a flag on the chat metadata that will be checked on the next
 * message to bypass context compression and provide full context.
 *
 * @param input - The tool input parameters (none required)
 * @param context - Execution context including chat ID
 * @returns Tool output with confirmation message
 */
export async function executeRequestFullContextTool(
  input: unknown,
  context: RequestFullContextToolContext
): Promise<RequestFullContextToolOutput> {
  try {
    // Validate input (should always pass since no params required)
    const parsed = validateRequestFullContextInput(input)
    if (!parsed) {
      return {
        success: false,
        message: 'Invalid input format',
      }
    }

    const repos = getRepositories()

    // Set the flag on the chat metadata
    const updated = await repos.chats.update(context.chatId, {
      requestFullContextOnNextMessage: true,
    })
    // Null says that the chat has gone. In the job child the write is buffered
    // and answers undefined.
    if (updated === null) {
      logger.warn('[RequestFullContext] The chat has gone; nothing was requested', { context: 'context-compression', chatId: context.chatId })
      return { success: false, message: 'This conversation is no longer there, so the full context was not requested.' }
    }

    logger.info('[RequestFullContext] Full context requested for next message', {
      context: 'context-compression',
      chatId: context.chatId,
    })

    return {
      success: true,
      message:
        'Full context will be provided on your next response. The next message will include the complete, uncompressed conversation history and system prompt.',
    }
  } catch (error) {
    logger.error(
      '[RequestFullContext] Tool execution error',
      { chatId: context.chatId },
      toError(error)
    )
    return {
      success: false,
      message:
        publicErrorMessage(error, 'Unknown error requesting full context'),
    }
  }
}

/**
 * Format request full context results for inclusion in conversation context
 *
 * @param result - The tool output to format
 * @returns Formatted string suitable for LLM context
 */
export function formatRequestFullContextResults(
  result: RequestFullContextToolOutput
): string {
  return result.message
}
