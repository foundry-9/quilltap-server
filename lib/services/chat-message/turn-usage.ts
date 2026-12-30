/**
 * What a turn used: the one place that writes `usage` and `cacheUsage` on the
 * turn's streaming state.
 *
 * A reply is often several model calls: the first stream, one more after every
 * round of tools, a retry or a stand-in after a failure, the pass that checks
 * the answer. The counts saved on the message, and sent on the `done` frame,
 * are the sum of them all, so every call is added here and none replaces what
 * the calls before it used. `turn-usage-chokepoint.test.ts` fails on a write
 * anywhere else in the turn's services.
 *
 * Token and cost accounting for the chat and the profile is not here: that is
 * done per call, in `logLLMCall`.
 */

import { createServiceLogger } from '@/lib/logging/create-logger'
import type { StreamingState } from './types'

const logger = createServiceLogger('TurnUsage')

type TurnUsage = Pick<StreamingState, 'usage' | 'cacheUsage'>

/** The sum of two counts; a count that neither call reported stays unreported. */
function add(a: number | undefined, b: number | undefined): number | undefined {
  return a === undefined && b === undefined ? undefined : (a ?? 0) + (b ?? 0)
}

/**
 * Add one finished model call to the turn's counts. Call it once per call, with
 * the final chunk (or a whole answer). A call that reported nothing leaves the
 * counts as they are.
 */
export function addCallUsage(turn: TurnUsage, call: Partial<TurnUsage>): void {
  if (call.usage) {
    turn.usage = {
      promptTokens: add(turn.usage?.promptTokens, call.usage.promptTokens),
      completionTokens: add(turn.usage?.completionTokens, call.usage.completionTokens),
      totalTokens: add(turn.usage?.totalTokens, call.usage.totalTokens),
    }
  }
  if (call.cacheUsage) {
    turn.cacheUsage = {
      cacheCreationInputTokens: add(turn.cacheUsage?.cacheCreationInputTokens, call.cacheUsage.cacheCreationInputTokens),
      cacheReadInputTokens: add(turn.cacheUsage?.cacheReadInputTokens, call.cacheUsage.cacheReadInputTokens),
    }
  }
  logger.debug('Model call added to the turn\'s usage', {
    callReported: !!call.usage,
    callPromptTokens: call.usage?.promptTokens,
    callCompletionTokens: call.usage?.completionTokens,
    turnPromptTokens: turn.usage?.promptTokens,
    turnCompletionTokens: turn.usage?.completionTokens,
  })
}
