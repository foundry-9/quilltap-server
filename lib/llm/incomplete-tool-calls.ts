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
 * Only a reply the provider reports as cut off should be read this way: the
 * caller checks `isTruncatedFinishReason` first.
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

/** The named function calls in a raw response whose arguments were cut off. */
export function findIncompleteToolCalls(raw: unknown): IncompleteToolCall[] {
  const incomplete: IncompleteToolCall[] = []
  for (const entry of rawToolCallList(raw)) {
    if (!entry || typeof entry !== 'object') continue
    const call = entry as { id?: unknown; type?: unknown; function?: { name?: unknown; arguments?: unknown } }
    const name = call.function?.name
    const args = call.function?.arguments
    if (call.type !== 'function' || typeof name !== 'string' || !name || typeof args !== 'string') continue
    if (isWholeArguments(args)) continue
    incomplete.push({
      name,
      arguments: {},
      callId: typeof call.id === 'string' && call.id ? call.id : undefined,
    })
  }
  return incomplete
}
