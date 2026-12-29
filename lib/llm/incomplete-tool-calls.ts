/**
 * The tool calls a cut-off reply was still writing.
 *
 * The plugins' tool-call parser (`parseOpenAIToolCalls` in the plugin SDK)
 * skips a call whose arguments are not whole JSON. That is right for a call
 * nobody can run, but a reply that ends at its output limit with one
 * half-written call then looks like a reply with no calls at all (#949). Every
 * native tool loop asks here for the skipped ones, through
 * `readRequestedToolCalls` (`lib/services/chat-message/requested-tool-calls.ts`),
 * so it can tell the model the call was cut off.
 *
 * Anthropic's parser skips nothing: a call whose arguments had not arrived when
 * the stream closed is handed over with none. Its message then has no
 * `stop_reason`, and every call in it counts as unfinished, because Anthropic
 * states a reason on every message it finishes.
 *
 * Only a reply the provider reports as cut off, or one that gives no finish
 * reason at all, should be read this way: the caller checks first. In a reply
 * that finished, the same broken arguments are the model's own mistake, and
 * `findUnreadableToolCalls` finds them.
 *
 * @module llm/incomplete-tool-calls
 */

import { parseJsonOr } from '@/lib/utils/safe-json'

/** A call that was cut off. Its arguments cannot be trusted, so they are empty. */
export interface IncompleteToolCall {
  name: string
  arguments: Record<string, unknown>
  callId?: string
}

interface ToolCallHolder {
  tool_calls?: unknown
  toolCalls?: unknown
}

/** The raw response's tool-call list, looked for in the order the parser looks. */
function rawToolCallList(raw: unknown): unknown[] {
  if (!raw || typeof raw !== 'object') return []
  const response = raw as ToolCallHolder & {
    choices?: Array<{ message?: ToolCallHolder; delta?: ToolCallHolder } | undefined>
  }
  const choice = Array.isArray(response.choices) ? response.choices[0] : undefined
  const list =
    response.tool_calls ||
    response.toolCalls ||
    choice?.message?.tool_calls ||
    choice?.message?.toolCalls ||
    choice?.delta?.tool_calls ||
    choice?.delta?.toolCalls
  return Array.isArray(list) ? list : []
}

/** What `parseJsonOr` answers for text that is not JSON. */
const NOT_JSON = Symbol('not-json')

/** Whether the parser would read this arguments string. It takes an empty one as "no arguments". */
function isWholeArguments(args: string): boolean {
  if (args === '') return true
  const trimmed = args.trim()
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return false
  return parseJsonOr<unknown>(trimmed, NOT_JSON) !== NOT_JSON
}

/** The raw response's named function calls whose arguments are text. */
function namedCalls(raw: unknown): Array<{ name: string; args: string; callId?: string }> {
  const calls: Array<{ name: string; args: string; callId?: string }> = []
  for (const entry of rawToolCallList(raw)) {
    if (!entry || typeof entry !== 'object') continue
    const call = entry as { id?: unknown; type?: unknown; function?: { name?: unknown; arguments?: unknown } }
    const name = call.function?.name
    const args = call.function?.arguments
    if (call.type !== 'function' || typeof name !== 'string' || !name || typeof args !== 'string') continue
    calls.push({ name, args, callId: typeof call.id === 'string' && call.id ? call.id : undefined })
  }
  return calls
}

/** The calls of an Anthropic message: all of them, or those its plugin marked `input_unreadable`. */
function anthropicCalls(raw: unknown, which: 'all' | 'unreadable'): IncompleteToolCall[] {
  const message = (raw ?? {}) as { type?: unknown; content?: unknown }
  if (message.type !== 'message' || !Array.isArray(message.content)) return []
  const calls: IncompleteToolCall[] = []
  for (const entry of message.content) {
    const block = entry as { type?: unknown; id?: unknown; name?: unknown; input_unreadable?: unknown } | null
    if (block?.type !== 'tool_use' || typeof block.name !== 'string' || !block.name) continue
    if (which === 'unreadable' && block.input_unreadable !== true) continue
    calls.push({ name: block.name, arguments: {}, callId: typeof block.id === 'string' && block.id ? block.id : undefined })
  }
  return calls
}

/** The named function calls whose arguments text is not a whole JSON object. */
function callsWithBrokenArguments(raw: unknown): IncompleteToolCall[] {
  return namedCalls(raw)
    .filter((call) => !isWholeArguments(call.args))
    .map(({ name, callId }) => ({ name, arguments: {}, callId }))
}

/** The named function calls in a raw response that were cut off. */
export function findIncompleteToolCalls(raw: unknown): IncompleteToolCall[] {
  const unfinishedMessage = (raw as { stop_reason?: unknown } | null | undefined)?.stop_reason === null
  return [...callsWithBrokenArguments(raw), ...(unfinishedMessage ? anthropicCalls(raw, 'all') : [])]
}

/**
 * The calls of a finished reply whose arguments are not valid JSON. The
 * OpenAI-shaped parser skips such a call. Anthropic's plugin hands it over with
 * empty arguments and the mark `input_unreadable` on its `tool_use` block.
 */
export function findUnreadableToolCalls(raw: unknown): IncompleteToolCall[] {
  return [...callsWithBrokenArguments(raw), ...anthropicCalls(raw, 'unreadable')]
}

/** What Gemini says about a call it could not make out: Python-like text, or its own `call:name{…}` form. */
const GARBLED_CALL_NAMES: readonly RegExp[] = [
  /\bdefault_api\.([A-Za-z_][\w-]*)/,
  /\bcall:([A-Za-z_][\w-]*)/,
  /^Malformed function call:\s*(?!print\b)([A-Za-z_][\w-]*)\s*\(/i,
]

/**
 * The call that Gemini reported as malformed (`MALFORMED_FUNCTION_CALL`) or
 * null. Such a reply holds no call part, so nothing else shows that the model
 * asked for a tool. `name` is the tool as `finishMessage` gives it, if it does.
 */
export function findGarbledCall(raw: unknown): { name?: string } | null {
  const candidates = (raw as { candidates?: unknown } | null | undefined)?.candidates
  const candidate = Array.isArray(candidates)
    ? (candidates[0] as { finishReason?: unknown; finishMessage?: unknown } | undefined)
    : undefined
  if (candidate?.finishReason !== 'MALFORMED_FUNCTION_CALL') return null
  const said = typeof candidate.finishMessage === 'string' ? candidate.finishMessage : ''
  for (const pattern of GARBLED_CALL_NAMES) {
    const name = pattern.exec(said)?.[1]
    if (name) return { name }
  }
  return {}
}

/**
 * Whether a call's arguments never began. The parser reads that as "no
 * arguments", which is also what a reply cut off just after the name looks like.
 */
export function hasCallWithNoArgumentText(raw: unknown): boolean {
  return namedCalls(raw).some((call) => call.args.trim() === '')
}
