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
 * Only a reply the provider reports as cut off, or one that gives no finish
 * reason at all, should be read this way: the caller checks first.
 *
 * @module llm/incomplete-tool-calls
 */

import { parseJsonOr } from '@/lib/utils/safe-json'

/** A call the parser skipped. Its arguments cannot be read, so they are empty. */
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

/** The named function calls in a raw response whose arguments were cut off. */
export function findIncompleteToolCalls(raw: unknown): IncompleteToolCall[] {
  return namedCalls(raw)
    .filter((call) => !isWholeArguments(call.args))
    .map(({ name, callId }) => ({ name, arguments: {}, callId }))
}

/**
 * Whether a call's arguments never began. The parser reads that as "no
 * arguments", which is also what a reply cut off just after the name looks like.
 */
export function hasCallWithNoArgumentText(raw: unknown): boolean {
  return namedCalls(raw).some((call) => call.args.trim() === '')
}
