/**
 * Turn phase helper: recall gives way to the newest history line (#773).
 *
 * History is packed last, into what every other part of the request leaves
 * under `safeInputLimit`, and the packer always keeps the newest line — a
 * reply to nothing is worse than a tight fit. On a small window the room left
 * can be smaller than that one line, and the request then went over the safe
 * limit on every turn. Before that happens, what the trailing section recalls
 * gives up its room, least essential first, until the newest line fits: the
 * Commonplace Book's memories, then the knowledge-base excerpts and lore
 * (still reachable through the document tools). The scene's present state
 * never yields: it is what the newest line is answered in.
 *
 * Pure: the caller measures. Delivery (`deliverRecall`) is handed the text
 * this returns, so only the memories that still ride are stamped accessed.
 */

import { buildCommonplaceLLMContext } from '@/lib/services/commonplace-notifications/writer'

/** The recall text's parts, as `buildCommonplaceLLMContext` takes them. */
export type RecallParts = Parameters<typeof buildCommonplaceLLMContext>[0]

/**
 * The recall parts that may yield, in the order they give way: the loosest
 * memories first, the running recap last of them, then the knowledge-base
 * excerpts and lore.
 */
export const RECALL_YIELD_ORDER = [
  'relevantConversations',
  'interChar',
  'relevant',
  'retrospectiveRecall',
  'recap',
  'knowledge',
  'lore',
] as const satisfies ReadonlyArray<keyof RecallParts>

export interface RecallYield {
  /** The recall text the request carries. */
  text: string
  /** The parts dropped, in the order they were dropped. */
  dropped: Array<(typeof RECALL_YIELD_ORDER)[number]>
  /** The room left for history with this text. */
  remainingTokens: number
}

/**
 * Drop recall parts until `newestLineTokens` fits in the room left, or there
 * is nothing left to drop. `remainingFor(text)` is the room history has when
 * the trailing section carries `text` as its recall.
 */
export function yieldRecallToNewestLine(input: {
  parts: RecallParts
  newestLineTokens: number
  remainingFor: (recallText: string) => number
}): RecallYield {
  const parts: RecallParts = { ...input.parts }
  let text = buildCommonplaceLLMContext(parts)
  let remainingTokens = input.remainingFor(text)
  const dropped: RecallYield['dropped'] = []

  for (const key of RECALL_YIELD_ORDER) {
    if (input.newestLineTokens <= remainingTokens) break
    if (!parts[key]?.trim()) continue
    parts[key] = undefined
    dropped.push(key)
    text = buildCommonplaceLLMContext(parts)
    remainingTokens = input.remainingFor(text)
  }
  return { text, dropped, remainingTokens }
}
