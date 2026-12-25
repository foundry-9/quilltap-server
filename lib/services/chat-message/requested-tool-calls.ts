/**
 * What a reply asked for, and what to say when it was cut off mid-call.
 *
 * Every native tool loop (the Salon's, `runToolLoopCore` under the consoles and
 * the one-shot runs, the help chat and Carina) reads a response's calls here.
 * A reply that reached its output limit cannot be trusted to carry the calls
 * the model meant: the half-written one is dropped by the provider's parser, or
 * arrives with empty arguments. So a loop runs none of a cut-off reply's calls;
 * it answers each with `cutOffToolResults` and asks the model again.
 *
 * @module services/chat-message/requested-tool-calls
 */

import { createServiceLogger } from '@/lib/logging/create-logger'
import { extractFinishReason, isTruncatedFinishReason } from '@/lib/llm/extract-finish-reason'
import { findIncompleteToolCalls } from '@/lib/llm/incomplete-tool-calls'
import { detectToolCallsInResponse } from './tool-execution.service'
import type { ToolProcessingResult } from './types'

const logger = createServiceLogger('RequestedToolCalls')

/**
 * The tool result returned for a tool call that was cut off mid-arguments by
 * the output-token limit. The arguments JSON is incomplete (often missing
 * required fields like `path`), so the call is rejected rather than executed
 * against half-parsed input. The message tells the model how to recover.
 */
function buildToolTruncationMessage(toolName: string): string {
  return `Rejected: this ${toolName} call was cut off because the response reached the output token limit before the tool arguments finished generating. The arguments are incomplete, so the call was NOT executed. Retry with a smaller call — for file writes, write less content at once or use doc_str_replace for a targeted edit instead of rewriting the whole file — or ask the user to raise the output token limit (max_tokens) on this connection profile.`
}

/**
 * The tool calls a response asks for, and whether the response was cut off at
 * the output-token limit. The provider's parser skips a call whose arguments
 * are not whole JSON, so in a cut-off response the skipped ones are added
 * back: the model did ask for them, and must be told they did not run.
 */
export function readRequestedToolCalls(rawResponse: unknown, provider: string) {
  const toolCalls = detectToolCallsInResponse(rawResponse, provider)
  const truncated = isTruncatedFinishReason(extractFinishReason(rawResponse))
  if (!truncated) return { toolCalls, truncated }

  const incomplete = findIncompleteToolCalls(rawResponse)
  logger.debug('Response was cut off at the output-token limit', {
    provider,
    wholeToolCalls: toolCalls.length,
    incompleteToolCalls: incomplete.map(tc => tc.name),
  })
  return { toolCalls: [...toolCalls, ...incomplete], truncated }
}

/**
 * The results for a cut-off reply's calls, none of which ran: one recoverable
 * failure per call, since providers that pair calls with results by id need
 * every call answered.
 */
export function cutOffToolResults(
  toolCalls: ReadonlyArray<{ name: string; arguments: Record<string, unknown>; callId?: string }>,
): ToolProcessingResult {
  return {
    toolMessages: toolCalls.map(tc => ({
      toolName: tc.name,
      success: false,
      content: buildToolTruncationMessage(tc.name),
      callId: tc.callId,
      arguments: tc.arguments,
    })),
    generatedImagePaths: [],
  }
}
