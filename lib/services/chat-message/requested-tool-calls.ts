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
 * A call written in the reply's text follows the same rule. The text cannot
 * show it, because half a Simple JSON call is repaired into a whole one, so
 * every text pass asks `textToolCallCutOff` about the ending first. A Text-block
 * loop reads its calls through `readRequestedTextBlockCalls`.
 *
 * @module services/chat-message/requested-tool-calls
 */

import { createServiceLogger } from '@/lib/logging/create-logger'
import { closedBeforeFinishing, endedWithoutFinishReason, extractFinishReason, isTruncatedFinishReason } from '@/lib/llm/extract-finish-reason'
import { findIncompleteToolCalls, hasCallWithNoArgumentText } from '@/lib/llm/incomplete-tool-calls'
import {
  convertTextBlockToToolCallRequest,
  findUnfinishedTextBlock,
  parseTextBlockCalls,
  stripTextBlockMarkers,
  stripUnfinishedTextBlock,
} from '@/lib/tools/legacy/text-block-parser'
import { detectToolCallsInResponse } from './tool-execution.service'
import type { ToolProcessingResult } from './types'

const logger = createServiceLogger('RequestedToolCalls')

/**
 * Why a reply's calls cannot be trusted: it reached the output-token limit, or
 * it ended partway through a call and the provider never said why (#1091).
 */
export type ToolCallCutOff = 'output-limit' | 'no-finish-reason'

/** A tool call read from a reply's text, which has no call id. */
export interface RequestedTextToolCall {
  name: string
  arguments: Record<string, unknown>
  callId?: string
}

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
 * model did ask for them, and must be told they did not run. Anthropic's parser
 * skips none, so a call it already gave is not added twice.
 */
export function readRequestedToolCalls(rawResponse: unknown, provider: string) {
  const toolCalls = detectToolCallsInResponse(rawResponse, provider)
  const unfinished = findIncompleteToolCalls(rawResponse)
  const cutOff = cutOffCause(rawResponse, provider, unfinished.length)
  if (!cutOff) return { toolCalls, cutOff }

  const read = new Set(toolCalls.map(tc => tc.callId).filter(Boolean))
  const incomplete = unfinished.filter(tc => !tc.callId || !read.has(tc.callId))

  logger.debug('Response was cut off', {
    provider,
    cutOff,
    wholeToolCalls: toolCalls.length,
    incompleteToolCalls: incomplete.map(tc => tc.name),
  })
  return { toolCalls: [...toolCalls, ...incomplete], cutOff }
}

/**
 * Why the calls written in a reply's text cannot be trusted, or null when they
 * can be run: the reply reached a limit, its stream closed before the model had
 * finished, or it gave no reason and `response` ends inside a `[[TOOL …]]`
 * block. For a protocol other than Text-block pass an empty `response`: only
 * the ending can tell there.
 */
export function textToolCallCutOff(rawResponse: unknown, provider: string, response: string): ToolCallCutOff | null {
  const finishReason = extractFinishReason(rawResponse)
  if (isTruncatedFinishReason(finishReason)) return 'output-limit'
  if (finishReason !== null) return null
  return closedBeforeFinishing(rawResponse, provider) || findUnfinishedTextBlock(response) ? 'no-finish-reason' : null
}

/** The call a cut-off reply was still writing as a text block: none, or one. */
export function unfinishedTextBlockCalls(response: string): RequestedTextToolCall[] {
  const unfinished = findUnfinishedTextBlock(response)
  return unfinished ? [{ name: unfinished.name, arguments: {} }] : []
}

/**
 * The text-block calls a reply asks for, why they were cut off (`cutOff`, null
 * when they were not), and its prose without the markers. As with native calls,
 * the one a cut-off reply was still writing is listed with the others, because
 * the model must be told that it did not run. A reply with no call keeps its
 * text as it is.
 */
export function readRequestedTextBlockCalls(
  rawResponse: unknown,
  provider: string,
  response: string,
): { toolCalls: RequestedTextToolCall[]; cutOff: ToolCallCutOff | null; prose: string } {
  const cutOff = textToolCallCutOff(rawResponse, provider, response)
  const whole = parseTextBlockCalls(response).map(convertTextBlockToToolCallRequest)
  const unfinished = cutOff ? unfinishedTextBlockCalls(response) : []
  const toolCalls = [...whole, ...unfinished]
  if (toolCalls.length === 0) return { toolCalls, cutOff, prose: response }

  logger.debug('Read text-block tool calls', {
    provider,
    cutOff,
    wholeToolCalls: whole.map(tc => tc.name),
    incompleteToolCalls: unfinished.map(tc => tc.name),
  })
  return { toolCalls, cutOff, prose: stripTextBlockMarkers(cutOff ? stripUnfinishedTextBlock(response) : response) }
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
