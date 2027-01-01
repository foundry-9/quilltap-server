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
 * A reply that finished can hold a call whose arguments are not valid JSON. That
 * one call is marked `argumentsUnreadable`, and `processToolCalls` answers it
 * with a refusal; the others run. So is a call that Gemini reported as malformed
 * and did not send.
 *
 * A loop asks the model again after a refusal, up to its own limit, except after
 * a reply that the provider's filter ended: `createCutOffRetryRule` allows one
 * more try, because the same content will probably be stopped again.
 *
 * @module services/chat-message/requested-tool-calls
 */

import { createServiceLogger } from '@/lib/logging/create-logger'
import { closedBeforeFinishing, endedWithoutFinishReason, extractFinishReason, isTruncatedFinishReason } from '@/lib/llm/extract-finish-reason'
import { findGarbledCall, findIncompleteToolCalls, findUnreadableToolCalls, hasCallWithNoArgumentText } from '@/lib/llm/incomplete-tool-calls'
import { isModerationFinishReason } from '@/lib/llm/moderation-finish-reason'
import {
  convertTextBlockToToolCallRequest,
  findUnfinishedTextBlock,
  parseTextBlockCalls,
  stripTextBlockMarkers,
  stripUnfinishedTextBlock,
} from '@/lib/tools/legacy/text-block-parser'
import { describeCall, UNREADABLE_CALL_NAME, type UnreadableCallForm } from '@/lib/tools/unreadable-call'
import { submittedAnswer } from '@/lib/services/agent-loop/submit-final-response'
import { detectToolCallsInResponse } from './tool-execution.service'
import type { StreamingState, ToolCallCutOff, ToolMessage, ToolProcessingResult } from './types'

export type { ToolCallCutOff }

const logger = createServiceLogger('RequestedToolCalls')

/** A tool call read from a reply. One written in its text has no call id. */
export interface RequestedToolCall {
  name: string
  arguments: Record<string, unknown>
  callId?: string
  /** Its arguments were not valid JSON: it must be answered, and never run. */
  argumentsUnreadable?: true
  /** Set with it when not even the call itself could be read. */
  unreadableForm?: UnreadableCallForm
  /** A `submit_final_response` whose `response` stops where the reply did: `submittedAnswer` weighs it against the prose. */
  answerCutShort?: true
}

/**
 * The tool result returned for a tool call that was cut off mid-arguments. The
 * arguments JSON is incomplete (often missing required fields like `path`), so
 * the call is rejected rather than executed against half-parsed input. The
 * message tells the model how to recover.
 */
function buildToolTruncationMessage(toolName: string, cause: ToolCallCutOff): string {
  const call = describeCall(toolName)
  if (cause === 'no-finish-reason') {
    return `Rejected: ${call} came in a response that ended before its tool calls finished generating, so the call was NOT executed. The connection to the model was probably closed partway. Make the call again.`
  }
  if (cause === 'refused') {
    return `Rejected: ${call} came in a response that the provider's content filter ended before its tool calls were finished, so the call was NOT executed. The same content will probably be stopped again. Change it, or go on without this call.`
  }
  return `Rejected: ${call} was cut off because the response reached the output token limit before the tool arguments finished generating. The arguments are incomplete, so the call was NOT executed. Retry with a smaller call — for file writes, write less content at once or use doc_str_replace for a targeted edit instead of rewriting the whole file — or ask the user to raise the output token limit (max_tokens) on this connection profile.`
}

/** The cause a reply states for having ended early: a limit, or the provider's filter. */
function statedCutOff(finishReason: string | null): ToolCallCutOff | null {
  if (isTruncatedFinishReason(finishReason)) return 'output-limit'
  return isModerationFinishReason(finishReason) ? 'refused' : null
}

/** Why `rawResponse`'s calls were cut off, or null when they can be run. */
function cutOffCause(rawResponse: unknown, provider: string, incompleteCalls: number): ToolCallCutOff | null {
  const finishReason = extractFinishReason(rawResponse)
  const stated = statedCutOff(finishReason)
  if (stated) return stated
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
 * skips none, so a call it already gave is not added twice. In a response that
 * was not cut off, a call with broken arguments is marked `argumentsUnreadable`.
 */
export function readRequestedToolCalls(
  rawResponse: unknown,
  provider: string,
): { toolCalls: RequestedToolCall[]; cutOff: ToolCallCutOff | null } {
  const toolCalls = detectToolCallsInResponse(rawResponse, provider)
  const unfinished = findIncompleteToolCalls(rawResponse)
  const cutOff = cutOffCause(rawResponse, provider, unfinished.length)
  if (!cutOff) return { toolCalls: withUnreadableCalls(toolCalls, rawResponse, provider), cutOff }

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

/** A finished response's calls, the ones nobody can read marked, or added where the parser skipped them. */
function withUnreadableCalls(toolCalls: RequestedToolCall[], rawResponse: unknown, provider: string): RequestedToolCall[] {
  const garbled = toolCalls.length === 0 ? findGarbledCall(rawResponse) : null
  if (garbled) {
    logger.warn('The provider reported a malformed tool call and sent none; the model will be told', {
      provider,
      toolName: garbled.name,
    })
    return [{ name: garbled.name ?? UNREADABLE_CALL_NAME, arguments: {}, argumentsUnreadable: true, unreadableForm: 'provider' }]
  }

  const unreadable = findUnreadableToolCalls(rawResponse).map((tc) => ({ ...tc, argumentsUnreadable: true as const }))
  if (unreadable.length === 0) return toolCalls

  logger.warn('Tool call arguments were not valid JSON; those calls will not run', {
    provider,
    toolCalls: toolCalls.length,
    unreadableToolCalls: unreadable.map((tc) => tc.name),
  })
  const byId = new Map(unreadable.filter((tc) => tc.callId).map((tc) => [tc.callId, tc]))
  const given = new Set(toolCalls.map((tc) => tc.callId).filter(Boolean))
  return [
    ...toolCalls.map((tc) => byId.get(tc.callId) ?? tc),
    ...unreadable.filter((tc) => !tc.callId || !given.has(tc.callId)),
  ]
}

/** Whether no call of a non-empty batch can run, so that the step is no repeat and no work. */
export function allArgumentsUnreadable(toolCalls: ReadonlyArray<{ argumentsUnreadable?: true }>): boolean {
  return toolCalls.length > 0 && toolCalls.every((tc) => tc.argumentsUnreadable)
}

/**
 * Whether a Stop kept some call of a batch from being run. A final answer sent
 * beside those calls may say that they were, so a loop does not file it.
 */
export function stopLeftCallsUnrun(toolMessages: ReadonlyArray<Pick<ToolMessage, 'rejected'>>): boolean {
  return toolMessages.some(({ rejected }) => rejected === 'stopped')
}

/**
 * Whether a reply's calls are something a turn can go on from: one of them can
 * run, or the reply was cut off and the rejections stay in the turn. The calls
 * of a filtered reply, and the ones nobody could read, are the rejections that
 * `dropRejectionsOfSilentTurn` drops, so with nothing beside them the reply
 * counts as an empty one.
 */
export function callsCanBeActedOn(
  toolCalls: ReadonlyArray<{ argumentsUnreadable?: true }>,
  cutOff: ToolCallCutOff | null,
): boolean {
  if (cutOff) return cutOff !== 'refused' && toolCalls.length > 0
  return toolCalls.some((tc) => !tc.argumentsUnreadable)
}

/**
 * Why the calls written in a reply's text cannot be trusted, or null when they
 * can be run: the reply reached a limit, the provider's filter ended it, its
 * stream closed before the model had finished, or it gave no reason and its
 * text ends inside a call. `endsInsideCall` answers the last for the caller's
 * protocol; it is asked only when nothing else tells.
 */
export function textToolCallCutOff(
  rawResponse: unknown,
  provider: string,
  endsInsideCall: () => boolean,
): ToolCallCutOff | null {
  const finishReason = extractFinishReason(rawResponse)
  if (finishReason !== null) return statedCutOff(finishReason)
  return closedBeforeFinishing(rawResponse, provider) || endsInsideCall() ? 'no-finish-reason' : null
}

/**
 * The call a cut-off reply was still writing as a text block: none, or one. It
 * has no arguments, except that a `submit_final_response` brings the answer as
 * far as it got: on a loop's last turn that is the answer. With a turn left the
 * call is refused like any other.
 */
export function unfinishedTextBlockCalls(response: string): RequestedToolCall[] {
  const unfinished = findUnfinishedTextBlock(response)
  if (!unfinished) return []
  const { name, finalAnswer } = unfinished
  if (finalAnswer === undefined) return [{ name, arguments: {} }]
  return [{ name, arguments: { response: finalAnswer }, answerCutShort: true }]
}

/**
 * What is kept of a Text-block reply that was stopped: its final answer, by the
 * same rule as on a loop's last turn (`submittedAnswer`), because nobody asks
 * the model again after a stop either. The markers are taken out.
 */
export function keptOfStoppedTextBlockReply(response: string): string {
  const calls: RequestedToolCall[] = [...parseTextBlockCalls(response).map(convertTextBlockToToolCallRequest), ...unfinishedTextBlockCalls(response)]
  const submitted = calls.find((call) => call.name === 'submit_final_response')
  const prose = stripTextBlockMarkers(stripUnfinishedTextBlock(response))
  const kept = submittedAnswer(submitted, prose)
  logger.debug('Read what to keep of a stopped text-block reply', {
    chars: response.length,
    kept: kept.length,
    finalAnswer: submitted !== undefined,
  })
  return kept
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
): { toolCalls: RequestedToolCall[]; cutOff: ToolCallCutOff | null; prose: string } {
  const cutOff = textToolCallCutOff(rawResponse, provider, () => findUnfinishedTextBlock(response) !== null)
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
      rejected: cause,
    })),
    generatedImagePaths: [],
  }
}

/** How many replies in a row, ended by the provider's filter with a call in them, a loop takes before it stops asking. */
const MAX_FILTERED_REPLIES = 2

/**
 * Whether a tool loop may ask the model again, asked once for each reply that
 * holds a call, with why its calls were cut off. No after the second filtered
 * reply in a row: the loop then ends with the prose it has, and in the Salon a
 * silent turn goes on to another provider. A reply that was not filtered starts
 * the count again. The other causes are bounded by the loop's own round limit.
 */
export function createCutOffRetryRule(): (cutOff: ToolCallCutOff | null) => boolean {
  let filteredInARow = 0
  return (cutOff) => {
    filteredInARow = cutOff === 'refused' ? filteredInARow + 1 : 0
    if (filteredInARow < MAX_FILTERED_REPLIES) return true
    logger.info('The provider filtered the retry too; not asking it again', { filteredInARow })
    return false
  }
}

/** The end of a sentence that is followed by white space, or of a line. A title such as "Mr." ends none. */
const SENTENCE_END = /(?<!\b(?:Mr|Mrs|Ms|Dr|St|Prof))[.!?\u2026]["'\u2019\u201D)*_]*(?=\s)|(?=\n)/g

/**
 * How much of the start of `retry` only says again what the refused try before
 * it (one with no call that `callsCanBeActedOn`) had begun with, for a reply
 * that keeps the prose of both: all that the two
 * have in common when one of them holds nothing else, otherwise their whole
 * sentences in common. Neither try loses words of its own.
 */
export function repeatedOpeningLength(refusedTry: string, retry: string): number {
  const before = refusedTry.trim()
  const from = retry.length - retry.trimStart().length
  const again = retry.trim()
  if (!before || !again) return 0

  let same = 0
  while (same < before.length && same < again.length && before[same] === again[same]) same++
  if (same === before.length || same === again.length) return from + same
  // They may part at the white space after a sentence: a space in one, a line break in the other.
  const partAtSpace = /\s/.test(before[same]) && /\s/.test(again[same])
  let sentences = 0
  for (const end of before.slice(0, partAtSpace ? same + 1 : same).matchAll(SENTENCE_END)) sentences = (end.index ?? 0) + end[0].length
  return sentences === 0 ? 0 : from + sentences
}

/**
 * Forget the rejected calls of a turn that has nothing else: no prose, no tool
 * that ran, and only calls that the provider's filter ended or that nobody
 * could read. Left in, they would pass for work done. The empty-response
 * recovery would not run, so no other provider would be asked, and the turn
 * would close without saying that this one had refused. A call cut off at a
 * limit stays: its row tells the person what to change.
 */
export function dropRejectionsOfSilentTurn(
  streaming: Pick<StreamingState, 'fullResponse' | 'effectiveProfile'>,
  toolMessages: ToolMessage[],
): void {
  if (toolMessages.length === 0 || streaming.fullResponse.trim().length > 0) return
  if (!toolMessages.every(({ rejected }) => rejected === 'refused' || rejected === 'unreadable')) return
  logger.info('Dropping the rejected tool calls of a turn with nothing else; it counts as an empty reply', {
    provider: streaming.effectiveProfile.provider,
    rejected: toolMessages.map(({ toolName, rejected }) => ({ toolName, rejected })),
  })
  toolMessages.length = 0
}
