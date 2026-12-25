/**
 * What a reply asked for, and what to say when it was cut off mid-call.
 *
 * Every native tool loop (the Salon's, `runToolLoopCore` under the consoles and
 * the one-shot runs, the help chat and Carina) reads a response's calls here.
 * A reply that reached its output limit, or stopped partway through a call with
 * no reason given, cannot be trusted to carry the calls
 * the model meant: the half-written one is dropped by the provider's parser, or
 * arrives with empty arguments. So a loop runs none of a cut-off reply's calls;
 * it answers each with `cutOffToolResults` and asks the model again.
 *
 * @module services/chat-message/requested-tool-calls
 */

import { createServiceLogger } from '@/lib/logging/create-logger'
import { endedWithoutFinishReason, extractFinishReason, isTruncatedFinishReason } from '@/lib/llm/extract-finish-reason'
import { findIncompleteToolCalls, hasCallWithNoArgumentText } from '@/lib/llm/incomplete-tool-calls'
import { detectToolCallsInResponse } from './tool-execution.service'
import type { ToolProcessingResult } from './types'

const logger = createServiceLogger('RequestedToolCalls')

/**
 * Why a reply's calls cannot be trusted: it reached the output-token limit, or
 * it ended partway through a call and the provider never said why (#1091).
 */
export type ToolCallCutOff = 'output-limit' | 'no-finish-reason'

/**
 * The tool result returned for a tool call that was cut off mid-arguments. The
 * arguments JSON is incomplete (often missing required fields like `path`), so
 * the call is rejected rather than executed against half-parsed input. The
 * message tells the model how to recover.
 */
function buildToolTruncationMessage(toolName: string, cause: ToolCallCutOff): string {
  if (cause === 'no-finish-reason') {
    return `Rejected: this ${toolName} call came in a response that ended before its tool calls finished generating, so the call was NOT executed. The connection to the model was probably closed partway. Make the call again.`
  }
  return `Rejected: this ${toolName} call was cut off because the response reached the output token limit before the tool arguments finished generating. The arguments are incomplete, so the call was NOT executed. Retry with a smaller call — for file writes, write less content at once or use doc_str_replace for a targeted edit instead of rewriting the whole file — or ask the user to raise the output token limit (max_tokens) on this connection profile.`
}

/** Why `rawResponse`'s calls were cut off, or null when they can be run. */
function cutOffCause(rawResponse: unknown, provider: string, incompleteCalls: number): ToolCallCutOff | null {
  const finishReason = extractFinishReason(rawResponse)
  if (isTruncatedFinishReason(finishReason)) return 'output-limit'
  // Some servers never give a reason, so its absence alone condemns nothing:
  // calls that are whole still run. A half-written one shows where it stopped.
  if (finishReason !== null) return null
  if (incompleteCalls > 0) return 'no-finish-reason'
  // A call cut off right after its name reads as one with no arguments. Only a
  // provider that always gives a reason can be held to have cut it off.
  return endedWithoutFinishReason(rawResponse, provider) && hasCallWithNoArgumentText(rawResponse)
    ? 'no-finish-reason'
    : null
}

/**
 * The tool calls a response asks for, and why they were cut off (`cutOff`, null
 * when they were not). The provider's parser skips a call whose arguments are
 * not whole JSON, so in a cut-off response the skipped ones are added back: the
 * model did ask for them, and must be told they did not run.
 */
export function readRequestedToolCalls(rawResponse: unknown, provider: string) {
  const toolCalls = detectToolCallsInResponse(rawResponse, provider)
  const incomplete = findIncompleteToolCalls(rawResponse)
  const cutOff = cutOffCause(rawResponse, provider, incomplete.length)
  if (!cutOff) return { toolCalls, cutOff }

  logger.debug('Response was cut off', {
    provider,
    cutOff,
    wholeToolCalls: toolCalls.length,
    incompleteToolCalls: incomplete.map(tc => tc.name),
  })
  return { toolCalls: [...toolCalls, ...incomplete], cutOff }
}

/**
 * The results for a cut-off reply's calls, none of which ran: one recoverable
 * failure per call, since providers that pair calls with results by id need
 * every call answered.
 */
export function cutOffToolResults(
  toolCalls: ReadonlyArray<{ name: string; arguments: Record<string, unknown>; callId?: string }>,
  cause: ToolCallCutOff,
): ToolProcessingResult {
  return {
    toolMessages: toolCalls.map(tc => ({
      toolName: tc.name,
      success: false,
      content: buildToolTruncationMessage(tc.name, cause),
      callId: tc.callId,
      arguments: tc.arguments,
    })),
    generatedImagePaths: [],
  }
}
