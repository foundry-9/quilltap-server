/**
 * Turn fit — does the request about to be sent fit the model's window?
 *
 * The context builder packs history into what is left under the budget's
 * `safeInputLimit`, and the tool slate is cut to its own share before that
 * (`lib/tools/tool-budget.ts`). What neither can shrink is the fixed part of a
 * request: the system prompt at its budget, the recalled memories, the
 * trailing sections and the message just typed. On a small window those alone
 * can pass the limit, and a request that large used to be sent anyway: a
 * strict provider rejected it, and a lenient one (Ollama) cut the front off
 * the prompt without a word, which is where the character lives (#770).
 *
 * This module is the one measure of that, and the one wording of the refusal.
 * Three verdicts:
 *
 * - `fits`: at or under `safeInputLimit`.
 * - `tight`: over it, under the hard limit (`computeHardInputLimit`). Sent,
 *   with less room for the reply; the counts are estimates, and a turn is not
 *   refused on a near miss.
 * - `over`: past the hard limit. Never sent. The orchestrator first rebuilds
 *   the turn once with no tools, and refuses when that is still over.
 */

import { computeHardInputLimit } from '@/lib/llm/model-context-data'
import { countMessagesTokens } from '@/lib/tokens/token-counter'
import type { ContextBudget } from '@/lib/chat/context-manager'

export type TurnFitVerdict = 'fits' | 'tight' | 'over'

export interface TurnFit {
  verdict: TurnFitVerdict
  /** Messages plus tool schemas. */
  estimatedInputTokens: number
  messageTokens: number
  toolSchemaTokens: number
  /** Tokens of the leading system messages (the character and its instructions). */
  systemTokens: number
  /** Tokens of the last message (what was just said, with this turn's notes). */
  closingTokens: number
  safeInputLimit: number
  hardInputLimit: number
  totalLimit: number
}

/** A turn refused because its request would not fit the model's context window. */
export class ContextWindowExceededError extends Error {
  readonly fit: TurnFit

  constructor(message: string, fit: TurnFit) {
    super(message)
    this.name = 'ContextWindowExceededError'
    this.fit = fit
  }
}

/** Measure a built request against its budget. */
export function measureTurnFit(params: {
  messages: ReadonlyArray<{ role: string; content: string }>
  toolSchemaTokens: number
  budget: Pick<ContextBudget, 'safeInputLimit' | 'totalLimit'>
}): TurnFit {
  const { messages, toolSchemaTokens, budget } = params
  const plain = messages.map(m => ({ role: m.role, content: m.content }))
  const messageTokens = countMessagesTokens(plain)
  const estimatedInputTokens = messageTokens + toolSchemaTokens
  const hardInputLimit = Math.max(budget.safeInputLimit, computeHardInputLimit(budget.totalLimit))

  const firstSpoken = plain.findIndex(m => m.role !== 'system')
  const leading = firstSpoken === -1 ? plain : plain.slice(0, firstSpoken)
  const systemTokens = leading.length > 0 ? countMessagesTokens(leading) : 0
  const closingTokens = plain.length > leading.length ? countMessagesTokens(plain.slice(-1)) : 0

  const verdict: TurnFitVerdict = estimatedInputTokens <= budget.safeInputLimit
    ? 'fits'
    : estimatedInputTokens <= hardInputLimit ? 'tight' : 'over'

  return {
    verdict,
    estimatedInputTokens,
    messageTokens,
    toolSchemaTokens,
    systemTokens,
    closingTokens,
    safeInputLimit: budget.safeInputLimit,
    hardInputLimit,
    totalLimit: budget.totalLimit,
  }
}

const tokens = (count: number) => count.toLocaleString('en-US')

/**
 * What the operator is told when a turn is refused: the sizes, the largest
 * part, and what to change.
 */
export function describeWindowOverflow(fit: TurnFit, context: { modelName: string; profileName: string }): string {
  const largest = fit.systemTokens >= fit.closingTokens
    ? `The character and its standing instructions come to about ${tokens(fit.systemTokens)} tokens by themselves.`
    : `Your message and this turn's notes come to about ${tokens(fit.closingTokens)} tokens by themselves.`
  return [
    `This turn was not sent: it will not fit in ${context.modelName}.`,
    `The request runs to about ${tokens(fit.estimatedInputTokens)} tokens with no tools and no earlier conversation on it, and the "${context.profileName}" profile allows ${tokens(fit.hardInputLimit)} of its ${tokens(fit.totalLimit)}-token window once room is kept for a reply.`,
    largest,
    'If the model can really hold more, raise Max Context on the connection profile (Auto-Configure will look it up). Otherwise choose a model with a larger window, or shorten the character or the message.',
  ].join(' ')
}
