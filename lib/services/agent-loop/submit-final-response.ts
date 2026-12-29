/**
 * What a `submit_final_response` call submits, for every loop that offers the
 * tool: the Salon's native loop, `runToolLoopCore` and the help chat.
 *
 * @module services/agent-loop/submit-final-response
 */

import { createServiceLogger } from '@/lib/logging/create-logger'
import { getErrorMessage } from '@/lib/error-utils'

const logger = createServiceLogger('SubmitFinalResponse')

/**
 * The text a `submit_final_response` call submits. Its `response` argument is
 * model-written and not always a string: a non-empty string is taken as is,
 * an object or array is written out as JSON, and anything else (empty,
 * missing, a number) falls back to the prose the model wrote around the call.
 * A non-string must never become the response: the text helpers downstream
 * (`extractSubmitFinalResponseFromText`) call string methods on it.
 */
export function submitFinalResponseText(value: unknown, fallback: string): string {
  if (typeof value === 'string') return value.length > 0 ? value : fallback
  if (value !== null && typeof value === 'object') {
    try {
      const json = JSON.stringify(value, null, 2)
      logger.debug('submit_final_response carried a non-string response; writing it out as JSON', {
        kind: Array.isArray(value) ? 'array' : 'object',
        length: json?.length ?? 0,
      })
      if (typeof json === 'string' && json.length > 0) return json
    } catch (error) {
      logger.debug('submit_final_response response could not be written out as JSON; using the prose', {
        error: getErrorMessage(error),
      })
    }
    return fallback
  }
  if (value !== undefined && value !== null) {
    logger.debug('submit_final_response carried a non-text response; using the prose', { type: typeof value })
  }
  return fallback
}

const collapseSpaces = (text: string): string => text.replace(/\s+/g, ' ').trim()

/**
 * The answer a loop keeps when it asks no more: what `submitCall` submits, or
 * the `prose` around it. A whole submission replaces the prose. One that was
 * cut off (`answerCutShort`) may be three words after a page the reader has
 * already seen, so it replaces only prose shorter than itself. Longer prose
 * stays, with the part that came after it, unless the prose already says it.
 */
export function submittedAnswer(
  submitCall: { arguments: Record<string, unknown>; answerCutShort?: true } | undefined,
  prose: string,
): string {
  const submitted = submitFinalResponseText(submitCall?.arguments.response, prose)
  if (!submitCall?.answerCutShort || submitted.length > prose.length) return submitted
  const repeatsProse = collapseSpaces(prose).includes(collapseSpaces(submitted))
  logger.debug('The part of a final answer that came is shorter than the prose; keeping the prose', {
    proseChars: prose.length,
    submittedChars: submitted.length,
    repeatsProse,
  })
  return repeatsProse ? prose : `${prose}\n\n${submitted}`
}
