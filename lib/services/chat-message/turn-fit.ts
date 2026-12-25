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
 *   the turn once with no tools, and refuses when that is still over
 *   ({@link settleTurnFit}).
 *
 * The Salon asks before its first request. Every other request (a console's,
 * the help chat's, Carina's, a one-shot loop's, and each follow-up request of
 * a tool loop on any surface) is measured by the same function at the one
 * door they all pass through, `streamMessage`, which calls
 * {@link fitRequestToWindow}: tool results are shortened until the request
 * fits, and a request that still does not fit is refused (#771). A surface
 * that sends its whole transcript drops its oldest turns first with
 * {@link fitHistoryToWindow}.
 */

import { computeHardInputLimit, getRecommendedContextAllocation, isContextWindowKnown } from '@/lib/llm/model-context-data'
import { countMessagesTokens, estimateTokens, truncateToTokenLimit } from '@/lib/tokens/token-counter'
import type { ContextBudget } from '@/lib/chat/context-manager'
import type { Provider } from '@/lib/schemas/types'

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

/**
 * A request message as the measure reads it. A tool loop's assistant turn
 * carries its calls beside its prose (`toolCalls`), and some providers are
 * handed the reasoning back; both are sent, so both are counted.
 */
export interface FitMessage {
  role: string
  content: string
  toolCalls?: unknown[]
  reasoningContent?: string
}

/** Tokens a message carries beside its content. */
function carriedTokens(message: FitMessage): number {
  let total = 0
  if (message.toolCalls && message.toolCalls.length > 0) total += estimateTokens(JSON.stringify(message.toolCalls))
  if (message.reasoningContent) total += estimateTokens(message.reasoningContent)
  return total
}

/** Measure a built request against its budget. */
export function measureTurnFit(params: {
  messages: ReadonlyArray<FitMessage>
  toolSchemaTokens: number
  budget: Pick<ContextBudget, 'safeInputLimit' | 'totalLimit'>
  /** False when the budget rests on a guess (`isContextWindowKnown`): nothing is `over` a guess. */
  windowKnown?: boolean
}): TurnFit {
  const { messages, toolSchemaTokens, budget, windowKnown = true } = params
  const plain = messages.map(m => ({ role: m.role, content: m.content }))
  const messageTokens = countMessagesTokens(plain) + messages.reduce((total, m) => total + carriedTokens(m), 0)
  const estimatedInputTokens = messageTokens + toolSchemaTokens
  const hardInputLimit = Math.max(budget.safeInputLimit, computeHardInputLimit(budget.totalLimit))

  const firstSpoken = plain.findIndex(m => m.role !== 'system')
  const leading = firstSpoken === -1 ? plain : plain.slice(0, firstSpoken)
  const systemTokens = leading.length > 0 ? countMessagesTokens(leading) : 0
  const closingTokens = plain.length > leading.length ? countMessagesTokens(plain.slice(-1)) : 0

  const verdict: TurnFitVerdict = estimatedInputTokens <= budget.safeInputLimit
    ? 'fits'
    : estimatedInputTokens <= hardInputLimit || !windowKnown ? 'tight' : 'over'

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
 * What the operator is told when a request is refused: the sizes, the largest
 * part, and what to change. `surface` chooses between the two things that can
 * be refused: a Salon turn, whose request has already been rebuilt with no
 * tools and no earlier conversation (`'turn'`, the default), and any other
 * request, refused at the door as it was built (`'request'`).
 */
export function describeWindowOverflow(
  fit: TurnFit,
  context: { modelName: string; profileName: string; surface?: 'turn' | 'request' },
): string {
  const allowance = `the "${context.profileName}" profile allows ${tokens(fit.hardInputLimit)} of its ${tokens(fit.totalLimit)}-token window once room is kept for a reply.`
  const raise = 'If the model can really hold more, raise Max Context on the connection profile (Auto-Configure will look it up).'
  if (context.surface === 'request') {
    const largest = fit.toolSchemaTokens >= fit.systemTokens && fit.toolSchemaTokens >= fit.closingTokens
      ? `The tool descriptions come to about ${tokens(fit.toolSchemaTokens)} tokens by themselves.`
      : fit.systemTokens >= fit.closingTokens
        ? `The standing instructions come to about ${tokens(fit.systemTokens)} tokens by themselves.`
        : `The newest message comes to about ${tokens(fit.closingTokens)} tokens by itself.`
    return [
      `This request was not sent: it will not fit in ${context.modelName}.`,
      `It runs to about ${tokens(fit.estimatedInputTokens)} tokens, and ${allowance}`,
      largest,
      `${raise} Otherwise choose a model with a larger window, or ask for less at once.`,
    ].join(' ')
  }
  const largest = fit.systemTokens >= fit.closingTokens
    ? `The character and its standing instructions come to about ${tokens(fit.systemTokens)} tokens by themselves.`
    : `Your message and this turn's notes come to about ${tokens(fit.closingTokens)} tokens by themselves.`
  return [
    `This turn was not sent: it will not fit in ${context.modelName}.`,
    `The request runs to about ${tokens(fit.estimatedInputTokens)} tokens with no tools and no earlier conversation on it, and ${allowance}`,
    largest,
    `${raise} Otherwise choose a model with a larger window, or shorten the character or the message.`,
  ].join(' ')
}

// ============================================================================
// The Salon turn's gate
// ============================================================================

/** How a turn's fit was settled ({@link settleTurnFit}). */
export interface SettledTurnFit {
  /** The fit of the turn to send: as built, or as rebuilt with no tools. */
  fit: TurnFit
  /** True when the turn was rebuilt with no tools to make it fit. */
  rebuiltWithoutTools: boolean
}

/**
 * The Salon turn's pre-send gate, whole (#770, #779). Given a built turn:
 *
 * 1. it fits, or is tight: it is the turn to send;
 * 2. it is over and carries tools: it is rebuilt once with none
 *    (`rebuildWithoutTools`, which replaces the turn `measure` reads) and
 *    measured again;
 * 3. it is still over, or was over with no tools to drop: `refuse` is called
 *    with the fit, and must throw.
 *
 * `mayRebuild: false` skips step 2 (the text-tool retry, whose rebuild has
 * just been made, and a storyteller bid). With no `refuse`, an `over` fit is
 * handed back for the caller to decline (a bid). Nothing here calls a
 * provider.
 */
export async function settleTurnFit(params: {
  measure: () => TurnFit
  hasTools: () => boolean
  rebuildWithoutTools: (fit: TurnFit) => Promise<void>
  refuse?: (fit: TurnFit) => never
  mayRebuild?: boolean
}): Promise<SettledTurnFit> {
  let fit = params.measure()
  let rebuiltWithoutTools = false
  if (fit.verdict === 'over' && params.mayRebuild !== false && params.hasTools()) {
    await params.rebuildWithoutTools(fit)
    rebuiltWithoutTools = true
    fit = params.measure()
  }
  if (fit.verdict === 'over') params.refuse?.(fit)
  return { fit, rebuiltWithoutTools }
}

// ============================================================================
// The door: every request, on every surface
// ============================================================================

/** The profile fields a window is worked out from, and the refusal names. */
export interface FitProfile {
  provider: Provider
  modelName: string
  name?: string
  maxContext?: number | null
  parameters?: unknown
  baseUrl?: string | null
}

/** The budget a profile's requests are measured against. */
export function requestBudgetFor(profile: FitProfile): Pick<ContextBudget, 'safeInputLimit' | 'totalLimit'> {
  const allocation = getRecommendedContextAllocation(profile.provider, profile.modelName, profile)
  return { safeInputLimit: allocation.safeInputLimit, totalLimit: allocation.totalLimit }
}

/** The frame a tool result wears when it is threaded as a user message. */
const TOOL_RESULT_FRAME = /^\[Tool Result: [^\]\n]*\]\n/

/** The least a shortened tool result keeps: enough to show what it was. */
export const MIN_SHORTENED_RESULT_TOKENS = 200

/** A tool result in a request: a `tool`-role message, or a framed user message. */
function isToolResultMessage(message: FitMessage): boolean {
  return message.role === 'tool' || (message.role === 'user' && TOOL_RESULT_FRAME.test(message.content))
}

/** The note a shortened tool result ends with. */
export function shortenedResultNote(modelName: string, keptTokens: number, wholeTokens: number): string {
  return `\n\n[Shortened by Quilltap: the whole result (about ${tokens(wholeTokens)} tokens) does not fit in ${modelName}'s context window, so only the first ${tokens(keptTokens)} or so are here. Ask for a smaller part if the rest is needed.]`
}

export interface FittedRequest<M> {
  /** The messages to send: the ones given, or a copy with tool results shortened. */
  messages: M[]
  fit: TurnFit
  /** How many tool results were shortened to make the request fit. */
  shortenedResults: number
}

/**
 * Make a request fit its model's window, or refuse it (#771).
 *
 * A request at or under the hard limit comes back untouched. One past it has
 * its tool results shortened, largest first, each to no less than
 * {@link MIN_SHORTENED_RESULT_TOKENS} and each ending with a note that says so,
 * until the request fits: tool results are what grows a request inside a tool
 * loop, and a model told a result was cut can ask for less. When that is not
 * enough, {@link ContextWindowExceededError} is thrown and nothing is sent.
 * A window that is only a guess (`isContextWindowKnown`) refuses nothing and
 * shortens nothing; the caller has asked for it first (`learnContextWindow`).
 *
 * The messages given are never changed; a shortened request is a copy.
 * `streamMessage` is the only caller.
 */
export function fitRequestToWindow<M extends FitMessage>(params: {
  messages: readonly M[]
  toolSchemaTokens: number
  profile: FitProfile
}): FittedRequest<M> {
  const { toolSchemaTokens, profile } = params
  const budget = requestBudgetFor(profile)
  const windowKnown = isContextWindowKnown(profile.provider, profile.modelName, profile)
  let messages = params.messages as M[]
  let fit = measureTurnFit({ messages, toolSchemaTokens, budget, windowKnown })
  if (fit.verdict !== 'over') return { messages, fit, shortenedResults: 0 }

  const sizes = new Map<number, number>()
  messages.forEach((message, index) => {
    if (isToolResultMessage(message)) sizes.set(index, estimateTokens(message.content))
  })
  const shortened = new Set<number>()
  messages = [...messages]
  while (fit.verdict === 'over') {
    const overage = fit.estimatedInputTokens - fit.hardInputLimit
    const largest = [...sizes.entries()]
      .filter(([index, size]) => !shortened.has(index) && size > MIN_SHORTENED_RESULT_TOKENS)
      .sort((a, b) => b[1] - a[1])[0]
    if (!largest) break
    const [index, wholeTokens] = largest
    const note = shortenedResultNote(profile.modelName, wholeTokens, wholeTokens)
    // The note is paid for out of what is kept, so the cut covers the overage.
    const keptTokens = Math.max(MIN_SHORTENED_RESULT_TOKENS, wholeTokens - overage - estimateTokens(note) - 8)
    if (keptTokens >= wholeTokens) {
      shortened.add(index)
      continue
    }
    const content = truncateToTokenLimit(messages[index].content, keptTokens, undefined, '')
      + shortenedResultNote(profile.modelName, keptTokens, wholeTokens)
    messages[index] = { ...messages[index], content }
    shortened.add(index)
    fit = measureTurnFit({ messages, toolSchemaTokens, budget })
  }

  if (fit.verdict === 'over') {
    throw new ContextWindowExceededError(
      describeWindowOverflow(fit, {
        modelName: profile.modelName,
        profileName: profile.name ?? profile.modelName,
        surface: 'request',
      }),
      fit,
    )
  }
  return { messages, fit, shortenedResults: shortened.size }
}

// ============================================================================
// A surface that sends its whole transcript
// ============================================================================

export interface FittedHistory<M> {
  /** The messages to send: the leading system messages, then the newest turns that fit. */
  messages: M[]
  /** How many of the oldest messages were left out. */
  droppedMessages: number
  fit: TurnFit
}

/**
 * Drop a transcript's oldest turns until the request fits the safe input
 * limit (#771). For the surfaces that send every stored turn uncompressed
 * (the consoles and the help chat): the leading system messages and the
 * newest message always stay, the oldest of the rest go first, and what is
 * left opens on a user turn. Only the request is cut; the stored conversation
 * is not. A request that fits comes back untouched, and one that is still
 * over with nothing left to drop is the door's to refuse.
 */
export function fitHistoryToWindow<M extends FitMessage>(params: {
  messages: readonly M[]
  toolSchemaTokens: number
  profile: FitProfile
}): FittedHistory<M> {
  const { toolSchemaTokens, profile } = params
  const budget = requestBudgetFor(profile)
  const all = params.messages as M[]
  let fit = measureTurnFit({ messages: all, toolSchemaTokens, budget })
  if (fit.verdict === 'fits') return { messages: all, droppedMessages: 0, fit }

  const firstSpoken = all.findIndex(m => m.role !== 'system')
  if (firstSpoken === -1) return { messages: all, droppedMessages: 0, fit }
  const leading = all.slice(0, firstSpoken)
  const spoken = all.slice(firstSpoken)
  let start = 0
  let messages = all
  while (fit.verdict !== 'fits' && start < spoken.length - 1) {
    start++
    // Never open on a reply, or on a result whose call was dropped.
    while (start < spoken.length - 1 && (spoken[start].role !== 'user' || isToolResultMessage(spoken[start]))) start++
    messages = [...leading, ...spoken.slice(start)]
    fit = measureTurnFit({ messages, toolSchemaTokens, budget })
  }
  return { messages, droppedMessages: start, fit }
}
